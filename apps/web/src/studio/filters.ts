import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";

import { ALL_WORKS } from "../api/queries";
import type { WallFilters } from "../api/queries";

/**
 * The wall's sort and filters live in the address (`?sort=made&fav=1&artist=…&tag=…`), so a view
 * can be bookmarked, shared with the family and survives a reload. Defaults are left out.
 */
export function filtersFromSearch(params: URLSearchParams): WallFilters {
  return {
    sort: params.get("sort") === "made" ? "created" : "imported",
    favorite: params.get("fav") === "1",
    artist: params.get("artist") || null,
    tag: params.get("tag") || null,
  };
}

/** The query string for `filters`, with its `?`, or an empty string for the plain wall. */
export function searchFromFilters(filters: WallFilters): string {
  const params = new URLSearchParams();
  if (filters.sort === "created") params.set("sort", "made");
  if (filters.favorite) params.set("fav", "1");
  if (filters.artist) params.set("artist", filters.artist);
  if (filters.tag) params.set("tag", filters.tag);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function isFiltered(filters: WallFilters): boolean {
  return filters.favorite || filters.artist !== null || filters.tag !== null;
}

export function useWallFilters(): { filters: WallFilters; search: string; setFilters: (change: Partial<WallFilters>) => void } {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => filtersFromSearch(params), [params]);
  const search = searchFromFilters(filters);
  // The router applies a change a moment later. Until it has, the next change builds on what was
  // asked for, not on what the address still says, so two quick changes do not undo each other.
  const asked = useRef<WallFilters | null>(null);
  useEffect(() => {
    asked.current = null;
  }, [params]);
  const setFilters = useCallback(
    (change: Partial<WallFilters>) => {
      const next = { ...(asked.current ?? filters), ...change };
      asked.current = next;
      setParams(new URLSearchParams(searchFromFilters(next)), { replace: true });
    },
    [setParams, filters],
  );
  return { filters, search, setFilters };
}

export { ALL_WORKS };
