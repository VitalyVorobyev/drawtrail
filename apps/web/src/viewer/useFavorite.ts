import { useQueryClient } from "@tanstack/react-query";

import { errorMessage } from "../api/errors";
import { applyDetail, queryKeys } from "../api/queries";
import { setFavorite } from "../api/studio";
import type { ArtworkDetail } from "../api/types";
import { showToast } from "../ui/toast";

/** Turns a work's favourite on or off, showing the change at once and taking it back, with a toast, if the server refuses. */
export function useFavorite(workId: string, favorite: boolean): () => void {
  const client = useQueryClient();
  return () => {
    const wantsFavorite = !favorite;
    const set = (value: boolean) => {
      client.setQueryData<ArtworkDetail>(queryKeys.artwork(workId), (current) => (current ? { ...current, is_favorite: value } : current));
      const known = client.getQueryData<ArtworkDetail>(queryKeys.artwork(workId));
      if (known) applyDetail(client, known);
    };
    set(wantsFavorite);
    setFavorite(workId, wantsFavorite).catch((error: unknown) => {
      set(!wantsFavorite);
      showToast({ tone: "danger", message: errorMessage(error) });
    });
  };
}
