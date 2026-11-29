import { NO_ANSWER, reportStatus } from "../pwa/reachability";
import { apiHeaders } from "./client";
import { ApiError, CANCELLED, NETWORK_ERROR, errorFromBody } from "./errors";
import type { ArtworkDetail, Asset, AttachmentRole } from "./types";

export type ProgressFn = (fraction: number) => void;

/**
 * Sends a multipart form and resolves with the JSON answer.
 *
 * Uses `XMLHttpRequest` because `fetch` cannot report upload progress. Rejects with an
 * `ApiError` carrying the server's code, `network` or `cancelled`.
 */
function uploadForm<T>(url: string, form: FormData, onProgress?: ProgressFn, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    for (const [name, value] of Object.entries(apiHeaders())) xhr.setRequestHeader(name, value);
    xhr.responseType = "text";

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    });
    xhr.addEventListener("load", () => {
      reportStatus(xhr.status);
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON; handled below by status.
      }
      if (xhr.status >= 200 && xhr.status < 300 && body !== null) {
        resolve(body as T);
      } else {
        reject(errorFromBody(xhr.status, body));
      }
    });
    xhr.addEventListener("error", () => {
      reportStatus(NO_ANSWER);
      reject(new ApiError(0, NETWORK_ERROR));
    });
    xhr.addEventListener("abort", () => reject(new ApiError(0, CANCELLED)));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });

    xhr.send(form);
  });
}

/** Uploads one file as a new one-page work (`POST /api/artworks`). */
export function uploadArtwork(file: File, artistId: string, onProgress?: ProgressFn, signal?: AbortSignal): Promise<ArtworkDetail> {
  const form = new FormData();
  // Text fields go first: the server reads the form as a stream.
  form.append("artist_id", artistId);
  form.append("file", file, file.name);
  return uploadForm<ArtworkDetail>("/api/artworks", form, onProgress, signal);
}

/** Adds a page at the end of a work. Resolves with the whole work. */
export function uploadPage(artworkId: string, file: File, onProgress?: ProgressFn, signal?: AbortSignal): Promise<ArtworkDetail> {
  const form = new FormData();
  form.append("file", file, file.name);
  return uploadForm<ArtworkDetail>(`/api/artworks/${encodeURIComponent(artworkId)}/pages`, form, onProgress, signal);
}

/** Attaches a project file, a time-lapse or a recording to a work. Resolves with the new asset. */
export function uploadAttachment(
  artworkId: string,
  role: AttachmentRole,
  file: File,
  onProgress?: ProgressFn,
  signal?: AbortSignal,
): Promise<Asset> {
  const form = new FormData();
  form.append("role", role);
  form.append("file", file, file.name);
  return uploadForm<Asset>(`/api/artworks/${encodeURIComponent(artworkId)}/assets`, form, onProgress, signal);
}
