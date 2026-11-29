import type { TagColor } from "../api/types";
import { cn } from "../lib/cn";

/** The fill for each palette key. Written out, so the stylesheet contains every one of them. */
export const TAG_FILL: Record<TagColor, string> = {
  red: "bg-tag-red",
  orange: "bg-tag-orange",
  yellow: "bg-tag-yellow",
  green: "bg-tag-green",
  teal: "bg-tag-teal",
  blue: "bg-tag-blue",
  violet: "bg-tag-violet",
  pink: "bg-tag-pink",
};

export interface TagDotProps {
  color: TagColor | null | undefined;
  className?: string;
}

/** A tag's colour as a small mark beside its label: filled, or an empty ring for a tag without one. Decorative. */
export function TagDot({ color, className }: TagDotProps) {
  return (
    <span
      aria-hidden="true"
      data-tag-color={color ?? "none"}
      className={cn("inline-block size-2.5 shrink-0 rounded-pill", color ? TAG_FILL[color] : "border-2 border-ink-muted/60", className)}
    />
  );
}
