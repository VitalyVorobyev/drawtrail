import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, Check, Crop, FilePlus2, RotateCw, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";

import { errorMessage } from "../../api/errors";
import { addToWall, applyDetail } from "../../api/queries";
import { patchArtwork } from "../../api/studio";
import type { ArtworkDetail } from "../../api/types";
import { uploadArtwork, uploadPage } from "../../api/upload";
import { CorrectionEditor } from "../../correction/CorrectionEditor";
import { cn } from "../../lib/cn";
import { CAPTURE_ARTIST_KEY, readStored, writeStored } from "../../lib/storage";
import { t } from "../../messages";
import { Avatar } from "../../profile/Avatar";
import { useProfile } from "../../profile/ProfileContext";
import { useWakeLock } from "../../pwa/wakeLock";
import { Button, IconButton } from "../../ui/Button";
import { Spinner } from "../../ui/Spinner";
import { showToast } from "../../ui/toast";
import { IMPORT_ACCEPT } from "../import/files";
import { CaptureSession, defaultCaptureArtist } from "./captureSession";
import type { CaptureCalls, CaptureState } from "./captureSession";

type Session = CaptureSession<ArtworkDetail>;

/**
 * `/?do=capture` is where the installed app's "Photograph" shortcut opens (manifest.webmanifest).
 * A page cannot open the camera by itself: the browser wants a tap first. So the shortcut lands on
 * one big button, and that tap is the camera.
 */
const LAUNCH_PARAM = "do";
const LAUNCH_CAPTURE = "capture";

/**
 * Photograph a paper drawing: one tap opens the camera, the photo is sent while the review
 * screen is already up, and "Done" is the only thing left to press. A title and straightening
 * are there for whoever wants them; "Add a page" keeps shooting into the same work.
 *
 * The camera is the browser's file input with the camera hint, which gives the full-resolution
 * photo and works over plain http (SYSTEM_DESIGN).
 */
export function CaptureButton() {
  const client = useQueryClient();
  const { acting, profiles } = useProfile();
  const input = useRef<HTMLInputElement>(null);
  const intent = useRef<"work" | "page">("work");
  const [session, setSession] = useState<Session | null>(null);
  const [open, setOpen] = useState(false);

  const [params, setParams] = useSearchParams();
  const asked = params.get(LAUNCH_PARAM) === LAUNCH_CAPTURE;
  const [launching, setLaunching] = useState(asked);
  useEffect(() => {
    if (!asked) return;
    // Remembered in state (a shortcut always loads the page afresh); the address goes back to the
    // plain wall, so a reload does not ask again.
    const next = new URLSearchParams(params);
    next.delete(LAUNCH_PARAM);
    setParams(next, { replace: true });
  }, [asked, params, setParams]);

  // Photographing a pile of drawings: the screen stays on between shots.
  useWakeLock(launching || (session !== null && open));

  const calls = useMemo<CaptureCalls<ArtworkDetail>>(
    () => ({
      createArtwork: (file, artistId, onProgress) => uploadArtwork(file, artistId, onProgress),
      addPage: (artworkId, file, onProgress) => uploadPage(artworkId, file, onProgress),
      saveFields: (artworkId, fields) =>
        patchArtwork(artworkId, {
          ...(fields.title === undefined ? {} : { title: fields.title || null }),
          ...(fields.artistId === undefined ? {} : { artist_id: fields.artistId }),
        }),
      idOf: (detail) => detail.id,
      onDetail: (detail, created) => (created ? addToWall(client, detail) : applyDetail(client, detail)),
    }),
    [client],
  );

  /** When a capture left running in the background ends: say so, or bring the review back if it failed. */
  const follow = (finished: Session) => {
    void finished.settled().then((state) => {
      if (state.phase === "failed") {
        setSession(finished);
        setOpen(true);
        showToast({ tone: "danger", message: t("capture.failedLater") });
        return;
      }
      // Everything is stored: the device's own copies of the photos are no longer shown.
      for (const shot of state.shots) {
        if (shot.previewUrl) URL.revokeObjectURL(shot.previewUrl);
      }
      if (state.phase === "saved") showToast({ tone: "ok", message: t("capture.savedToast") });
    });
  };

  const onPhoto = (file: File) => {
    // Shown straight from the device while it is on its way to the server.
    const previewUrl = typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null;
    if (intent.current === "page" && session) {
      session.add(file, previewUrl);
      return;
    }
    if (session) follow(session);
    const artistId = defaultCaptureArtist(acting, profiles, readStored(CAPTURE_ARTIST_KEY));
    const fresh = new CaptureSession(calls, artistId);
    fresh.add(file, previewUrl);
    setSession(fresh);
    setOpen(true);
    setLaunching(false);
  };

  const shoot = (kind: "work" | "page") => {
    intent.current = kind;
    input.current?.click();
  };

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={IMPORT_ACCEPT}
        capture="environment"
        aria-label={t("capture.button")}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const [file] = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (file) onPhoto(file);
        }}
      />
      <button
        type="button"
        onClick={() => shoot("work")}
        className={cn(
          "fixed right-4 z-20 flex h-16 items-center gap-2 rounded-pill bg-accent pr-6 pl-5 font-display text-lead font-bold text-accent-ink shadow-lift transition-transform active:scale-95",
          // For hands, not for a desk: on every phone and tablet, and on narrow windows.
          "lg:hidden lg:pointer-coarse:flex",
          "bottom-[calc(env(safe-area-inset-bottom)+1rem)] md:bottom-6",
        )}
      >
        <Camera size={26} aria-hidden="true" />
        {t("capture.button")}
      </button>

      {launching && !(session && open) ? <CaptureLauncher onShoot={() => shoot("work")} onClose={() => setLaunching(false)} /> : null}

      {session && open ? (
        <CaptureReview
          session={session}
          onShoot={shoot}
          onDone={() => {
            setOpen(false);
            follow(session);
            setSession(null);
          }}
        />
      ) : null}
    </>
  );
}

/** Where the "Photograph" shortcut lands: the whole screen is the way to the camera. */
function CaptureLauncher({ onShoot, onClose }: { onShoot: () => void; onClose: () => void }) {
  return (
    <Dialog.Root open onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className={cn("animate-fade-in fixed inset-0 z-40 flex flex-col bg-stage text-stage-ink outline-none", STAGE_INSETS)}
        >
          <div className="flex justify-end p-2">
            <IconButton label={t("capture.launch.close")} variant="stage" onClick={onClose}>
              <X size={22} />
            </IconButton>
          </div>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 pb-[max(2rem,env(safe-area-inset-bottom))] text-center">
            <Dialog.Title className="text-title">{t("capture.launch.title")}</Dialog.Title>
            <button
              type="button"
              autoFocus
              onClick={onShoot}
              className="flex size-44 flex-col items-center justify-center gap-2 rounded-pill bg-accent font-display text-lead font-bold text-accent-ink shadow-lift transition-transform focus-visible:outline-stage-ink active:scale-95"
            >
              <Camera size={56} aria-hidden="true" />
              {t("capture.launch.button")}
            </button>
            <p className="max-w-[32ch] text-small text-stage-ink-muted">{t("capture.hint")}</p>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A full-screen stage keeps clear of the notch and the rounded corners; its own bottom bar minds the home indicator. */
const STAGE_INSETS = "pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]";

function statusLine(state: CaptureState<ArtworkDetail>): string {
  if (state.phase === "saved")
    return state.shots.length > 1 ? t("capture.status.savedPages", { pages: state.shots.length }) : t("capture.status.saved");
  if (state.phase === "failed") {
    const failed = state.shots.find((shot) => shot.status === "failed");
    return `${t("capture.status.failed")} ${failed ? errorMessage(failed.error) : ""}`.trim();
  }
  const sending = state.shots.find((shot) => shot.status === "uploading");
  return sending ? t("capture.status.sending", { percent: Math.round(sending.progress * 100) }) : t("capture.status.saving");
}

interface CaptureReviewProps {
  session: Session;
  onShoot: (kind: "work" | "page") => void;
  onDone: () => void;
}

/** The quick look after a photo: there it is, it is being saved, and that can be all. */
function CaptureReview({ session, onShoot, onDone }: CaptureReviewProps) {
  const { profiles } = useProfile();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [straightening, setStraightening] = useState(false);
  const [localBroken, setLocalBroken] = useState(false);
  const titleId = useId();
  const done = useRef<HTMLButtonElement>(null);

  // The photo just taken is shown straight from the device. The server's picture takes over when
  // the page has been straightened, or when this browser cannot draw the file (HEIC).
  const page = state.detail?.pages.at(-1);
  const allStored = state.shots.every((shot) => shot.status === "done");
  const local = state.shots.at(-1)?.previewUrl ?? null;
  const stored = allStored ? (page?.preview_url ?? null) : null;
  const picture = local && !localBroken && !(stored && page?.correction) ? local : stored;

  if (straightening && page) {
    return (
      <Dialog.Root open onOpenChange={(next) => !next && setStraightening(false)}>
        <Dialog.Portal>
          <Dialog.Content
            aria-describedby={undefined}
            className={cn("fixed inset-0 z-40 flex flex-col bg-stage text-stage-ink outline-none", STAGE_INSETS)}
          >
            <Dialog.Title className="sr-only">{t("correction.title")}</Dialog.Title>
            <CorrectionEditor
              page={page}
              onClose={(saved) => {
                setStraightening(false);
                if (saved) session.adopt(saved);
              }}
            />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return (
    <Dialog.Root open onOpenChange={(next) => !next && onDone()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          // Focus goes to "Done", not to the name field: a focused field would raise the phone's keyboard over the photo.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            done.current?.focus({ preventScroll: true });
          }}
          className={cn("animate-fade-in fixed inset-0 z-40 flex flex-col bg-stage text-stage-ink outline-none", STAGE_INSETS)}
        >
          {/* The photo fills what the controls leave and never grows over them, whatever its shape. */}
          <div className="relative min-h-0 flex-1">
            {picture ? (
              <img
                src={picture}
                alt={t("capture.photoAlt")}
                onError={() => setLocalBroken(true)}
                className="absolute inset-3 size-[calc(100%-1.5rem)] object-contain"
              />
            ) : (
              <div className="grid size-full place-items-center">
                <Spinner label={t("common.loading")} className="text-stage-ink-muted" />
              </div>
            )}
          </div>

          <div className="flex flex-col gap-3 rounded-t-panel bg-stage-raised px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="flex items-center gap-3">
              <Dialog.Title className="sr-only">{t("capture.title")}</Dialog.Title>
              <p role="status" className="flex min-w-0 flex-1 items-center gap-2 font-display text-lead font-semibold">
                {state.phase === "saved" ? (
                  <Check aria-hidden="true" className="shrink-0 text-ok" />
                ) : state.phase === "saving" ? (
                  <Spinner className="shrink-0" />
                ) : null}
                <span className="min-w-0">{statusLine(state)}</span>
              </p>
              {state.phase === "failed" ? (
                <Button
                  variant="stage"
                  size="sm"
                  className="border-2 border-stage-ink-muted"
                  icon={<RotateCw size={16} />}
                  onClick={() => session.retry()}
                >
                  {t("common.retry")}
                </Button>
              ) : null}
            </div>

            <div>
              <label htmlFor={titleId} className="sr-only">
                {t("capture.name")}
              </label>
              <input
                id={titleId}
                value={state.fields.title}
                maxLength={200}
                autoComplete="off"
                enterKeyHint="done"
                placeholder={t("capture.name.placeholder")}
                onChange={(event) => session.setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
                className="h-11 w-full rounded-control border-2 border-stage-ink-muted/50 bg-stage px-3 text-lead text-stage-ink placeholder:text-stage-ink-muted focus:border-stage-ink focus-visible:outline-stage-ink"
              />
            </div>

            {profiles.length > 1 ? (
              <fieldset>
                <legend className="sr-only">{t("import.artist")}</legend>
                <div className="flex gap-2 overflow-x-auto p-1">
                  {profiles.map((profile) => (
                    <label
                      key={profile.id}
                      className={cn(
                        "flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-pill border-2 py-1 pr-3 pl-1 font-display text-small font-semibold",
                        "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-stage-ink",
                        profile.id === state.fields.artistId ? "border-stage-ink bg-stage" : "border-transparent text-stage-ink-muted",
                      )}
                    >
                      <input
                        type="radio"
                        name="capture-artist"
                        value={profile.id}
                        checked={profile.id === state.fields.artistId}
                        onChange={() => {
                          session.setArtist(profile.id);
                          writeStored(CAPTURE_ARTIST_KEY, profile.id);
                        }}
                        className="sr-only"
                      />
                      <Avatar name={profile.display_name} className="size-7 text-small" />
                      <span className="max-w-32 truncate">{profile.display_name}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="stage"
                className="bg-stage!"
                icon={<Crop size={18} />}
                disabled={!page || !allStored}
                onClick={() => setStraightening(true)}
              >
                {t("capture.corners")}
              </Button>
              <Button variant="stage" className="bg-stage!" icon={<FilePlus2 size={18} />} onClick={() => onShoot("page")}>
                {t("capture.addPage")}
              </Button>
              <Button variant="stage" className="h-14! bg-stage!" icon={<Camera size={20} />} onClick={() => onShoot("work")}>
                {t("capture.another")}
              </Button>
              <Button ref={done} variant="primary" className="h-14! text-lead!" icon={<Check size={22} />} onClick={onDone}>
                {t("capture.done")}
              </Button>
            </div>
            <p className="text-center text-small text-stage-ink-muted">{t("capture.hint")}</p>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
