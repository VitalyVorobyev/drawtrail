/** Shared pieces for component tests: synthetic records and a stand-in for the server. */
import { render } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";

import type { ArtworkDetail, ArtworkList, ArtworkSummary, Library, Profile } from "../api/types";
import { AppRoutes, Providers, createQueryClient } from "../App";

export const artist: Profile = {
  id: "profile-artist",
  display_name: "Mika",
  kind: "child",
  has_pin: false,
  birth_date: null,
  created_at: "2026-01-01T00:00:00Z",
};
export const parent: Profile = {
  id: "profile-parent",
  display_name: "Sam",
  kind: "adult",
  has_pin: false,
  birth_date: null,
  created_at: "2026-01-01T00:00:00Z",
};

const SHA = "a".repeat(64);
const PAGE = "page-1";

export function work(id: string, overrides: Partial<ArtworkSummary> = {}): ArtworkSummary {
  return {
    id,
    artist_id: artist.id,
    cover: {
      page_id: PAGE,
      sha256: SHA,
      width: 1200,
      height: 800,
      thumbnail_url: `/api/media/${SHA}/thumb`,
      preview_url: `/api/media/${SHA}/preview`,
    },
    created_at: "2026-02-01T10:00:00Z",
    created_date: { precision: "unknown", value: null },
    is_favorite: false,
    origin: "paper",
    page_count: 1,
    state: "finished",
    title: null,
    trashed_at: null,
    ...overrides,
  };
}

export function detailOf(summary: ArtworkSummary): ArtworkDetail {
  const cover = summary.cover;
  return {
    id: summary.id,
    artist_id: summary.artist_id,
    assets: [],
    comments: [],
    cover_page_id: PAGE,
    created_at: summary.created_at,
    created_by: summary.artist_id,
    created_date: summary.created_date,
    duplicate_of: [],
    is_favorite: summary.is_favorite,
    medium: null,
    origin: summary.origin,
    pages: [
      {
        id: PAGE,
        label: null,
        position: 0,
        correction: null,
        width: cover?.width ?? null,
        height: cover?.height ?? null,
        thumbnail_url: cover?.thumbnail_url ?? null,
        preview_url: cover?.preview_url ?? null,
        assets: [
          {
            id: "asset-1",
            sha256: cover?.sha256 ?? SHA,
            width: cover?.width ?? null,
            height: cover?.height ?? null,
            thumbnail_url: cover?.thumbnail_url ?? null,
            preview_url: cover?.preview_url ?? null,
            original_url: `/api/media/${cover?.sha256 ?? SHA}/original`,
            original_filename: "synthetic.png",
            mime_type: "image/png",
            role: "original",
            size_bytes: 1234,
            duplicate_of: [],
            imported_at: summary.created_at,
            imported_by: summary.artist_id,
          },
        ],
      },
    ],
    physical_height_mm: null,
    physical_location: null,
    physical_width_mm: null,
    state: summary.state,
    story: null,
    tags: [],
    title: summary.title,
    trashed_at: null,
    updated_at: summary.created_at,
    updated_by: null,
  };
}

export interface FakeServer {
  profiles: Profile[];
  works: ArtworkSummary[];
  /** Works in the trash. */
  trash?: ArtworkSummary[];
  /** The PIN of every profile with `has_pin`. */
  pin?: string;
  /** What `GET /api/library` answers; the family's own library when left out. */
  library?: Library;
}

export const replicaLibrary: Library = {
  id: "library-1",
  name: "DrawTrail",
  role: "replica",
  replica: {
    primary_url: "http://mini.test",
    interval_secs: 300,
    in_progress: false,
    phase: null,
    last_attempt_at: "2026-03-01T10:00:00Z",
    last_sync_at: "2026-03-01T10:00:05Z",
    last_sync_status: "ok",
    last_error: null,
    originals_present: 3,
    originals_expected: 3,
  },
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Replaces `fetch` with a tiny in-memory DrawTrail API. Returns the mock, for assertions on requests. */
export function stubServer(server: FakeServer) {
  const mock = vi.fn<typeof fetch>((input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://drawtrail.test");
    const method = init?.method ?? "GET";

    if (url.pathname === "/api/library" && method === "GET") {
      return Promise.resolve(json(200, server.library ?? { id: "library-1", name: "DrawTrail", role: "primary", replica: null }));
    }
    if (url.pathname === "/api/trash" && method === "GET") {
      return Promise.resolve(json(200, { items: server.trash ?? [], next_cursor: null } satisfies ArtworkList));
    }
    if (url.pathname === "/api/trash/empty" && method === "POST") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { pin?: string };
      const headers = new Headers(init?.headers);
      const acting = server.profiles.find((profile) => profile.id === headers.get("X-Drawtrail-Profile")) ?? server.profiles[0];
      if (acting?.kind !== "adult") return Promise.resolve(json(403, { code: "adult_required" }));
      if (acting.has_pin && body.pin === undefined) return Promise.resolve(json(403, { code: "pin_required" }));
      if (acting.has_pin && body.pin !== server.pin) return Promise.resolve(json(403, { code: "pin_incorrect" }));
      const deleted = server.trash?.length ?? 0;
      server.trash = [];
      return Promise.resolve(json(200, { artworks_deleted: deleted, files_deleted: deleted }));
    }
    const verify = /^\/api\/profiles\/(.+)\/verify-pin$/.exec(url.pathname);
    if (verify && method === "POST") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { pin?: string };
      return Promise.resolve(json(200, { valid: body.pin === server.pin }));
    }
    if (url.pathname === "/api/tags" && method === "GET") return Promise.resolve(json(200, []));
    if (url.pathname === "/api/profiles" && method === "GET") return Promise.resolve(json(200, server.profiles));
    if (url.pathname === "/api/profiles" && method === "POST") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { display_name: string; kind: Profile["kind"] };
      const created: Profile = { ...artist, id: `profile-${server.profiles.length + 1}`, display_name: body.display_name, kind: body.kind };
      server.profiles = [...server.profiles, created];
      return Promise.resolve(json(201, created));
    }
    if (url.pathname === "/api/artworks" && method === "GET") {
      const list: ArtworkList = { items: server.works, next_cursor: null };
      return Promise.resolve(json(200, list));
    }
    const match = /^\/api\/artworks\/(.+)$/.exec(url.pathname);
    if (match && method === "GET") {
      const found = server.works.find((candidate) => candidate.id === match[1]);
      return Promise.resolve(found ? json(200, detailOf(found)) : json(404, { code: "not_found" }));
    }
    if (match && method === "PATCH") {
      const patch = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Partial<ArtworkSummary>;
      const found = server.works.find((candidate) => candidate.id === match[1]);
      if (!found) return Promise.resolve(json(404, { code: "not_found" }));
      const changed = { ...found, ...patch };
      server.works = server.works.map((candidate) => (candidate === found ? changed : candidate));
      return Promise.resolve(json(200, detailOf(changed)));
    }
    return Promise.resolve(json(404, { code: "not_found" }));
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** Renders the whole app at `route` with a fresh query cache. */
export function renderApp(route = "/"): RenderResult {
  return render(
    <Providers client={createQueryClient()}>
      <MemoryRouter initialEntries={[route]}>
        <AppRoutes />
      </MemoryRouter>
    </Providers>,
  );
}

/** happy-dom does no layout; give elements a width so the wall has something to lay out in. */
export function stubLayoutWidth(width: number): () => void {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
  return () => {
    if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
  };
}
