import { useQueryClient } from "@tanstack/react-query";
import { Download, FileBox, Film, Trash2 } from "lucide-react";
import { useId, useState } from "react";

import { errorMessage } from "../api/errors";
import { queryKeys, useArtworkWrite, useReadOnlyVisitor } from "../api/queries";
import { deleteAttachment } from "../api/studio";
import type { ArtworkDetail, Asset } from "../api/types";
import { uploadAttachment } from "../api/upload";
import { t } from "../messages";
import { IconButton } from "../ui/Button";
import { FilePick } from "../ui/FilePick";
import { showToast } from "../ui/toast";

/** "1.4 MB": sizes for people, in decimal units as file managers show them. */
export function formatBytes(bytes: number): string {
  const units = ["B", "kB", "MB", "GB"] as const;
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit] ?? "B"}`;
}

/** The files that travel with a work without being pages: the project file and the time-lapse. */
export function attachmentsOf(detail: ArtworkDetail): Asset[] {
  return detail.assets.filter((asset) => asset.role === "native_source" || asset.role === "timelapse");
}

/** A digital work's project file and time-lapse: attach, download, take off. The bytes are kept as given. */
export function Attachments({ detail, readOnly = false }: { detail: ArtworkDetail; readOnly?: boolean }) {
  const client = useQueryClient();
  const headingId = useId();
  const [progress, setProgress] = useState<number | null>(null);
  const remove = useArtworkWrite(deleteAttachment);
  const readOnlyVisitor = useReadOnlyVisitor();
  const files = attachmentsOf(detail).filter((asset) => !readOnlyVisitor || asset.role !== "native_source");

  const attach = async (role: "native_source" | "timelapse", file: File | undefined) => {
    if (!file || progress !== null) return;
    setProgress(0);
    try {
      await uploadAttachment(detail.id, role, file, setProgress);
      await client.invalidateQueries({ queryKey: queryKeys.artwork(detail.id) });
    } catch (error) {
      showToast({ tone: "danger", message: errorMessage(error) });
    } finally {
      setProgress(null);
    }
  };

  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="text-lead">
        {t("files.title")}
      </h2>
      <p className="text-small text-ink-muted">{t("files.hint")}</p>

      {files.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-2">
          {files.map((asset) => {
            const name = asset.original_filename ?? t(`files.role.${asset.role === "timelapse" ? "timelapse" : "native_source"}`);
            return (
              <li key={asset.id} className="flex items-center gap-3 rounded-control border-2 border-line bg-paper py-1.5 pr-1.5 pl-3">
                <span aria-hidden="true" className="shrink-0 text-ink-muted">
                  {asset.role === "timelapse" ? <Film size={20} /> : <FileBox size={20} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{name}</p>
                  <p className="text-small text-ink-muted">
                    {t(`files.role.${asset.role === "timelapse" ? "timelapse" : "native_source"}`)} · {formatBytes(asset.size_bytes)}
                  </p>
                </div>
                <a
                  href={asset.original_url}
                  download={asset.original_filename ?? true}
                  aria-label={t("files.download", { name })}
                  title={t("files.download", { name })}
                  className="grid size-9 pointer-coarse:size-11 shrink-0 place-items-center rounded-pill text-ink hover:bg-paper-sunk"
                >
                  <Download size={18} aria-hidden="true" />
                </a>
                {readOnly ? null : (
                  <IconButton
                    label={t("files.remove", { name })}
                    className="size-9! pointer-coarse:size-11!"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(asset.id)}
                  >
                    <Trash2 size={16} />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      {progress !== null ? (
        <div
          role="progressbar"
          aria-label={t("files.uploading")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="mt-3 h-1.5 overflow-hidden rounded-pill bg-paper-sunk"
        >
          <div
            className="h-full rounded-pill bg-accent transition-[width] duration-200"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
      ) : readOnly ? null : (
        <div className="mt-3 flex flex-wrap gap-2">
          <FilePick
            size="sm"
            icon={<FileBox size={16} />}
            label={t("files.addProject")}
            onFiles={([file]) => void attach("native_source", file)}
          />
          <FilePick
            size="sm"
            accept="video/*,image/gif,image/webp,image/png"
            icon={<Film size={16} />}
            label={t("files.addTimelapse")}
            onFiles={([file]) => void attach("timelapse", file)}
          />
        </div>
      )}
    </section>
  );
}
