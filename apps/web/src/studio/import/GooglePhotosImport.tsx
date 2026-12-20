import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudDownload, ExternalLink, LogOut } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { apiGet, apiSend } from "../../api/client";
import { errorMessage } from "../../api/errors";
import { queryKeys } from "../../api/queries";
import type { GooglePhotosAuthStart, GooglePhotosStatus, PickerSessionCreated, PickerSessionStatus } from "../../api/types";
import { t } from "../../messages";
import { Button } from "../../ui/Button";
import { Spinner } from "../../ui/Spinner";

const GP_STATUS_KEY = ["google-photos", "status"] as const;

/**
 * In-app Google Photos Picker section inside `ImportSheet` (ADR 0016).
 * Rendered only when the server reports `google_photos_enabled` for the current writer.
 */
export function GooglePhotosImport({ artistId }: { artistId: string }) {
  const client = useQueryClient();
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [pickerUri, setPickerUri] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [pollMs, setPollMs] = useState(3000);
  const [sessionStatus, setSessionStatus] = useState<PickerSessionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalidatedSession = useRef<string | null>(null);

  const status = useQuery({
    queryKey: GP_STATUS_KEY,
    queryFn: ({ signal }) => apiGet("/api/google-photos/status", { signal }),
    refetchInterval: (query) => (authUrl && !query.state.data?.connected ? 2000 : false),
  });

  const { refetch: refetchStatus } = status;
  const connected = status.data?.connected ?? false;
  const activeAuthUrl = connected ? null : authUrl;

  // Re-check auth status immediately when returning from Google's window on iOS.
  useEffect(() => {
    if (!activeAuthUrl && !sessionId) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        if (activeAuthUrl) void refetchStatus();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [activeAuthUrl, sessionId, refetchStatus]);

  const pollSession = useCallback(
    async (sid: string) => {
      try {
        const next = await apiGet("/api/google-photos/sessions/{id}", {
          path: { id: sid },
        });
        setSessionStatus(next);
        if (next.state === "done" || next.state === "error") {
          setSessionId(null);
          setPickerUri(null);
          if (next.state === "done" && invalidatedSession.current !== sid) {
            invalidatedSession.current = sid;
            void client.invalidateQueries({ queryKey: queryKeys.walls });
            void client.invalidateQueries({ queryKey: queryKeys.tags });
          }
        }
      } catch (err) {
        setError(errorMessage(err));
        setSessionId(null);
      }
    },
    [client],
  );

  useEffect(() => {
    if (!sessionId) return;
    const timer = window.setInterval(() => void pollSession(sessionId), pollMs);
    const onVisible = () => {
      if (document.visibilityState === "visible") void pollSession(sessionId);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, pollMs, pollSession]);

  const startConnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const started = await apiSend<GooglePhotosAuthStart>("POST", "/api/google-photos/auth/start");
      setAuthUrl(started.auth_url);
      window.open(started.auth_url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const startPicking = async () => {
    setBusy(true);
    setError(null);
    setSessionStatus(null);
    invalidatedSession.current = null;
    try {
      const created = await apiSend<PickerSessionCreated>("POST", "/api/google-photos/sessions", { artist_id: artistId });
      setSessionId(created.session_id);
      setPickerUri(created.picker_uri);
      setPollMs(Math.max(2000, Math.min(10_000, created.poll_interval_ms)));
      window.open(created.picker_uri, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiSend<GooglePhotosStatus>("POST", "/api/google-photos/disconnect");
      setSessionId(null);
      setPickerUri(null);
      setSessionStatus(null);
      setAuthUrl(null);
      await status.refetch();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const doneCount = sessionStatus ? sessionStatus.added + sessionStatus.existed + sessionStatus.skipped + sessionStatus.failed : 0;

  return (
    <div className="rounded-control border-2 border-line bg-paper p-3">
      <div className="flex items-center gap-2">
        <CloudDownload size={18} aria-hidden="true" className="shrink-0 text-accent" />
        <p className="font-display font-semibold">{t("import.google.title")}</p>
        {connected ? (
          <Button
            variant="quiet"
            size="sm"
            className="ml-auto"
            icon={<LogOut size={14} />}
            disabled={busy}
            onClick={() => void disconnect()}
          >
            {t("import.google.disconnect")}
          </Button>
        ) : null}
      </div>

      {!connected ? (
        <div className="mt-2 flex flex-col gap-2">
          <Button variant="soft" className="w-full" disabled={busy || status.isPending} onClick={() => void startConnect()}>
            {t("import.google.connect")}
          </Button>
          {activeAuthUrl ? (
            <div className="flex flex-col gap-1.5 text-small text-ink-muted">
              <p className="flex items-center gap-2">
                <Spinner label={t("common.loading")} />
                {t("import.google.waitingAuth")}
              </p>
              <a
                href={activeAuthUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 font-display font-semibold text-accent underline"
              >
                <ExternalLink size={14} aria-hidden="true" />
                {t("import.google.openAuth")}
              </a>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <Button variant="soft" className="w-full" disabled={busy || sessionId !== null} onClick={() => void startPicking()}>
            {t("import.google.pick")}
          </Button>

          {pickerUri && sessionId ? (
            <div className="flex flex-col gap-1.5 text-small text-ink-muted">
              <p className="flex items-center gap-2">
                <Spinner label={t("common.loading")} />
                {sessionStatus?.state === "importing"
                  ? t("import.google.importing", { done: doneCount, total: sessionStatus.total })
                  : t("import.google.waitingPicker")}
              </p>
              {sessionStatus?.state !== "importing" ? (
                <a
                  href={pickerUri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-display font-semibold text-accent underline"
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  {t("import.google.openPicker")}
                </a>
              ) : null}
            </div>
          ) : null}

          {sessionStatus?.state === "done" ? (
            <p aria-live="polite" className="text-small text-ok">
              {sessionStatus.skipped > 0 || sessionStatus.failed > 0
                ? t("import.google.doneWithExtras", {
                    added: sessionStatus.added,
                    existed: sessionStatus.existed,
                    skipped: sessionStatus.skipped,
                    failed: sessionStatus.failed,
                  })
                : t("import.google.done", { added: sessionStatus.added, existed: sessionStatus.existed })}
            </p>
          ) : null}

          {sessionStatus?.state === "error" ? (
            <p role="alert" className="text-small text-danger">
              {t("import.google.failed")}
            </p>
          ) : null}
        </div>
      )}

      {error ? (
        <p role="alert" className="mt-2 text-small text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
