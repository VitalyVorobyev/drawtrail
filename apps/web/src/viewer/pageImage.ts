import type { ArtworkSummary, Page } from "../api/types";
import type { ViewerImage } from "./ViewerStage";

/** Types a browser can draw from the imported bytes; anything else (HEIC, TIFF) stays on the server's preview. */
const DRAWABLE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

/**
 * What the stage shows for a page. Its size and preview are of the page as shown (corrected when
 * it has a recipe). The imported bytes are offered for deep zoom only when they are the same
 * picture: a corrected page stays on its 2000 px preview, because the original is the photo
 * before straightening and the server makes no larger corrected rendition.
 */
export function pageImage(page: Page, { allowOriginal = true }: { allowOriginal?: boolean } = {}): ViewerImage | null {
  if (!page.width || !page.height || !page.preview_url) return null;
  const file = page.assets.find((candidate) => candidate.role === "original" || candidate.role === "render");
  const sameAsOriginal = allowOriginal && page.correction === null && file !== undefined && DRAWABLE.has(file.mime_type);
  return { width: page.width, height: page.height, previewUrl: page.preview_url, originalUrl: sameAsOriginal ? file.original_url : null };
}

/** The same from the wall's summary, until the full record arrives. */
export function coverImage(work: ArtworkSummary): ViewerImage | null {
  const cover = work.cover;
  if (!cover?.width || !cover.height) return null;
  return { width: cover.width, height: cover.height, previewUrl: cover.preview_url, originalUrl: null };
}
