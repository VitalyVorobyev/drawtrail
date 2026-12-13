import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { useNavigate } from "react-router";

import { refreshStaleWalls, summaryOf, useArtwork, useWall } from "../api/queries";
import type { ArtworkSummary } from "../api/types";
import { paths } from "../paths";
import { useWallFilters } from "../studio/filters";

/**
 * Where the viewer stands on the wall: the work at the address, its neighbours in the order and
 * with the filters the wall has, and the ways to step and to leave. Stepping follows the wall
 * work by work, also when the wall shows them in sections per tag (one work can stand in several
 * places there), and loads further pages of the wall on demand.
 */
export function useWallStepping(id: string) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { filters, search } = useWallFilters();
  const stepping = useMemo(() => ({ ...filters, group: false }), [filters]);
  const wall = useWall(stepping);
  const detail = useArtwork(id);

  const works = useMemo(() => wall.data?.pages.flatMap((page) => page.items) ?? [], [wall.data]);
  const index = works.findIndex((candidate) => candidate.id === id);
  const onWall = index >= 0 ? works[index] : undefined;
  const work = onWall ?? (detail.data ? summaryOf(detail.data) : undefined);
  const previous = index > 0 ? works[index - 1] : undefined;
  const next = index >= 0 ? works[index + 1] : undefined;

  // Load further pages of the wall on demand: when stepping gets near the end of what is loaded,
  // and when this work was opened by its address and lies further down than the wall has got to.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = wall;
  const exists = detail.data !== undefined && detail.data.trashed_at === null;
  const wanted = (index >= 0 && index >= works.length - 2) || (index < 0 && exists && wall.data !== undefined);
  useEffect(() => {
    if (wanted && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [wanted, hasNextPage, isFetchingNextPage, fetchNextPage, works.length]);

  const close = useCallback(() => {
    refreshStaleWalls(client);
    void navigate({ pathname: paths.studio, search });
  }, [navigate, client, search]);
  const goTo = useCallback(
    (target: ArtworkSummary | undefined) => {
      // Replace, so Back leaves the viewer instead of replaying every drawing.
      if (target) void navigate(paths.work(target.id, search), { replace: true });
    },
    [navigate, search],
  );

  // Warm the neighbours' previews so stepping feels instant.
  const neighbourPreviews = [previous?.cover?.preview_url, next?.cover?.preview_url].filter((url) => url !== undefined).join("\n");
  useEffect(() => {
    for (const url of neighbourPreviews.split("\n")) {
      if (url) new Image().src = url;
    }
  }, [neighbourPreviews]);

  return { work, detail, previous, next, moreComing: wanted && hasNextPage, goTo, close };
}
