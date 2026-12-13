import type { ArtworkDetail } from "../api/types";
import { t } from "../messages";

/**
 * Short words saying which of the folded-away sections have something in them: "Story",
 * "Comments: 2". Counts of what is there, nothing more.
 */
export function moreHints(detail: Pick<ArtworkDetail, "story" | "comments" | "pages" | "assets">): string[] {
  const hints: string[] = [];
  if (detail.story !== null) hints.push(t("details.more.story"));
  if (detail.comments.length > 0) hints.push(t("details.more.comments", { count: detail.comments.length }));
  if (detail.pages.length > 1) hints.push(t("details.more.pages", { count: detail.pages.length }));
  const files = detail.assets.filter((asset) => asset.role === "native_source" || asset.role === "timelapse").length;
  if (files > 0) hints.push(t("details.more.files", { count: files }));
  return hints;
}
