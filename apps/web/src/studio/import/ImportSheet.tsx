import { Check, Copy, FolderOpen, ImagePlus, RotateCw } from "lucide-react";
import { useRef } from "react";
import { Link } from "react-router";

import { errorMessage } from "../../api/errors";
import { cn } from "../../lib/cn";
import { t } from "../../messages";
import { paths } from "../../paths";
import { Avatar } from "../../profile/Avatar";
import { useProfile } from "../../profile/ProfileContext";
import { Button, IconButton } from "../../ui/Button";
import { Sheet } from "../../ui/Sheet";
import { IMPORT_ACCEPT, picturesOf } from "./files";
import { useImport } from "./ImportContext";
import { countUploads } from "./uploadQueue";
import type { UploadItem } from "./uploadQueue";

/** Whether this browser can hand over a whole folder from the picker. */
const CAN_PICK_FOLDER = typeof HTMLInputElement !== "undefined" && "webkitdirectory" in HTMLInputElement.prototype;

export function ImportSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { profiles } = useProfile();
  const { items, artistId, setArtistId, addFiles, retry, clearFinished, removeCopies } = useImport();
  const input = useRef<HTMLInputElement>(null);
  const counts = countUploads(items);

  const summary =
    counts.total === 0
      ? null
      : counts.active > 0
        ? t("import.summary.active", { done: counts.done, total: counts.total })
        : counts.failed > 0
          ? t("import.summary.failed", { done: counts.done, failed: counts.failed })
          : counts.duplicates > 0
            ? t("import.summary.duplicates", { done: counts.done, duplicates: counts.duplicates })
            : t("import.summary.done", { done: counts.done });

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("import.title")}
      footer={
        <>
          <p aria-live="polite" className="mr-auto min-w-0 text-small text-ink-muted">
            {summary}
          </p>
          {counts.total > 0 && counts.active === 0 ? (
            <Button variant="quiet" onClick={clearFinished}>
              {t("import.clear")}
            </Button>
          ) : null}
          <Button variant="soft" onClick={() => onOpenChange(false)}>
            {t("import.done")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <fieldset>
          <legend className="mb-2 text-small font-medium text-ink-muted">{t("import.artist")}</legend>
          <div className="flex flex-wrap gap-2">
            {profiles.map((profile) => (
              <label
                key={profile.id}
                className={cn(
                  "flex h-11 cursor-pointer items-center gap-2 rounded-pill border-2 py-1 pr-4 pl-1 font-display font-semibold",
                  "has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
                  profile.id === artistId ? "border-accent bg-accent-soft" : "border-line hover:border-accent",
                )}
              >
                <input
                  type="radio"
                  name="import-artist"
                  value={profile.id}
                  checked={profile.id === artistId}
                  onChange={() => setArtistId(profile.id)}
                  className="sr-only"
                />
                <Avatar name={profile.display_name} className="size-8" />
                <span className="max-w-40 truncate">{profile.display_name}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <input
            ref={input}
            type="file"
            multiple
            accept={IMPORT_ACCEPT}
            aria-label={t("import.choose")}
            className="sr-only"
            tabIndex={-1}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              // Reset first, so picking the same file again still fires a change.
              event.target.value = "";
              if (files.length > 0) addFiles(files);
            }}
          />
          <Button variant="primary" icon={<ImagePlus size={20} />} className="w-full" onClick={() => input.current?.click()}>
            {items.length > 0 ? t("import.chooseMore") : t("import.choose")}
          </Button>
          {CAN_PICK_FOLDER ? <FolderPick label={t("import.chooseFolder")} onFiles={(files) => addFiles(picturesOf(files))} /> : null}
          <p className="mt-2 text-small text-ink-muted">
            <span className="hidden md:inline">{t("import.dropHint")}</span>
            <span className="md:hidden">{t("import.cameraHint")}</span>
          </p>
        </div>

        {counts.duplicates > 0 && counts.active === 0 ? (
          <div className="rounded-control border-2 border-line bg-paper p-3">
            <p className="font-medium">{t("import.duplicates.title", { duplicates: counts.duplicates })}</p>
            <p className="mt-1 text-small text-ink-muted">{t("import.duplicates.body")}</p>
            <Button size="sm" className="mt-2" onClick={() => removeCopies()}>
              {t("import.duplicates.removeAll")}
            </Button>
          </div>
        ) : null}

        {items.length > 0 ? (
          <ul aria-label={t("import.list")} className="flex flex-col">
            {items.map((item) => (
              <UploadRow
                key={item.id}
                item={item}
                onRetry={() => retry(item.id)}
                onRemoveCopy={() => removeCopies(item.id)}
                onNavigate={() => onOpenChange(false)}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </Sheet>
  );
}

function statusText(item: UploadItem): string {
  switch (item.status) {
    case "queued":
      return t("import.status.queued");
    case "uploading":
      return t("import.status.uploading", { percent: Math.round(item.progress * 100) });
    case "done":
      return item.copyRemoved ? t("import.status.copyRemoved") : item.duplicate ? t("import.status.duplicate") : t("import.status.done");
    case "failed":
      return `${t("import.status.failed")}. ${errorMessage(item.error)}`;
  }
}

/** A button that asks for a folder and hands back every file inside it. */
function FolderPick({ label, onFiles }: { label: string; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={(element) => {
          input.current = element;
          // Not a React prop: the attribute is what makes the picker offer folders.
          element?.setAttribute("webkitdirectory", "");
        }}
        type="file"
        multiple
        aria-label={label}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          onFiles(files);
        }}
      />
      <Button
        variant="soft"
        icon={<FolderOpen size={20} />}
        className="mt-2 hidden w-full md:inline-flex"
        onClick={() => input.current?.click()}
      >
        {label}
      </Button>
    </>
  );
}

function UploadRow({
  item,
  onRetry,
  onRemoveCopy,
  onNavigate,
}: {
  item: UploadItem;
  onRetry: () => void;
  onRemoveCopy: () => void;
  onNavigate: () => void;
}) {
  const failed = item.status === "failed";
  const percent = Math.round(item.progress * 100);
  const flagged = item.duplicate && !item.copyRemoved;
  return (
    <li
      data-status={item.status}
      data-duplicate={flagged || undefined}
      className="flex items-center gap-3 border-t border-line py-2 first:border-t-0"
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{item.name}</p>
        <p className={cn("text-small", failed ? "text-danger" : "text-ink-muted")}>{statusText(item)}</p>
        {item.status === "uploading" || item.status === "queued" ? (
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
            <button type="button" onClick={onRemoveCopy} className="font-display font-semibold text-accent underline underline-offset-4">
              {t("import.duplicates.removeOne")}
            </button>
          </p>
        ) : null}
      </div>
      {failed ? (
        <IconButton label={`${t("common.retry")}: ${item.name}`} variant="soft" onClick={onRetry}>
          <RotateCw size={18} />
        </IconButton>
      ) : flagged ? (
        <Copy aria-hidden="true" className="mx-3 shrink-0 text-ink-muted" />
      ) : item.status === "done" ? (
        <Check aria-hidden="true" className="mx-3 shrink-0 text-ok" />
      ) : null}
    </li>
  );
}
