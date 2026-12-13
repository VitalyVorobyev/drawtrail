import { useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { errorMessage } from "../api/errors";
import { queryKeys, useLibrary } from "../api/queries";
import { pullNow } from "../api/studio";
import type { SyncStatus } from "../api/types";
import { isMessageKey, t } from "../messages";
import { Banner, BannerButton, BannerLink } from "../ui/Banner";
import { showToast } from "../ui/toast";

function when(iso: string, locale = "en-GB"): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(time);
}

/** One line about how fresh this copy is, from the replica's own status. */
export function syncLine(status: SyncStatus, locale?: string): string {
  if (status.in_progress) {
    return status.originals_expected > 0
      ? t("replica.syncing.count", { present: status.originals_present, expected: status.originals_expected })
      : t("replica.syncing");
  }
  const last = status.last_sync_at ? when(status.last_sync_at, locale) : null;
  if (status.last_sync_status === "failed") {
    const reasonKey = `replica.error.${status.last_error ?? ""}`;
    const reason = isMessageKey(reasonKey) ? t(reasonKey) : t("replica.error.other");
    return last ? t("replica.failed.since", { reason, when: last }) : t("replica.failed.never", { reason });
  }
  return last ? t("replica.synced", { when: last }) : t("replica.never");
}

/**
 * On a replica, a calm strip that says so on every screen: this is a copy, how fresh it is, and
 * a way to fetch the latest now. Renders nothing on the family's own library.
 */
export function ReplicaBanner({ onStage = false }: { onStage?: boolean }) {
  const client = useQueryClient();
  const library = useLibrary();
  const [starting, setStarting] = useState(false);
  const status = library.data?.role === "replica" ? library.data.replica : null;

  // When a pull lands, everything on screen may be out of date: fetch it again.
  const lastSync = status?.last_sync_at ?? null;
  const seen = useRef(lastSync);
  useEffect(() => {
    if (seen.current === lastSync) return;
    const first = seen.current === null && !status;
    seen.current = lastSync;
    if (!first) void client.invalidateQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.library[0] });
  }, [lastSync, status, client]);

  if (!status) return null;
  const busy = starting || status.in_progress;

  const sync = async () => {
    setStarting(true);
    try {
      client.setQueryData(queryKeys.library, { ...library.data, replica: await pullNow() });
    } catch (error) {
      showToast({ tone: "danger", message: errorMessage(error) });
    } finally {
      setStarting(false);
      void client.invalidateQueries({ queryKey: queryKeys.library });
    }
  };

  return (
    <Banner
      onStage={onStage}
      icon={<Copy size={16} />}
      title={t("replica.title")}
      action={
        <BannerButton
          onStage={onStage}
          disabled={busy}
          onClick={() => void sync()}
          icon={<RefreshCw size={16} className={busy ? "animate-spin" : undefined} />}
        >
          {t("replica.syncNow")}
        </BannerButton>
      }
    >
      {t("replica.body")}{" "}
      <span
        className={status.last_sync_status === "failed" && !status.in_progress ? (onStage ? "font-semibold" : "text-danger") : undefined}
      >
        {syncLine(status)}
      </span>{" "}
      {/^https?:\/\//i.test(status.primary_url) ? (
        <BannerLink href={status.primary_url} icon={<ExternalLink size={14} />}>
          {t("replica.openLive")}
        </BannerLink>
      ) : null}
    </Banner>
  );
}
