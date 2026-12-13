import { Check, Copy, RotateCw, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { errorMessage } from "../api/errors";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { paths } from "../paths";
import { Button, IconButton } from "../ui/Button";
import { isUnreachableError } from "./uploadQueue";
import type { UploadItem } from "./uploadQueue";

/** What a row says about an item. `held`: nothing is being sent now (the studio has not answered yet). */
export function uploadStatusText(item: UploadItem, held = false): string {
  switch (item.status) {
    case "queued":
      if (item.error === null) return held ? t("outbox.status.unreachable") : t("import.status.queued");
      return isUnreachableError(item.error) ? t("outbox.status.unreachable") : `${t("outbox.status.again")} ${errorMessage(item.error)}`;
    case "uploading":
      return t("import.status.uploading", { percent: Math.round(item.progress * 100) });
    case "done":
      if (item.existed) return t("import.status.existed");
      return item.copyRemoved ? t("import.status.copyRemoved") : item.duplicate ? t("import.status.duplicate") : t("import.status.done");
    case "failed":
      return `${t("import.status.failed")}. ${errorMessage(item.error)}`;
  }
}

export interface UploadRowProps {
  item: UploadItem;
  onRetry: () => void;
  /** Takes it out of the outbox. Offered for what is not done yet. */
  onRemove?: (() => void) | undefined;
  onRemoveCopy?: (() => void) | undefined;
  /** Called when a link in the row leaves the list. */
  onNavigate?: (() => void) | undefined;
  /** Nothing is being sent now: a waiting item is kept until the studio answers. */
  held?: boolean;
}

/** One picture in a list of uploads: its name, how it is doing, and what can be done about it. */
export function UploadRow({ item, onRetry, onRemove, onRemoveCopy, onNavigate, held = false }: UploadRowProps) {
  const failed = item.status === "failed";
  const waitingAgain = item.status === "queued" && (item.error !== null || held);
  const percent = Math.round(item.progress * 100);
  const flagged = item.duplicate && !item.copyRemoved;
  const pending = item.status !== "done";
  // A photo taken in the app may exist nowhere else: removing it asks once more.
  const [confirming, setConfirming] = useState(false);
  if (confirming && onRemove) {
    return (
      <li data-status={item.status} className="flex flex-wrap items-center gap-2 border-t border-line py-2 first:border-t-0">
        <p className="min-w-0 flex-1 text-small">{t("outbox.remove.confirm", { name: item.name })}</p>
        <Button size="sm" variant="quiet" onClick={() => setConfirming(false)}>
          {t("outbox.remove.keep")}
        </Button>
        <Button size="sm" variant="soft" className="text-danger" onClick={onRemove}>
          {t("outbox.remove")}
        </Button>
      </li>
    );
  }
  return (
    <li
      data-status={item.status}
      data-duplicate={flagged || undefined}
      className="flex items-center gap-3 border-t border-line py-2 first:border-t-0"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{item.name}</p>
        <p className={cn("text-small", failed ? "text-danger" : "text-ink-muted")}>{uploadStatusText(item, held)}</p>
        {pending && !item.durable ? <p className="text-small text-danger">{t("outbox.item.notKept")}</p> : null}
        {item.status === "uploading" || (item.status === "queued" && !waitingAgain) ? (
          <div
            role="progressbar"
            aria-label={item.name}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="mt-1 h-1.5 overflow-hidden rounded-pill bg-paper-sunk"
          >
            <div className="h-full rounded-pill bg-accent transition-[width] duration-200" style={{ width: `${percent}%` }} />
          </div>
        ) : null}
        {flagged && item.resultId ? (
          <p className="mt-1 flex flex-wrap gap-x-4 text-small">
            <Link
              to={paths.work(item.resultId)}
              onClick={onNavigate}
              className="font-display font-semibold text-accent underline underline-offset-4"
            >
              {t("import.duplicates.look")}
            </Link>
            {onRemoveCopy ? (
              <button type="button" onClick={onRemoveCopy} className="font-display font-semibold text-accent underline underline-offset-4">
                {t("import.duplicates.removeOne")}
              </button>
            ) : null}
          </p>
        ) : null}
      </div>
      {failed || waitingAgain ? (
        <IconButton label={`${t("common.retry")}: ${item.name}`} variant="soft" onClick={onRetry}>
          <RotateCw size={18} />
        </IconButton>
      ) : flagged ? (
        <Copy aria-hidden="true" className="mx-3 shrink-0 text-ink-muted" />
      ) : item.status === "done" ? (
        <Check aria-hidden="true" className="mx-3 shrink-0 text-ok" />
      ) : null}
      {pending && onRemove ? (
        <IconButton label={`${t("outbox.remove")}: ${item.name}`} onClick={() => setConfirming(true)}>
          <X size={18} />
        </IconButton>
      ) : null}
    </li>
  );
}
