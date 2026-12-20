import { FolderOpen, ImagePlus } from "lucide-react";
import { useRef } from "react";
import { Link } from "react-router";

import { useLibrary } from "../../api/queries";
import { t } from "../../messages";
import { paths } from "../../paths";
import { useOutbox } from "../../outbox/OutboxContext";
import { UploadRow } from "../../outbox/UploadRow";
import { countUploads } from "../../outbox/uploadQueue";
import { ArtistChips } from "../../profile/ArtistChips";
import { useProfile } from "../../profile/ProfileContext";
import { detectPlatform } from "../../pwa/installHint";
import { Button } from "../../ui/Button";
import { Sheet } from "../../ui/Sheet";
import { IMPORT_ACCEPT, picturesOf } from "./files";
import { GooglePhotosImport } from "./GooglePhotosImport";
import { useImport } from "./ImportContext";

/** Whether this browser can hand over a whole folder from the picker. */
const CAN_PICK_FOLDER = typeof HTMLInputElement !== "undefined" && "webkitdirectory" in HTMLInputElement.prototype;

export function ImportSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { profiles } = useProfile();
  const library = useLibrary();
  const { items, artistId, setArtistId, addFiles, retry, remove, clearFinished, removeCopies } = useImport();
  const googlePhotosEnabled = library.data?.google_photos_enabled ?? false;
  const isIos = detectPlatform(navigator) === "ios";
  const input = useRef<HTMLInputElement>(null);
  const counts = countUploads(items);
  const { state } = useOutbox();
  const held = items.filter((item) => item.status === "queued" && (item.error !== null || state.paused)).length;

  const summary =
    counts.total === 0
      ? null
      : held > 0
        ? t("import.summary.held", { held })
        : counts.active > 0
          ? t("import.summary.active", { done: counts.done, total: counts.total })
          : counts.failed > 0
            ? t("import.summary.failed", { done: counts.done, failed: counts.failed })
            : counts.duplicates > 0
              ? t("import.summary.duplicates", { done: counts.done, duplicates: counts.duplicates })
              : counts.existed > 0
                ? t("import.summary.existed", { done: counts.done - counts.existed, existed: counts.existed })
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
        <ArtistChips profiles={profiles} value={artistId} onChange={setArtistId} legend={t("import.artist")} name="import-artist" />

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

        {googlePhotosEnabled ? (
          <GooglePhotosImport artistId={artistId} />
        ) : isIos ? (
          <p className="text-small text-ink-muted">
            {t("import.google.iosHint")}{" "}
            <Link to={paths.setup} onClick={() => onOpenChange(false)} className="font-display font-semibold text-accent underline">
              {t("import.google.iosHintLink")}
            </Link>
          </p>
        ) : null}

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
                onRemove={() => remove(item.id)}
                onRemoveCopy={() => removeCopies(item.id)}
                held={state.paused}
                onNavigate={() => onOpenChange(false)}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </Sheet>
  );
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
