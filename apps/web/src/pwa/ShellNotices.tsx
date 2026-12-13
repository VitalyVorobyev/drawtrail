import { useQueryClient } from "@tanstack/react-query";
import { CloudUpload, Download, Monitor, RefreshCw, Share, SquarePlus, WifiOff, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";

import { useLibrary } from "../api/queries";
import { t } from "../messages";
import { useOutbox } from "../outbox/OutboxContext";
import { waitingItems } from "../outbox/uploadQueue";
import { useImport } from "../studio/import/ImportContext";
import { Button, IconButton } from "../ui/Button";
import { showToast } from "../ui/toast";
import {
  detectPlatform,
  dismissInstallHint,
  getInstallState,
  installHintMode,
  isStandalone,
  promptInstall,
  subscribeInstallState,
} from "./installHint";
import { LOCAL_COPY_URL, offerLocalCopyHere } from "./localCopy";
import { getReachability, probeServer, subscribeReachability } from "./reachability";
import { applyUpdate, isUpdateReady, subscribeUpdateReady } from "./serviceWorker";
import { SHARED_PARAM, sharedOutcome, takeLegacySharedFiles } from "./sharedFiles";
import { useAutoRetry } from "./useAutoRetry";

/**
 * What the shell says about the app as an installed thing, under the top bar: the home server
 * does not answer, pictures wait on the device, a new version is ready, and how to put the app on
 * the home screen. Also opens the list for pictures shared from another app. Each part renders
 * nothing most of the time.
 */
export function ShellNotices() {
  return (
    <>
      <UnreachableBanner />
      <OutboxIndicator />
      <UpdateNotice />
      <InstallHint />
      <ShareIntake />
    </>
  );
}

/** The server stopped answering while the app is open: say so once, keep trying, and catch up when it is back. */
function UnreachableBanner() {
  const client = useQueryClient();
  const reachability = useSyncExternalStore(subscribeReachability, getReachability, getReachability);
  const [checking, setChecking] = useState(false);
  const [localCopy] = useState(offerLocalCopyHere);
  const unreachable = reachability === "unreachable";

  // What is on screen may be stale or missing after an outage: fetch it again.
  const wasUnreachable = useRef(false);
  useEffect(() => {
    if (wasUnreachable.current && reachability === "reachable") {
      void client.invalidateQueries();
      showToast({ tone: "ok", message: t("offline.back") });
    }
    wasUnreachable.current = unreachable;
  }, [reachability, unreachable, client]);

  const check = () => {
    setChecking(true);
    void probeServer().finally(() => setChecking(false));
  };
  useAutoRetry(unreachable, () => void probeServer());

  if (!unreachable) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-danger-soft px-4 py-2 text-small text-ink">
      <WifiOff size={16} aria-hidden="true" className="shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-display font-semibold">{t("offline.banner")}</span> {t("offline.banner.hint")}
        {localCopy ? (
          <>
            {" "}
            <a href={LOCAL_COPY_URL} className="inline-flex items-center gap-1 font-display font-semibold underline underline-offset-4">
              <Monitor size={14} aria-hidden="true" />
              {t("offline.localCopy")}
            </a>
          </>
        ) : null}
      </p>
      <button
        type="button"
        disabled={checking}
        onClick={check}
        className="flex h-9 shrink-0 items-center gap-2 rounded-control bg-paper-raised px-3 font-display font-semibold text-ink hover:bg-paper disabled:opacity-60"
      >
        <RefreshCw size={16} aria-hidden="true" className={checking ? "animate-spin" : undefined} />
        {t("common.retry")}
      </button>
    </div>
  );
}

/**
 * Pictures that have not reached the studio yet, quietly: how many, and a way to the list. Shown
 * once something has had to wait (the studio did not answer, or refused one), not for the moment
 * an ordinary upload takes.
 */
function OutboxIndicator() {
  const { state, openList } = useOutbox();
  const reachability = useSyncExternalStore(subscribeReachability, getReachability, getReachability);
  const waiting = waitingItems(state.items);
  const held = state.paused || reachability === "unreachable" || waiting.some((item) => item.error !== null || item.status === "failed");
  if (!state.loaded || waiting.length === 0 || !held) return null;
  const failed = waiting.filter((item) => item.status === "failed").length;
  return (
    <div className="flex justify-end px-3 pt-2 sm:px-4">
      <button
        type="button"
        onClick={openList}
        className="flex h-9 items-center gap-2 rounded-pill bg-paper-sunk px-3 font-display text-small font-semibold text-ink-muted hover:text-ink"
      >
        <CloudUpload size={16} aria-hidden="true" />
        {t("outbox.indicator", { count: waiting.length })}
        {failed > 0 ? <span className="text-danger">{t("outbox.indicator.failed", { failed })}</span> : null}
      </button>
    </div>
  );
}

/** A newer version of the app has been fetched and waits: offer to switch now. Closing the app does the same. */
function UpdateNotice() {
  const ready = useSyncExternalStore(subscribeUpdateReady, isUpdateReady, isUpdateReady);
  if (!ready) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-accent-soft px-4 py-2 text-small text-ink">
      <p className="min-w-0 flex-1">
        <span className="font-display font-semibold">{t("update.ready")}</span> {t("update.hint")}
      </p>
      <button
        type="button"
        onClick={applyUpdate}
        className="flex h-9 shrink-0 items-center gap-2 rounded-control bg-paper-raised px-3 font-display font-semibold text-ink hover:bg-paper"
      >
        <RefreshCw size={16} aria-hidden="true" />
        {t("update.reload")}
      </button>
    </div>
  );
}

/** A small card that offers to put the app on the home screen. Gone for good once closed. */
function InstallHint() {
  const state = useSyncExternalStore(subscribeInstallState, getInstallState, getInstallState);
  // The device and how the app was opened do not change while it runs.
  const [device] = useState(() => ({ platform: detectPlatform(navigator), standalone: isStandalone() }));
  const mode = installHintMode({ ...device, ...state });
  if (mode === "hidden") return null;

  return (
    <aside aria-label={t("install.title")} className="px-2 pt-2 sm:px-3">
      <div className="mx-auto flex max-w-xl items-start gap-3 rounded-panel border-2 border-line bg-paper-raised py-3 pr-2 pl-4">
        <div className="min-w-0 flex-1">
          <p className="font-display font-semibold">{t("install.title")}</p>
          {mode === "prompt" ? (
            <>
              <p className="mt-1 text-small text-ink-muted">{t("install.body")}</p>
              <Button variant="primary" size="sm" className="mt-3" icon={<Download size={16} />} onClick={() => void promptInstall()}>
                {t("install.action")}
              </Button>
            </>
          ) : (
            <ol className="mt-2 flex flex-col gap-1.5 text-small text-ink-muted">
              <li className="flex items-center gap-2">
                <Share size={18} aria-hidden="true" className="shrink-0 text-accent" />
                {t("install.ios.share")}
              </li>
              <li className="flex items-center gap-2">
                <SquarePlus size={18} aria-hidden="true" className="shrink-0 text-accent" />
                {t("install.ios.add")}
              </li>
            </ol>
          )}
        </div>
        <IconButton label={t("install.dismiss")} onClick={dismissInstallHint}>
          <X size={20} />
        </IconButton>
      </div>
    </aside>
  );
}

/**
 * Pictures shared from another app are already in the outbox (the service worker put them there)
 * and go out like any other, as works by this device's artist. Here the app opens the import
 * list to show them, says when a share did not arrive, and moves in what an older version left in
 * Cache Storage.
 */
function ShareIntake() {
  const { openSheet } = useImport();
  const { engine, state } = useOutbox();
  const library = useLibrary();
  const role = library.data?.role;
  // Asked, and answered or not: offline, the list still opens to show what waits.
  const roleKnown = !library.isPending;
  const [params, setParams] = useSearchParams();
  const outcome = sharedOutcome(params.toString());
  const handled = useRef(false);

  useEffect(() => {
    void takeLegacySharedFiles().then((files) => {
      if (files.length > 0) engine.enqueue(files, { kind: "work", artistId: null, title: "" }, { source: "share", actingId: null });
    });
  }, [engine]);

  useEffect(() => {
    if (outcome === "none" || !state.loaded || !roleKnown) return;
    if (handled.current) return;
    handled.current = true;
    if (outcome === "failed") showToast({ tone: "danger", message: t("share.failed") });
    else if (role !== "replica") openSheet();
    // The address has done its job; a reload should not repeat the message.
    const next = new URLSearchParams(params);
    next.delete(SHARED_PARAM);
    setParams(next, { replace: true });
  }, [outcome, state.loaded, roleKnown, role, params, setParams, openSheet]);

  // A read-only copy can take no drawings: shared pictures have nowhere to go from here.
  const strandedShares = useMemo(
    () => (role === "replica" ? state.items.filter((item) => item.source === "share" && item.status !== "done") : []),
    [role, state.items],
  );
  useEffect(() => {
    if (strandedShares.length === 0) return;
    for (const item of strandedShares) engine.remove(item.id);
    showToast({ tone: "danger", message: t("share.readOnly") });
  }, [strandedShares, engine]);

  return null;
}
