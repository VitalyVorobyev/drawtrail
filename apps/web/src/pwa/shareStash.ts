/**
 * Pictures shared to the installed app from another one (Android: Share → DrawTrail).
 *
 * The share arrives as a form POST to `SHARE_TARGET_PATH`, which the service worker answers: it
 * writes the files into the outbox (outbox/outboxStore.ts), the same store the app's own uploads
 * wait in, and sends the browser on to the app. The app sends them like any other picture, as
 * new works by this device's artist. Nobody chosen yet on this device: they wait in the outbox
 * until someone is. Nothing here talks to the server.
 *
 * Shared by the service worker and the page; uses only what both have.
 */
import { announceOutboxChange, newRecordId } from "../outbox/outboxStore";
import type { OutboxRecord, OutboxStore } from "../outbox/outboxStore";

/** Where the manifest's `share_target` posts. Must match `public/manifest.webmanifest`. */
export const SHARE_TARGET_PATH = "/share-target";
/** The form field the files come in. Must match the manifest too. */
export const SHARE_FIELD = "drawings";
/** The address parameter the app is opened with after a share: how many files, or `failed`. */
export const SHARED_PARAM = "shared";
export const SHARED_FAILED = "failed";

/** The files of a share form: whatever came in the files field and is not empty. */
export function filesOfShare(form: FormData): File[] {
  return form.getAll(SHARE_FIELD).filter((value): value is File => typeof value !== "string" && value.size > 0);
}

/** Outbox records for shared files, in the order shared. The artist is left open: the app gives them this device's. */
export function shareRecords(files: readonly File[], now = Date.now()): OutboxRecord[] {
  return files.map((file, index) => ({
    id: newRecordId(),
    blob: file,
    name: file.name,
    type: file.type,
    lastModified: file.lastModified,
    target: { kind: "work", artistId: null, title: "" },
    source: "share",
    actingId: null,
    createdAt: now + index,
    attempts: 0,
    lastError: null,
    failed: false,
    createdId: null,
    key: null,
  }));
}

/**
 * Answers a share: writes the form's files into the outbox and says where to send the browser
 * next. Never throws: a share that cannot be read or kept still opens the app, which then says
 * so (the pictures are still in the gallery they came from).
 */
export async function receiveShare(request: Request, openStore: () => Promise<OutboxStore>, now = Date.now()): Promise<string> {
  try {
    const files = filesOfShare(await request.formData());
    if (files.length === 0) return `/?${SHARED_PARAM}=${SHARED_FAILED}`;
    const store = await openStore();
    // A worker's memory is gone as soon as it stops: only a store that keeps them will do.
    if (!store.durable) return `/?${SHARED_PARAM}=${SHARED_FAILED}`;
    for (const record of shareRecords(files, now)) await store.put(record);
    announceOutboxChange();
    return `/?${SHARED_PARAM}=${files.length}`;
  } catch {
    return `/?${SHARED_PARAM}=${SHARED_FAILED}`;
  }
}

/** What the `shared` address parameter says: nothing, a failed share, or files waiting. */
export function sharedOutcome(search: string): "none" | "failed" | "waiting" {
  const value = new URLSearchParams(search).get(SHARED_PARAM);
  if (value === null) return "none";
  return value === SHARED_FAILED ? "failed" : "waiting";
}

/**
 * Before the outbox, shares waited in Cache Storage under this name. The app moves whatever an
 * older version left there into the outbox, once (`sharedFiles.ts`).
 */
export const LEGACY_SHARE_CACHE = "drawtrail-shared-v1";
const LEGACY_KEY_PREFIX = "/__shared__/";
const LEGACY_NAME_HEADER = "X-Drawtrail-Name";
const LEGACY_MODIFIED_HEADER = "X-Drawtrail-Modified";

/** The part of the Cache interface the legacy stash needs, so tests can stand in for it. */
export interface StashCache {
  put: (request: string, response: Response) => Promise<void>;
  keys: () => Promise<readonly Request[]>;
  match: (request: Request) => Promise<Response | undefined>;
  delete: (request: Request) => Promise<boolean>;
}

/** For tests: puts files where an older version left a share. */
export async function stashFilesLegacy(cache: StashCache, files: readonly File[], batch: string): Promise<void> {
  let index = 0;
  for (const file of files) {
    await cache.put(
      `${LEGACY_KEY_PREFIX}${batch}/${String(index).padStart(4, "0")}`,
      new Response(file, {
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          [LEGACY_NAME_HEADER]: encodeURIComponent(file.name),
          [LEGACY_MODIFIED_HEADER]: String(file.lastModified),
        },
      }),
    );
    index += 1;
  }
}

function decodeName(value: string | null): string {
  if (!value) return "shared";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Takes out everything an older version put aside, oldest share first, and empties that stash.
 * The files are read into memory before anything is deleted, so a failure half-way leaves the
 * stash as it was.
 */
export async function takeStashedFiles(cache: StashCache): Promise<File[]> {
  const keys = (await cache.keys())
    .filter((request) => new URL(request.url).pathname.startsWith(LEGACY_KEY_PREFIX))
    .sort((a, b) => a.url.localeCompare(b.url));
  const files: File[] = [];
  for (const key of keys) {
    const response = await cache.match(key);
    if (!response) continue;
    const modified = Number(response.headers.get(LEGACY_MODIFIED_HEADER));
    files.push(
      new File([await response.blob()], decodeName(response.headers.get(LEGACY_NAME_HEADER)), {
        type: response.headers.get("Content-Type") ?? "",
        ...(Number.isFinite(modified) && modified > 0 ? { lastModified: modified } : {}),
      }),
    );
  }
  for (const key of keys) await cache.delete(key);
  return files;
}
