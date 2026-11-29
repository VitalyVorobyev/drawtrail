import { apiHeaders } from "./client";
import { ApiError, CANCELLED, NETWORK_ERROR, errorFromBody } from "./errors";
import type { ArtworkDetail } from "./types";

/**
 * Uploads one file as a new one-page work (`POST /api/artworks`).
 *
 * Uses `XMLHttpRequest` because `fetch` cannot report upload progress. Rejects with an
 * `ApiError` carrying the server's code, `network` or `cancelled`.
 */
export function uploadArtwork(
  file: File,
  artistId: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<ArtworkDetail> {
  return new Promise<ArtworkDetail>((resolve, reject) => {
    const form = new FormData();
    // `artist_id` goes first: the server reads the form as a stream.
    form.append("artist_id", artistId);
    form.append("file", file, file.name);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/artworks");
    for (const [name, value] of Object.entries(apiHeaders())) xhr.setRequestHeader(name, value);
    xhr.responseType = "text";

    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    });
    xhr.addEventListener("load", () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON; handled below by status.
      }
      if (xhr.status >= 200 && xhr.status < 300 && body !== null) {
        resolve(body as ArtworkDetail);
      } else {
        reject(errorFromBody(xhr.status, body));
      }
    });
    xhr.addEventListener("error", () => reject(new ApiError(0, NETWORK_ERROR)));
    xhr.addEventListener("abort", () => reject(new ApiError(0, CANCELLED)));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });

    xhr.send(form);
  });
}
