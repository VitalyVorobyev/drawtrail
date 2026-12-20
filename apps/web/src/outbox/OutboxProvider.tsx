import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { addToWall, applyDetail, useLibrary } from "../api/queries";
import { patchArtwork } from "../api/studio";
import { sendUpload } from "../api/upload";
import { t } from "../messages";
import { useProfile } from "../profile/ProfileContext";
import { getReachability, subscribeReachability } from "../pwa/reachability";
import { showToast } from "../ui/toast";
import { openDeviceOutbox } from "./deviceOutbox";
import { OutboxContext } from "./OutboxContext";
import type { OutboxContextValue } from "./OutboxContext";
import { OutboxSheet } from "./OutboxSheet";
import { OUTBOX_CHANNEL, announceOutboxChange, newRecordId } from "./outboxStore";
import type { OutboxStore } from "./outboxStore";
import { UploadQueue } from "./uploadQueue";
import type { PatchFn, SendFn } from "./uploadQueue";

/** Uploads in flight at once. Enough to keep a home network busy without starving the wall's own requests. */
const CONCURRENCY = 3;
/** Only one tab of the app sends; the others add to the outbox and watch. */
const SENDER_LOCK = "drawtrail-outbox-sender";
/** This tab, in the outbox's news to other tabs. */
const TAB_ID = newRecordId();

/** Names a work the outbox created, as whoever added the picture. */
export const patchWork: PatchFn = (artworkId, change, actingId) =>
  patchArtwork(
    artworkId,
    {
      ...(change.title === undefined ? {} : { title: change.title || null }),
      ...(change.artistId === undefined ? {} : { artist_id: change.artistId }),
    },
    { actingId },
  );

export interface OutboxProviderProps {
  children: ReactNode;
  /** Replaced in tests. */
  store?: OutboxStore | Promise<OutboxStore>;
  send?: SendFn;
  patch?: PatchFn;
}

function lockManager(): LockManager | null {
  const locks: LockManager | null | undefined = typeof navigator !== "undefined" && "locks" in navigator ? navigator.locks : undefined;
  return locks && typeof locks.request === "function" ? locks : null;
}

/** Whether this tab holds the right to send. Where the browser has no Web Locks, every tab does. */
function useSenderLock(): boolean {
  const [locks] = useState(lockManager);
  const [holder, setHolder] = useState(false);
  useEffect(() => {
    if (!locks) return;
    const abort = new AbortController();
    let release = () => {};
    locks
      .request(
        SENDER_LOCK,
        { signal: abort.signal },
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
            setHolder(true);
          }),
      )
      .catch(() => {
        // Aborted on unmount, or refused: another tab sends.
      });
    return () => {
      abort.abort();
      release();
      setHolder(false);
    };
  }, [locks]);
  return locks ? holder : true;
}

/**
 * Owns the outbox and its engine for the whole app, so pictures keep going out while the artist
 * looks at something else, and comes back to them by itself: when the network returns, when the
 * app is looked at again, and when the studio answers again. Renders the list of what waits.
 */
export function OutboxProvider({ children, store, send = sendUpload, patch = patchWork }: OutboxProviderProps) {
  const client = useQueryClient();
  const { deviceArtistId } = useProfile();
  const library = useLibrary();
  const role = library.data?.role;
  const { refetch: refetchLibrary } = library;
  const roleUnknown = role === undefined;
  const [listOpen, setListOpen] = useState(false);

  const [engine] = useState(
    () =>
      new UploadQueue({
        store: store ?? openDeviceOutbox(),
        send,
        patch,
        concurrency: CONCURRENCY,
        paused: true,
        onStoreChanged: () => announceOutboxChange(TAB_ID),
        // Wall refresh as each picture lands: a new work tops the wall; a page or a work the studio had already is updated where it shows.
        onLanded: (item, detail, created) =>
          item.target.kind === "work" && created ? addToWall(client, detail) : applyDetail(client, detail),
      }),
  );
  const state = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
  useEffect(() => engine.setShareArtist(deviceArtistId), [engine, deviceArtistId]);

  // A read-only copy or view-only visitor takes no drawings, only one tab sends, and nothing goes while sign-in is required.
  // Until the studio has said which it is, nothing goes.
  const sender = useSenderLock();
  const reachability = useSyncExternalStore(subscribeReachability, getReachability, getReachability);
  const canWrite = role === "primary" && library.data?.can_write !== false;
  const sending = sender && canWrite && reachability !== "auth_required";
  useEffect(() => {
    engine.setPaused(!sending);
    return () => engine.setPaused(true);
  }, [engine, sending]);

  const roleUnknownRef = useRef(roleUnknown);
  useEffect(() => {
    roleUnknownRef.current = roleUnknown;
  }, [roleUnknown]);

  // Try again at once when the device, the app or the studio comes back; take in what other tabs and the service worker added.
  useEffect(() => {
    const wake = () => {
      // The studio's answer to "what are you" failed (an error, not just no answer): ask again, or nothing is ever sent.
      if (roleUnknownRef.current) void refetchLibrary();
      engine.wake();
    };
    const visible = () => {
      if (document.visibilityState !== "visible") return;
      void engine.refresh().then(wake);
    };
    let last = getReachability();
    const unsubscribe = subscribeReachability(() => {
      const now = getReachability();
      if (now === "reachable" && last !== "reachable") wake();
      last = now;
    });
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(OUTBOX_CHANNEL);
    channel?.addEventListener("message", (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (typeof data === "object" && data !== null && "from" in data && data.from === TAB_ID) return;
      void engine.refresh();
    });
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", visible);
    return () => {
      unsubscribe();
      channel?.close();
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [engine, refetchLibrary]);

  // Ask the browser, once, to keep the outbox when space runs low. Granted to installed apps; a refusal changes nothing.
  const hasWaiting = state.items.some((item) => item.status !== "done");
  const askedToPersist = useRef(false);
  useEffect(() => {
    if (!hasWaiting || askedToPersist.current || state.storage !== "durable") return;
    askedToPersist.current = true;
    void navigator.storage?.persist?.().catch(() => false);
  }, [hasWaiting, state.storage]);

  // Pictures that are not kept on the device: say so once, plainly.
  const warned = useRef(false);
  const notKept = state.items.some((item) => item.status !== "done" && !item.durable) && state.loaded;
  useEffect(() => {
    if (!notKept || warned.current) return;
    warned.current = true;
    showToast({ tone: "danger", message: t("outbox.notKept"), action: { label: t("outbox.open"), run: () => setListOpen(true) } });
  }, [notKept]);

  const value = useMemo<OutboxContextValue>(() => ({ engine, state, openList: () => setListOpen(true) }), [engine, state]);

  return (
    <OutboxContext value={value}>
      {children}
      <OutboxSheet open={listOpen} onOpenChange={setListOpen} />
    </OutboxContext>
  );
}
