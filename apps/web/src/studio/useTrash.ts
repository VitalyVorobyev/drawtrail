import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { errorMessage } from "../api/errors";
import { applyDetail, markWallsStale, queryKeys, removeFromWalls } from "../api/queries";
import { restoreArtwork, trashArtwork } from "../api/studio";
import { eachLimited } from "../lib/eachLimited";
import { t } from "../messages";
import { showToast } from "../ui/toast";

/** Requests in flight at once when many works go to the trash or come back. */
const AT_ONCE = 6;

export interface TrashOptions {
  /** What the toast says once the works are in the trash (it carries Undo). */
  message: (moved: number) => string;
  /** What a second toast says once Undo has brought them back; nothing when left out. */
  restoredMessage?: (restored: number) => string;
  /**
   * Leave the walls as they are until the viewer closes (they are marked stale), instead of
   * fetching them now: the viewer is stepping through that very list.
   */
  deferWalls?: boolean;
}

export interface RestoreOptions {
  /** What a toast says once the works are back; nothing when left out. */
  message?: (restored: number) => string;
}

/**
 * Moving works to the trash and back, for the wall's select mode and for the viewer alike: the
 * requests (a few at a time; one failure does not stop the rest), what the caches show
 * meanwhile, and the toasts with their Undo. Failures are shown as a toast, never thrown.
 */
export function useTrash() {
  const client = useQueryClient();

  const restore = useCallback(
    async (ids: readonly string[], options: RestoreOptions = {}): Promise<string[]> => {
      const back = await eachLimited(ids, AT_ONCE, async (id) => applyDetail(client, await restoreArtwork(id)));
      void client.invalidateQueries({ queryKey: queryKeys.walls });
      void client.invalidateQueries({ queryKey: queryKeys.trash });
      void client.invalidateQueries({ queryKey: queryKeys.tags });
      if (back.failed.length > 0) showToast({ tone: "danger", message: errorMessage(back.error) });
      else if (options.message) showToast({ tone: "ok", message: options.message(back.done.length) });
      return back.done;
    },
    [client],
  );

  /** Resolves with the ids that went to the trash. */
  const trash = useCallback(
    async (ids: readonly string[], options: TrashOptions): Promise<string[]> => {
      const moved = await eachLimited(ids, AT_ONCE, async (id) => {
        client.setQueryData(queryKeys.artwork(id), await trashArtwork(id));
        removeFromWalls(client, id);
      });
      if (options.deferWalls) markWallsStale();
      else void client.invalidateQueries({ queryKey: queryKeys.walls });
      void client.invalidateQueries({ queryKey: queryKeys.trash });
      if (!options.deferWalls) void client.invalidateQueries({ queryKey: queryKeys.tags });
      if (moved.failed.length > 0) showToast({ tone: "danger", message: errorMessage(moved.error) });
      if (moved.done.length === 0) return [];
      showToast({
        message: options.message(moved.done.length),
        duration: 10_000,
        action: {
          label: t("common.undo"),
          run: () => void restore(moved.done, options.restoredMessage ? { message: options.restoredMessage } : {}),
        },
      });
      return moved.done;
    },
    [client, restore],
  );

  return { trash, restore };
}
