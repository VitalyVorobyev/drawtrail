import type { SendFn } from "../outbox/uploadQueue";
import { NO_ANSWER, reportStatus } from "../pwa/reachability";
import { PROFILE_HEADER, apiHeaders } from "./client";
import { ApiError, BAD_ANSWER, CANCELLED, NETWORK_ERROR, TIMEOUT, errorFromBody } from "./errors";
import type { ArtworkDetail, Asset, AttachmentRole } from "./types";

export type ProgressFn = (fraction: number) => void;

/** Given up on when no byte has gone out for this long. Long enough for a slow Wi-Fi, short enough not to hang on a studio gone to sleep. */
export const STALL_MS = 45_000;
/** Given up on when the server has not answered this long after the last byte (it makes the previews before it answers). */
export const ANSWER_MS = 180_000;

export interface UploadOptions {
  onProgress?: ProgressFn | undefined;
  signal?: AbortSignal | undefined;
  /** Acting profile for this request, instead of whoever is acting now. */
  actingId?: string | null | undefined;
}

/**
 * Sends a multipart form and resolves with the status and the JSON answer.
 *
 * Uses `XMLHttpRequest` because `fetch` cannot report upload progress. Gives up when nothing
 * moves: no byte sent for `STALL_MS`, or no answer `ANSWER_MS` after the last byte, so a big file
 * on a slow line keeps going while a dead connection does not hang. Rejects with an `ApiError`
 * carrying the server's code, `network`, `timeout` or `cancelled`; a 2xx whose answer is not JSON
 * rejects with `bad_answer` (a proxy's page, a cut-off body): what happened is not known.
 */
function uploadForm<T>(url: string, form: FormData, options: UploadOptions = {}): Promise<{ status: number; body: T }> {
  const { onProgress, signal, actingId } = options;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    const headers = { ...apiHeaders(), ...(actingId ? { [PROFILE_HEADER]: actingId } : {}) };
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.responseType = "text";

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const watch = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        xhr.abort();
      }, ms);
    };
    const settle = () => clearTimeout(timer);

    xhr.upload.addEventListener("progress", (event) => {
      watch(STALL_MS);
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    });
    // Every byte is out: now it is the server's turn.
    xhr.upload.addEventListener("load", () => watch(ANSWER_MS));
    xhr.addEventListener("load", () => {
      settle();
      reportStatus(xhr.status);
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON; handled below by status.
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (typeof body === "object" && body !== null) resolve({ status: xhr.status, body: body as T });
        else reject(new ApiError(xhr.status, BAD_ANSWER));
      } else {
        reject(errorFromBody(xhr.status, body));
      }
    });
    xhr.addEventListener("error", () => {
      settle();
      reportStatus(NO_ANSWER);
      reject(new ApiError(0, NETWORK_ERROR));
    });
    xhr.addEventListener("abort", () => {
      settle();
      reject(new ApiError(0, timedOut ? TIMEOUT : CANCELLED));
    });
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });

    watch(STALL_MS);
    xhr.send(form);
  });
}

/**
 * Uploads one file as a new one-page work (`POST /api/artworks`). With `skipDuplicate` the server
 * answers `200` with the work it already has when these exact bytes are an original of a work by
 * the same artist, and makes nothing; an older server ignores the field and answers `201`.
 */
export function uploadArtwork(
  file: File,
  artistId: string,
  options: UploadOptions & { skipDuplicate?: boolean } = {},
): Promise<{ status: number; body: ArtworkDetail }> {
  const form = new FormData();
  // Text fields go first: the server reads the form as a stream.
  form.append("artist_id", artistId);
  if (options.skipDuplicate) form.append("on_duplicate", "skip");
  form.append("file", file, file.name);
  return uploadForm<ArtworkDetail>("/api/artworks", form, options);
}

/**
 * Adds a page at the end of a work. Resolves with the whole work. With `skipDuplicate` the server
 * answers `200` and adds nothing when a page of that work already has these exact bytes.
 */
export function uploadPage(
  artworkId: string,
  file: File,
  label: string | null,
  options: UploadOptions & { skipDuplicate?: boolean } = {},
): Promise<{ status: number; body: ArtworkDetail }> {
  const form = new FormData();
  if (label) form.append("label", label);
  if (options.skipDuplicate) form.append("on_duplicate", "skip");
  form.append("file", file, file.name);
  return uploadForm<ArtworkDetail>(`/api/artworks/${encodeURIComponent(artworkId)}/pages`, form, options);
}

/**
 * How the outbox sends: safe to send again. A new work never becomes a second copy of the same
 * picture by the same artist, and a page is never added twice to the same work.
 */
export const sendUpload: SendFn = async ({ file, target, actingId, signal, onProgress }) => {
  const options = { actingId, signal, onProgress, skipDuplicate: true };
  const { status, body } =
    target.kind === "work"
      ? await uploadArtwork(file, target.artistId, options)
      : await uploadPage(target.artworkId, file, target.label, options);
  // Anything but a work (an error page from something in between) is not an answer to rely on.
  if (typeof body.id !== "string") throw new ApiError(status, BAD_ANSWER);
  return { status, detail: body };
};

/** Attaches a project file, a time-lapse or a recording to a work. Resolves with the new asset. */
export async function uploadAttachment(
  artworkId: string,
  role: AttachmentRole,
  file: File,
  onProgress?: ProgressFn,
  signal?: AbortSignal,
): Promise<Asset> {
  const form = new FormData();
  form.append("role", role);
  form.append("file", file, file.name);
  const { body } = await uploadForm<Asset>(`/api/artworks/${encodeURIComponent(artworkId)}/assets`, form, { onProgress, signal });
  return body;
}
