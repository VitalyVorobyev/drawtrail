/** Shared pieces for component tests: synthetic records and a stand-in for the server. */
import { render } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";

import type { ArtworkDetail, ArtworkList, ArtworkSummary, BulkTags, Library, Profile, Tag, TagPatch } from "../api/types";
import { AppRoutes, Providers, createQueryClient } from "../App";
import { setOutboxOpener } from "../outbox/deviceOutbox";
import { MemoryOutboxStore } from "../outbox/outboxStore";
import type { OutboxStore } from "../outbox/outboxStore";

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
    tag_ids: [],
    group_tag: null,
    ...overrides,
  };
}

export function tag(id: string, label: string, overrides: Partial<Tag> = {}): Tag {
  return {
    id,
    label,
    color: null,
    artwork_count: 0,
    cover_artwork_id: null,
    cover: null,
    last_tagged_at: null,
    created_at: "2026-02-01T10:00:00Z",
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
  /**
   * The library's tags; none when left out. Works carry them through `tag_ids`. When given, the
   * list of works honours `tag`, `untagged` and `group`, and counts are worked out from the works.
   */
  tags?: Tag[];
  /** The PIN of every profile with `has_pin`. */
  pin?: string;
  /** What `GET /api/library` answers; the family's own library when left out. */
  library?: Library;
}

export const replicaLibrary: Library = {
  id: "library-1",
  name: "DrawTrail",
  role: "replica",
  can_write: false,
  google_photos_enabled: false,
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

export const readOnlyLibrary: Library = {
  id: "library-1",
  name: "DrawTrail",
  role: "primary",
  can_write: false,
  google_photos_enabled: false,
  replica: null,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** The tags as the server lists them: by label, each with the number of works that carry it. */
function countedTags(server: FakeServer): Tag[] {
  return (server.tags ?? [])
    .map((candidate) => ({ ...candidate, artwork_count: server.works.filter((item) => item.tag_ids.includes(candidate.id)).length }))
    .sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
}

/** The works a list request answers with. Filters by tag only when the fake library has tags. */
function listedWorks(server: FakeServer, query: URLSearchParams): ArtworkSummary[] {
  const tags = server.tags;
  if (!tags) return server.works;
  const wanted = query.getAll("tag").map((label) => tags.find((candidate) => candidate.label.toLowerCase() === label.toLowerCase())?.id);
  const works = server.works.filter(
    (item) =>
      wanted.every((id) => id !== undefined && item.tag_ids.includes(id)) &&
      (query.get("untagged") !== "true" || item.tag_ids.length === 0),
  );
  if (query.get("group") !== "tag") return works;
  const sections = countedTags(server).flatMap((candidate) =>
    works
      .filter((item) => item.tag_ids.includes(candidate.id))
      .map((item) => ({ ...item, group_tag: { id: candidate.id, label: candidate.label, color: candidate.color } })),
  );
  return [...sections, ...works.filter((item) => item.tag_ids.length === 0)];
}

/** Replaces `fetch` with a tiny in-memory DrawTrail API. Returns the mock, for assertions on requests. */
export function stubServer(server: FakeServer) {
  const mock = vi.fn<typeof fetch>((input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://drawtrail.test");
    const method = init?.method ?? "GET";

    if (url.pathname === "/api/library" && method === "GET") {
      return Promise.resolve(
        json(
          200,
          server.library ?? {
            id: "library-1",
            name: "DrawTrail",
            role: "primary",
            can_write: true,
            google_photos_enabled: false,
            replica: null,
          },
        ),
      );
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
    if (url.pathname === "/api/tags" && method === "GET") return Promise.resolve(json(200, countedTags(server)));
    if (url.pathname === "/api/tags/bulk" && method === "POST") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as BulkTags;
      const key = (label: string) => label.trim().toLowerCase();
      const idsOf = (labels: readonly string[] | undefined, create: boolean) =>
        (labels ?? []).flatMap((label) => {
          let found = (server.tags ?? []).find((candidate) => key(candidate.label) === key(label));
          if (!found && create) {
            found = tag(`tag-${(server.tags ?? []).length + 1}`, label.trim());
            server.tags = [...(server.tags ?? []), found];
          }
          return found ? [found.id] : [];
        });
      const add = idsOf(body.add, true);
      const remove = new Set(idsOf(body.remove, false));
      server.works = server.works.map((candidate) =>
        body.artwork_ids.includes(candidate.id)
          ? { ...candidate, tag_ids: [...new Set([...candidate.tag_ids, ...add])].filter((id) => !remove.has(id)) }
          : candidate,
      );
      const known = new Set(server.works.map((candidate) => candidate.id));
      return Promise.resolve(
        json(200, {
          tagged: body.artwork_ids.filter((id) => known.has(id)),
          skipped_trashed: [],
          not_found: body.artwork_ids.filter((id) => !known.has(id)),
        }),
      );
    }
    const merge = /^\/api\/tags\/([^/]+)\/merge$/.exec(url.pathname);
    if (merge && method === "POST") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { into: string };
      const from = merge[1] ?? "";
      server.works = server.works.map((candidate) =>
        candidate.tag_ids.includes(from)
          ? { ...candidate, tag_ids: [...new Set(candidate.tag_ids.map((id) => (id === from ? body.into : id)))] }
          : candidate,
      );
      server.tags = (server.tags ?? []).filter((candidate) => candidate.id !== from);
      return Promise.resolve(
        json(
          200,
          countedTags(server).find((candidate) => candidate.id === body.into),
        ),
      );
    }
    const oneTag = /^\/api\/tags\/([^/]+)$/.exec(url.pathname);
    if (oneTag && method === "PATCH") {
      const patch = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as TagPatch;
      const clash = (server.tags ?? []).some(
        (candidate) => candidate.id !== oneTag[1] && candidate.label.toLowerCase() === patch.label?.toLowerCase(),
      );
      if (clash) return Promise.resolve(json(409, { code: "tag_exists", field: "label" }));
      server.tags = (server.tags ?? []).map((candidate) =>
        candidate.id === oneTag[1]
          ? {
              ...candidate,
              ...(typeof patch.label === "string" ? { label: patch.label } : {}),
              ...(patch.color === undefined ? {} : { color: patch.color }),
              ...(patch.cover_artwork_id === undefined ? {} : { cover_artwork_id: patch.cover_artwork_id }),
            }
          : candidate,
      );
      return Promise.resolve(
        json(
          200,
          countedTags(server).find((candidate) => candidate.id === oneTag[1]),
        ),
      );
    }
    if (oneTag && method === "DELETE") {
      server.tags = (server.tags ?? []).filter((candidate) => candidate.id !== oneTag[1]);
      server.works = server.works.map((candidate) => ({ ...candidate, tag_ids: candidate.tag_ids.filter((id) => id !== oneTag[1]) }));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.pathname === "/api/profiles" && method === "GET") return Promise.resolve(json(200, server.profiles));
    if (url.pathname === "/api/profiles" && method === "POST") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { display_name: string; kind: Profile["kind"] };
      const created: Profile = { ...artist, id: `profile-${server.profiles.length + 1}`, display_name: body.display_name, kind: body.kind };
      server.profiles = [...server.profiles, created];
      return Promise.resolve(json(201, created));
    }
    if (url.pathname === "/api/artworks" && method === "GET") {
      const list: ArtworkList = { items: listedWorks(server, url.searchParams), next_cursor: null };
      return Promise.resolve(json(200, list));
    }
    const restored = /^\/api\/artworks\/([^/]+)\/restore$/.exec(url.pathname);
    if (restored && method === "POST") {
      const found = (server.trash ?? []).find((candidate) => candidate.id === restored[1]);
      if (!found) return Promise.resolve(json(404, { code: "not_found" }));
      server.trash = (server.trash ?? []).filter((candidate) => candidate !== found);
      server.works = [...server.works, found];
      return Promise.resolve(json(200, detailOf(found)));
    }
    const match = /^\/api\/artworks\/(.+)$/.exec(url.pathname);
    if (match && method === "DELETE") {
      const found = server.works.find((candidate) => candidate.id === match[1]);
      if (!found) return Promise.resolve(json(404, { code: "not_found" }));
      server.works = server.works.filter((candidate) => candidate !== found);
      server.trash = [...(server.trash ?? []), found];
      return Promise.resolve(json(200, { ...detailOf(found), trashed_at: "2026-03-01T10:00:00Z" }));
    }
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

/**
 * Renders the whole app at `route` with a fresh query cache. The outbox is `outbox`, or a fresh
 * store that behaves as a kept one (happy-dom has no IndexedDB).
 */
export function renderApp(route = "/", outbox: OutboxStore = new MemoryOutboxStore(true)): RenderResult {
  setOutboxOpener(() => Promise.resolve(outbox));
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

export interface SentUpload {
  url: string;
  /** The text fields of the form, by name. */
  fields: Record<string, string>;
  file: File | null;
  headers: Record<string, string>;
  /** Answers with this status and JSON body. */
  respond: (status: number, body: unknown) => void;
  /** No answer at all: the network failed. */
  fail: () => void;
}

/** Replaces `XMLHttpRequest`, which uploads go out through. Each request waits until the test answers it. */
export function stubUploads(): SentUpload[] {
  const sent: SentUpload[] = [];
  class FakeXhr {
    status = 0;
    responseText = "";
    responseType = "";
    readonly #listeners = new Map<string, (() => void)[]>();
    readonly #headers: Record<string, string> = {};
    #url = "";
    upload = { addEventListener: () => {} };
    open = (_method: string, url: string) => {
      this.#url = url;
    };
    setRequestHeader = (name: string, value: string) => {
      this.#headers[name] = value;
    };
    addEventListener = (type: string, listener: () => void) => {
      this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
    };
    #fire(type: string) {
      for (const listener of this.#listeners.get(type) ?? []) listener();
    }
    abort = () => this.#fire("abort");
    send = (form: FormData) => {
      const fields: Record<string, string> = {};
      let file: File | null = null;
      for (const [name, value] of form.entries()) {
        if (typeof value === "string") fields[name] = value;
        else file = value;
      }
      sent.push({
        url: this.#url,
        fields,
        file,
        headers: this.#headers,
        respond: (status, body) => {
          this.status = status;
          this.responseText = JSON.stringify(body);
          this.#fire("load");
        },
        fail: () => this.#fire("error"),
      });
    };
  }
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
  return sent;
}
