import { useQueryClient } from "@tanstack/react-query";
import { Download, RefreshCw, Share, SquarePlus, WifiOff, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";

import { useLibrary } from "../api/queries";
import { t } from "../messages";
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
import { getReachability, probeServer, subscribeReachability } from "./reachability";
import { applyUpdate, isUpdateReady, subscribeUpdateReady } from "./serviceWorker";
import { SHARED_PARAM, sharedOutcome, takeSharedFiles } from "./sharedFiles";
import { useAutoRetry } from "./useAutoRetry";

/**
 * What the shell says about the app as an installed thing, under the top bar: the home server
 * does not answer, a new version is ready, and how to put the app on the home screen. Also takes
 * in pictures shared from another app. Each part renders nothing most of the time.
 */
export function ShellNotices() {
  return (
    <>
      <UnreachableBanner />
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
 * Pictures shared from another app wait on the device (shareStash.ts) until someone is here and
 * the server has said what it is. Then they go into the ordinary import list under the acting
 * profile, with the same progress and duplicate flags as files that were picked.
 */
function ShareIntake() {
  const { addFiles, openSheet } = useImport();
  const role = useLibrary().data?.role;
  const [params, setParams] = useSearchParams();
  const outcome = sharedOutcome(params.toString());
  const told = useRef(false);

  useEffect(() => {
    // Not known yet whether this copy can take drawings: the files keep waiting.
    if (!role) return;
    let current = true;
    void takeSharedFiles().then((files) => {
      if (files.length > 0) {
        if (role === "replica") {
          showToast({ tone: "danger", message: t("share.readOnly") });
        } else {
          addFiles(files);
          openSheet();
        }
      } else if (outcome === "failed" && !told.current) {
        told.current = true;
        showToast({ tone: "danger", message: t("share.failed") });
      }
      if (!current || outcome === "none") return;
      // The address has done its job; a reload should not repeat the message.
      const next = new URLSearchParams(params);
      next.delete(SHARED_PARAM);
      setParams(next, { replace: true });
    });
    return () => {
      current = false;
    };
  }, [role, outcome, params, setParams, addFiles, openSheet]);

  return null;
}
