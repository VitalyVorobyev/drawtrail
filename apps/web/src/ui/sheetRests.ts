/** The two heights a bottom sheet rests at, and where a drag lets go. Pure, so it can be tested. */

export type Rest = "peek" | "expanded";

export interface SheetHeights {
  peek: number;
  expanded: number;
}

/** A drag shorter than this is a tap. */
export const TAP_SLOP = 6;
/** How far a drag has to go to move the sheet to the other rest. */
export const SETTLE_DISTANCE = 48;

/**
 * Heights in pixels for a window of this height. The peek holds a title, a date line and the
 * tags (about a third of the screen, never more than half of it); expanded leaves the drawing a
 * strip above it.
 */
export function sheetHeights(viewport: number): SheetHeights {
  const peek = Math.min(Math.max(viewport * 0.34, 240), 300, viewport * 0.5);
  return { peek: Math.round(peek), expanded: Math.round(Math.max(viewport * 0.62, peek)) };
}

/**
 * Where the sheet comes to rest after a drag of `dy` pixels (positive is downwards) that began
 * at `from`: another rest once it has moved far enough; dragged down from the peek, it closes.
 */
export function settle(from: Rest, dy: number): Rest | "closed" {
  if (from === "peek") {
    if (dy <= -SETTLE_DISTANCE) return "expanded";
    if (dy >= SETTLE_DISTANCE) return "closed";
    return "peek";
  }
  return dy >= SETTLE_DISTANCE ? "peek" : "expanded";
}

/** The height the sheet shows while it is being dragged: it follows the finger between the closed edge and the top rest. */
export function dragHeight(start: number, dy: number, heights: SheetHeights): number {
  return Math.min(heights.expanded, Math.max(0, start - dy));
}
