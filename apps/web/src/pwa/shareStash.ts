/**
 * Pictures shared to the installed app from another one (Android: Share → DrawTrail).
 *
 * The share arrives as a form POST to `SHARE_TARGET_PATH`, which the service worker answers: it
 * puts the files aside on the device and sends the browser on to the app. The app then takes them
 * out and hands them to the ordinary import queue. Kept on the device in between, the files wait
 * for as long as it takes to say who is here, and they are sent with that profile like any other
 * import. Nothing here talks to the server.
 *
 * Shared by the service worker and the page; uses only what both have (Cache, Response, File).
 */

/** Where the manifest's `share_target` posts. Must match `public/manifest.webmanifest`. */
export const SHARE_TARGET_PATH = "/share-target";
/** The form field the files come in. Must match the manifest too. */
export const SHARE_FIELD = "drawings";
/** The cache that holds shared files until the app takes them. Not part of the app shell's cache. */
export const SHARE_CACHE = "drawtrail-shared-v1";
/** The address parameter the app is opened with after a share: how many files, or `failed`. */
export const SHARED_PARAM = "shared";
export const SHARED_FAILED = "failed";

const KEY_PREFIX = "/__shared__/";
const NAME_HEADER = "X-Drawtrail-Name";
const MODIFIED_HEADER = "X-Drawtrail-Modified";

/** The part of the Cache interface the stash needs, so tests can stand in for it. */
export interface StashCache {
  put: (request: string, response: Response) => Promise<void>;
  keys: () => Promise<readonly Request[]>;
  match: (request: Request) => Promise<Response | undefined>;
  delete: (request: Request) => Promise<boolean>;
}

/** The files of a share form: whatever came in the files field and is not empty. */
export function filesOfShare(form: FormData): File[] {
  return form.getAll(SHARE_FIELD).filter((value): value is File => typeof value !== "string" && value.size > 0);
}

/**
 * Puts files aside, in order. `batch` keeps one share apart from the next and sorts them by
 * arrival. Returns how many were stored.
 */
export async function stashFiles(cache: StashCache, files: readonly File[], batch: string): Promise<number> {
  let index = 0;
  for (const file of files) {
    const key = `${KEY_PREFIX}${batch}/${String(index).padStart(4, "0")}`;
    await cache.put(
      key,
      new Response(file, {
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          // A header cannot carry every character a file name can.
          [NAME_HEADER]: encodeURIComponent(file.name),
          [MODIFIED_HEADER]: String(file.lastModified),
        },
      }),
    );
    index += 1;
  }
  return index;
}

/** A batch name that sorts by time and does not collide with another share in the same instant. */
export function newBatch(now = Date.now(), random = Math.random()): string {
  return `${String(now).padStart(15, "0")}-${Math.floor(random * 1e6)}`;
}

/**
 * Answers a share: stores the form's files and says where to send the browser next. Never
 * throws: a share that cannot be read still opens the app, which then says so.
 */
export async function receiveShare(request: Request, openCache: () => Promise<StashCache>, batch = newBatch()): Promise<string> {
  try {
    const files = filesOfShare(await request.formData());
    if (files.length === 0) return `/?${SHARED_PARAM}=${SHARED_FAILED}`;
    const stored = await stashFiles(await openCache(), files, batch);
    return `/?${SHARED_PARAM}=${stored}`;
  } catch {
    return `/?${SHARED_PARAM}=${SHARED_FAILED}`;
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
 * Takes out everything put aside, oldest share first, and empties the stash. The files are read
 * into memory before anything is deleted, so a failure half-way leaves the stash as it was.
 */
export async function takeStashedFiles(cache: StashCache): Promise<File[]> {
  const keys = (await cache.keys())
    .filter((request) => new URL(request.url).pathname.startsWith(KEY_PREFIX))
    .sort((a, b) => a.url.localeCompare(b.url));
  const files: File[] = [];
  for (const key of keys) {
    const response = await cache.match(key);
    if (!response) continue;
    const modified = Number(response.headers.get(MODIFIED_HEADER));
    files.push(
      new File([await response.blob()], decodeName(response.headers.get(NAME_HEADER)), {
        type: response.headers.get("Content-Type") ?? "",
        ...(Number.isFinite(modified) && modified > 0 ? { lastModified: modified } : {}),
      }),
    );
  }
  for (const key of keys) await cache.delete(key);
  return files;
}

/** What the `shared` address parameter says: nothing, a failed share, or files waiting. */
export function sharedOutcome(search: string): "none" | "failed" | "waiting" {
  const value = new URLSearchParams(search).get(SHARED_PARAM);
  if (value === null) return "none";
  return value === SHARED_FAILED ? "failed" : "waiting";
}
