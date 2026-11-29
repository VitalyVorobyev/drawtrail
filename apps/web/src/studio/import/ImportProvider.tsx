import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { errorMessage } from "../../api/errors";
import { addToWall, markWallsStale, queryKeys, removeFromWalls } from "../../api/queries";
import { trashArtwork } from "../../api/studio";
import type { ArtworkDetail } from "../../api/types";
import { uploadArtwork } from "../../api/upload";
import { t } from "../../messages";
import { useProfile } from "../../profile/ProfileContext";
import { showToast } from "../../ui/toast";
import { ImportContext } from "./ImportContext";
import type { ImportContextValue } from "./ImportContext";
import { fileKey } from "./files";
import { ImportSheet } from "./ImportSheet";
import { UploadQueue, countUploads } from "./uploadQueue";
import type { UploadFn, UploadItem } from "./uploadQueue";

/** Uploads in flight at once. Enough to keep a home network busy without starving the wall's own requests. */
const CONCURRENCY = 3;

export interface ImportProviderProps {
  children: ReactNode;
  /** The upload itself; replaced in tests. */
  upload?: UploadFn<ArtworkDetail>;
}

/**
 * Owns the import queue for the whole app, so uploads keep going while the artist looks at
 * something else, and renders the import sheet.
 */
export function ImportProvider({ children, upload = uploadArtwork }: ImportProviderProps) {
  const client = useQueryClient();
  const { acting, profiles } = useProfile();
  const [open, setOpen] = useState(false);
  const [chosenArtist, setChosenArtist] = useState<string | null>(null);

  const [queue] = useState(
    () =>
      new UploadQueue<ArtworkDetail>({
        upload,
        concurrency: CONCURRENCY,
        onUploaded: (detail) => addToWall(client, detail),
        inspect: (detail) => ({ id: detail.id, duplicate: detail.duplicate_of.length > 0 }),
        keyOf: fileKey,
      }),
  );

  const items = useSyncExternalStore<readonly UploadItem[]>(queue.subscribe, queue.getSnapshot, queue.getSnapshot);
  const artistId = profiles.some((profile) => profile.id === chosenArtist) && chosenArtist ? chosenArtist : acting.id;

  // When a batch ends while the list is not on screen, say how it went.
  const reported = useRef(0);
  useEffect(() => {
    if (items.length === 0 || countUploads(items).active > 0) return;
    const batch = items.filter((item) => item.id > reported.current);
    if (batch.length === 0) return;
    reported.current = Math.max(...batch.map((item) => item.id));
    if (open) return;
    const { done, failed, duplicates } = countUploads(batch);
    if (duplicates > 0 && failed === 0) {
      showToast({
        message: t("import.toast.duplicates", { done, duplicates }),
        action: { label: t("import.toast.open"), run: () => setOpen(true) },
      });
    } else if (failed > 0) {
      showToast({
        tone: "danger",
        message: t("import.toast.failed", { done, failed }),
        action: { label: t("import.toast.open"), run: () => setOpen(true) },
      });
    } else {
      showToast({ tone: "ok", message: t("import.toast.done", { done }) });
    }
  }, [items, open]);

  const addFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) {
        showToast({ tone: "danger", message: t("import.noFiles") });
        return;
      }
      const skipped = queue.add(files, artistId);
      if (skipped > 0) showToast({ message: t("import.skipped", { skipped }) });
    },
    [queue, artistId],
  );

  const removeCopies = useCallback(
    (only?: number) => {
      const copies = queue
        .getSnapshot()
        .filter((item) => item.duplicate && !item.copyRemoved && item.resultId && (only === undefined || item.id === only));
      for (const item of copies) {
        if (!item.resultId) continue;
        const artworkId = item.resultId;
        // To the trash, not gone: the copy can be taken back out.
        trashArtwork(artworkId).then(
          () => {
            queue.markCopyRemoved(item.id);
            removeFromWalls(client, artworkId);
            markWallsStale();
            void client.invalidateQueries({ queryKey: queryKeys.artwork(artworkId) });
            void client.invalidateQueries({ queryKey: queryKeys.trash });
          },
          (error: unknown) => showToast({ tone: "danger", message: errorMessage(error) }),
        );
      }
    },
    [queue, client],
  );

  const value = useMemo<ImportContextValue>(
    () => ({
      items,
      artistId,
      setArtistId: setChosenArtist,
      addFiles,
      retry: (id) => queue.retry(id),
      clearFinished: () => queue.clearFinished(),
      removeCopies,
      openSheet: () => setOpen(true),
    }),
    [items, artistId, addFiles, queue, removeCopies],
  );

  return (
    <ImportContext value={value}>
      {children}
      <ImportSheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          // The next import starts as the acting profile again.
          if (!next) setChosenArtist(null);
        }}
      />
    </ImportContext>
  );
}
