import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import { showToast } from "../ui/toast";
import { apiGet, apiPost } from "./client";
import { ApiError, errorMessage } from "./errors";
import { patchProfile } from "./studio";
import type { ArtworkDetail, ArtworkList, ArtworkSummary, Cover, NewProfile, Profile, ProfilePatch } from "./types";

/** Works fetched per request. The API allows up to 200; a full page fills several screens. */
export const WALL_PAGE_SIZE = 200;

/** How the wall is sorted and narrowed. Mirrors the address bar (`studio/filters.ts`). */
export interface WallFilters {
  /** `imported`: newest import first. `created`: latest creation date first, unknown dates last. */
  sort: "imported" | "created";
  /** Only the acting profile's favourites. */
  favorite: boolean;
  artist: string | null;
  /** Tag labels; a work must carry every one of them. */
  tags: readonly string[];
  /** Only works without any tag. */
  untagged: boolean;
  /** One section per tag; a work stands under each of its tags, works without tags last. */
  group: boolean;
}

export const ALL_WORKS: WallFilters = { sort: "imported", favorite: false, artist: null, tags: [], untagged: false, group: false };

const WALL_PREFIX = ["artworks", "wall"] as const;

export const queryKeys = {
  library: ["library"] as const,
  profiles: ["profiles"] as const,
  walls: WALL_PREFIX,
  /** The filters are the last part of the key, so a cached wall can be asked what it shows. */
  wall: (filters: WallFilters) => [...WALL_PREFIX, filters] as const,
  artwork: (id: string) => ["artworks", "detail", id] as const,
  tags: ["tags"] as const,
  trash: ["trash"] as const,
};

type WallData = InfiniteData<ArtworkList, string | null>;

/** This server's library: its name and whether this is the family's library or a read-only copy of it (ADR 0012). */
export function useLibrary() {
  return useQuery({
    queryKey: queryKeys.library,
    queryFn: ({ signal }) => apiGet("/api/library", { signal }),
    // A copy reports its sync state here: look again now and then, and often while a pull runs.
    refetchInterval: (query) => {
      const replica = query.state.data?.replica;
      return replica ? (replica.in_progress ? 2_000 : 60_000) : false;
    },
  });
}

/** True on a replica or when the signed-in visitor has view-only access: nothing can be changed here. */
export function useReadOnly(): boolean {
  const library = useLibrary().data;
  return library?.role === "replica" || library?.can_write === false;
}

/** True for a view-only visitor on the primary (not a local replica): skips profile picking and hides personal/trash chrome. */
export function useReadOnlyVisitor(): boolean {
  const library = useLibrary().data;
  return library?.role === "primary" && library.can_write === false;
}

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

/** Puts a changed profile into the cached list. */
export function applyProfile(client: QueryClient, profile: Profile): void {
  client.setQueryData<Profile[]>(queryKeys.profiles, (list) => list?.map((item) => (item.id === profile.id ? profile : item)));
}

export function useUpdateProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ProfilePatch }) => patchProfile(id, patch),
    onSuccess: (profile) => applyProfile(client, profile),
  });
}

/** The wall: works in the order and selection `filters` ask for, loaded page by page. */
export function useWall(filters: WallFilters = ALL_WORKS) {
  return useInfiniteQuery({
    queryKey: queryKeys.wall(filters),
    queryFn: ({ pageParam, signal }) =>
      apiGet("/api/artworks", {
        query: {
          limit: WALL_PAGE_SIZE,
          ...(filters.sort === "created" ? { sort: "created" as const } : {}),
          ...(filters.favorite ? { favorite: true } : {}),
          ...(filters.artist ? { artist: filters.artist } : {}),
          ...(filters.tags.length > 0 ? { tag: [...filters.tags] } : {}),
          ...(filters.untagged ? { untagged: true } : {}),
          ...(filters.group ? { group: "tag" as const } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        signal,
      }),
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

export function useTags() {
  return useQuery({ queryKey: queryKeys.tags, queryFn: ({ signal }) => apiGet("/api/tags", { signal }) });
}

export function useTrash() {
  return useInfiniteQuery({
    queryKey: queryKeys.trash,
    queryFn: ({ pageParam, signal }) =>
      apiGet("/api/trash", { query: { limit: WALL_PAGE_SIZE, ...(pageParam ? { cursor: pageParam } : {}) }, signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
}

/** The cover of a work as the wall needs it, from the full record. */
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
    tag_ids: detail.tags.map((tag) => tag.id),
    group_tag: null,
  };
}

function mapWalls(client: QueryClient, change: (items: ArtworkSummary[]) => ArtworkSummary[]): void {
  client.setQueriesData<WallData>({ queryKey: WALL_PREFIX }, (data) =>
    data ? { ...data, pages: data.pages.map((page) => ({ ...page, items: change(page.items) })) } : data,
  );
}

/**
 * Edits change what the filters and the sort would answer. Refetching every loaded page after
 * each keystroke-sized save would be heavy and would reshuffle the wall under the open work, so
 * the cached walls are patched in place and refetched once, when the artwork page closes.
 */
let wallsStale = false;

export function markWallsStale(): void {
  wallsStale = true;
}

export function refreshStaleWalls(client: QueryClient): void {
  if (!wallsStale) return;
  wallsStale = false;
  void client.invalidateQueries({ queryKey: WALL_PREFIX });
  void client.invalidateQueries({ queryKey: queryKeys.tags });
}

/** Stores the full record a write returned, and shows it on every cached wall where the work already is. */
export function applyDetail(client: QueryClient, detail: ArtworkDetail): void {
  client.setQueryData(queryKeys.artwork(detail.id), detail);
  const summary = summaryOf(detail);
  // On a wall grouped by tag the work keeps the section it stands in until the wall is fetched again.
  mapWalls(client, (items) => items.map((item) => (item.id === detail.id ? { ...summary, group_tag: item.group_tag } : item)));
  markWallsStale();
}

/** After tags changed on many works, or a tag itself changed: everything that shows tags is fetched again. */
export function refreshAfterTagChange(client: QueryClient): Promise<void> {
  wallsStale = false;
  return Promise.all([
    client.invalidateQueries({ queryKey: queryKeys.tags }),
    // Walls and the cached records of single works.
    client.invalidateQueries({ queryKey: ["artworks"] }),
  ]).then(() => undefined);
}

/** Takes a work off every cached wall (it went to the trash). */
export function removeFromWalls(client: QueryClient, artworkId: string): void {
  mapWalls(client, (items) => (items.some((item) => item.id === artworkId) ? items.filter((item) => item.id !== artworkId) : items));
}

/** Puts a freshly imported work at the top of the cached walls it belongs on, without refetching. */
export function addToWall(client: QueryClient, detail: ArtworkDetail): void {
  client.setQueryData(queryKeys.artwork(detail.id), detail);
  for (const [key, data] of client.getQueriesData<WallData>({ queryKey: WALL_PREFIX })) {
    const shows = key[2] as WallFilters | undefined;
    const first = data?.pages[0];
    if (!data || !first || !shows) continue;
    // A new work has no date, no tags and is nobody's favourite: it tops only the import-order walls
    // that are not narrowed by a tag. (Grouped by tag, it belongs at the far end instead.)
    if (shows.sort !== "imported" || shows.favorite || shows.tags.length > 0 || shows.group) continue;
    if (shows.artist !== null && shows.artist !== detail.artist_id) continue;
    if (data.pages.some((page) => page.items.some((item) => item.id === detail.id))) continue;
    client.setQueryData<WallData>(key, {
      ...data,
      pages: [{ ...first, items: [summaryOf(detail), ...first.items] }, ...data.pages.slice(1)],
    });
  }
  markWallsStale();
}

/**
 * A write that answers with the whole work. The answer goes into the caches; a failure is told
 * in a toast, since most of these are saved from a field losing focus with nowhere else to say it.
 */
export function useArtworkWrite<Input>(write: (input: Input) => Promise<ArtworkDetail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (detail) => applyDetail(client, detail),
    onError: (error) => showToast({ tone: "danger", message: errorMessage(error) }),
  });
}

/** A write on a work that answers with something else (a story, a comment): the work is fetched again. */
export function useArtworkRefresh<Input, Output>(artworkId: string, write: (input: Input) => Promise<Output>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.artwork(artworkId) }),
    onError: (error) => showToast({ tone: "danger", message: errorMessage(error) }),
  });
}
