import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import { apiGet, apiPost } from "./client";
import { ApiError } from "./errors";
import type { ArtworkDetail, ArtworkList, ArtworkSummary, Cover, NewProfile, Profile } from "./types";

/** Works fetched per request. The API allows up to 200; a full page fills several screens. */
export const WALL_PAGE_SIZE = 200;

export const queryKeys = {
  profiles: ["profiles"] as const,
  wall: ["artworks", "wall"] as const,
  artwork: (id: string) => ["artworks", "detail", id] as const,
};

type WallData = InfiniteData<ArtworkList, string | null>;

export function useProfiles() {
  return useQuery({
    queryKey: queryKeys.profiles,
    queryFn: ({ signal }) => apiGet("/api/profiles", { signal }),
    staleTime: 60_000,
  });
}

export function useCreateProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (profile: NewProfile) => apiPost("/api/profiles", profile),
    onSuccess: (created) => {
      // Known at once, so the new person can be chosen without waiting for a refetch.
      client.setQueryData<Profile[]>(queryKeys.profiles, (list) => (list ? [...list, created] : list));
      return client.invalidateQueries({ queryKey: queryKeys.profiles });
    },
  });
}

/** The wall: every work, newest import first, loaded page by page. */
export function useWall() {
  return useInfiniteQuery({
    queryKey: queryKeys.wall,
    queryFn: ({ pageParam, signal }) =>
      apiGet("/api/artworks", { query: { limit: WALL_PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
}

export function useArtwork(id: string) {
  return useQuery({
    queryKey: queryKeys.artwork(id),
    queryFn: ({ signal }) => apiGet("/api/artworks/{id}", { path: { id }, signal }),
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
}

/** The cover of a work as the wall needs it, from the full record an upload returns. */
export function coverOf(detail: ArtworkDetail): Cover | null {
  const page = detail.pages.find((candidate) => candidate.id === detail.cover_page_id) ?? detail.pages[0];
  const file = page?.assets.find((candidate) => candidate.role === "original" || candidate.role === "render");
  if (!page?.thumbnail_url || !page.preview_url || !file) return null;
  return {
    page_id: page.id,
    sha256: file.sha256,
    width: page.width,
    height: page.height,
    thumbnail_url: page.thumbnail_url,
    preview_url: page.preview_url,
  };
}

export function summaryOf(detail: ArtworkDetail): ArtworkSummary {
  return {
    id: detail.id,
    artist_id: detail.artist_id,
    cover: coverOf(detail),
    created_at: detail.created_at,
    created_date: detail.created_date,
    is_favorite: detail.is_favorite,
    trashed_at: detail.trashed_at,
    origin: detail.origin,
    page_count: detail.pages.length,
    state: detail.state,
    title: detail.title,
  };
}

/** Puts a freshly imported work at the top of the cached wall, without refetching it. */
export function addToWall(client: QueryClient, detail: ArtworkDetail): void {
  client.setQueryData(queryKeys.artwork(detail.id), detail);
  client.setQueryData<WallData>(queryKeys.wall, (data) => {
    const first = data?.pages[0];
    if (!data || !first) return data;
    if (data.pages.some((page) => page.items.some((item) => item.id === detail.id))) return data;
    return { ...data, pages: [{ ...first, items: [summaryOf(detail), ...first.items] }, ...data.pages.slice(1)] };
  });
}
