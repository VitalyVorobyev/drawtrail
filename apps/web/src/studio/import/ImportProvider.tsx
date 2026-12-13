import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { errorMessage } from "../../api/errors";
import { markWallsStale, queryKeys, removeFromWalls } from "../../api/queries";
import { trashArtwork } from "../../api/studio";
import { t } from "../../messages";
import { useOutbox } from "../../outbox/OutboxContext";
import { countUploads } from "../../outbox/uploadQueue";
import type { UploadItem } from "../../outbox/uploadQueue";
import { useProfile } from "../../profile/ProfileContext";
import { showToast } from "../../ui/toast";
import { ImportContext } from "./ImportContext";
import type { ImportContextValue } from "./ImportContext";
import { fileKey } from "./files";
import { ImportSheet } from "./ImportSheet";

/** Picked files and shared pictures: what the import list shows. Photos from the camera and added pages have their own places. */
export function isImportItem(item: UploadItem): boolean {
  return item.source === "import" || item.source === "share";
}

/**
 * The import list and its sheet, on top of the app's one upload engine (the outbox): files are
 * added there, and the list shows how they are doing while the artist looks at something else.
 */
export function ImportProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const { acting, profiles, deviceArtistId } = useProfile();
  const { engine, state } = useOutbox();
  const [open, setOpen] = useState(false);
  const [chosenArtist, setChosenArtist] = useState<string | null>(null);

  const items = useMemo(() => state.items.filter(isImportItem), [state.items]);
  // A choice in the sheet holds for this batch; the next one starts from the device's artist again.
  const artistId = profiles.some((profile) => profile.id === chosenArtist) && chosenArtist ? chosenArtist : deviceArtistId;

  // When a batch ends while the list is not on screen, say how it went.
  const reported = useRef(0);
  useEffect(() => {
    if (items.length === 0 || countUploads(items).active > 0) return;
    const batch = items.filter((item) => item.seq > reported.current);
    if (batch.length === 0) return;
    reported.current = Math.max(...batch.map((item) => item.seq));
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
      const { skipped } = engine.enqueue(
        files,
        { kind: "work", artistId, title: "" },
        { source: "import", actingId: acting.id, keyOf: fileKey },
      );
      if (skipped > 0) showToast({ message: t("import.skipped", { skipped }) });
    },
    [engine, artistId, acting.id],
  );

  const removeCopies = useCallback(
    (only?: string) => {
      const copies = items.filter(
        (item) => item.duplicate && !item.copyRemoved && item.resultId && (only === undefined || item.id === only),
      );
      for (const item of copies) {
        if (!item.resultId) continue;
        const artworkId = item.resultId;
        // To the trash, not gone: the copy can be taken back out.
        trashArtwork(artworkId).then(
          () => {
            engine.markCopyRemoved(item.id);
            removeFromWalls(client, artworkId);
            markWallsStale();
            void client.invalidateQueries({ queryKey: queryKeys.artwork(artworkId) });
            void client.invalidateQueries({ queryKey: queryKeys.trash });
          },
          (error: unknown) => showToast({ tone: "danger", message: errorMessage(error) }),
        );
      }
    },
    [items, engine, client],
  );

  const value = useMemo<ImportContextValue>(
    () => ({
      items,
      artistId,
      setArtistId: setChosenArtist,
      addFiles,
      retry: (id) => engine.retry(id),
      remove: (id) => engine.remove(id),
      clearFinished: () => engine.clearFinished(isImportItem),
      removeCopies,
      openSheet: () => setOpen(true),
    }),
    [items, artistId, addFiles, engine, removeCopies],
  );

  return (
    <ImportContext value={value}>
      {children}
      <ImportSheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setChosenArtist(null);
        }}
      />
    </ImportContext>
  );
}
