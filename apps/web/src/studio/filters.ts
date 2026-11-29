import { useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";

import { ALL_WORKS } from "../api/queries";
import type { WallFilters } from "../api/queries";
import { tagKey } from "../tags/tagLogic";

/** `labels` without empty ones and without the same tag twice (case does not make a new tag). */
function distinctTags(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const distinct: string[] = [];
  for (const label of labels) {
    const clean = label.trim();
    const key = tagKey(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    distinct.push(clean);
  }
  return distinct;
}

/**
 * The wall's sort and filters live in the address
 * (`?sort=made&fav=1&artist=…&tag=…&tag=…&untagged=1&group=tag`), so a view can be bookmarked,
 * shared with the family and survives a reload. Defaults are left out. `tag` repeats: a work must
 * carry every tag named.
 */
export function filtersFromSearch(params: URLSearchParams): WallFilters {
  const untagged = params.get("untagged") === "1";
  return {
    sort: params.get("sort") === "made" ? "created" : "imported",
    favorite: params.get("fav") === "1",
    artist: params.get("artist") || null,
    // "Without tags" and "with this tag" cannot both be true; the plainer one wins.
    tags: untagged ? [] : distinctTags(params.getAll("tag")),
    untagged,
    group: params.get("group") === "tag",
  };
}

/** The query string for `filters`, with its `?`, or an empty string for the plain wall. */
export function searchFromFilters(filters: WallFilters): string {
  const params = new URLSearchParams();
  if (filters.sort === "created") params.set("sort", "made");
  if (filters.favorite) params.set("fav", "1");
  if (filters.artist) params.set("artist", filters.artist);
  if (filters.untagged) params.set("untagged", "1");
  else for (const tag of distinctTags(filters.tags)) params.append("tag", tag);
  if (filters.group) params.set("group", "tag");
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** Whether the wall is narrowed. Sorting and grouping show everything, so they do not count. */
export function isFiltered(filters: WallFilters): boolean {
  return filters.favorite || filters.artist !== null || filters.tags.length > 0 || filters.untagged;
}

/** What "Show everything" changes: every narrowing off, order and grouping as they are. */
export const NO_FILTERS = { favorite: false, artist: null, tags: [], untagged: false } satisfies Partial<WallFilters>;

export function useWallFilters(): { filters: WallFilters; search: string; setFilters: (change: Partial<WallFilters>) => void } {
  const [params, setParams] = useSearchParams();
  // Keyed by the text of the address, so the list of tags stays the same object between renders.
  const text = params.toString();
  const filters = useMemo(() => filtersFromSearch(new URLSearchParams(text)), [text]);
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
