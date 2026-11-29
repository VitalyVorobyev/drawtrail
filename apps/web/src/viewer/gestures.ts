/** Tap and swipe recognition for the viewer. Pure: positions in CSS pixels, times in milliseconds. */

export interface Press {
  x: number;
  y: number;
  at: number;
}

/** A press that travelled less than this is a tap. */
export const TAP_SLOP = 12;
/** A tap lasts at most this long. */
export const TAP_MS = 350;
/** Two taps this close in time and space are a double-tap. */
export const DOUBLE_TAP_MS = 350;
export const DOUBLE_TAP_SLOP = 40;
/** A swipe covers at least this distance, mostly sideways, quickly. */
export const SWIPE_DISTANCE = 56;
export const SWIPE_MS = 700;

function distance(a: Press, b: Press): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Whether the press from `start` to `end` stayed put and was short. */
export function isTap(start: Press, end: Press): boolean {
  return distance(start, end) <= TAP_SLOP && end.at - start.at <= TAP_MS;
}

/**
 * Whether the press from `start` to `end` is a tap that completes a double-tap begun by
 * `previous` (the end of the tap before it).
 */
export function detectDoubleTap(previous: Press | null, start: Press, end: Press): boolean {
  if (!previous) return false;
  return isTap(start, end) && end.at - previous.at <= DOUBLE_TAP_MS && distance(previous, end) <= DOUBLE_TAP_SLOP;
}

/**
 * The direction of a sideways flick: `1` when the finger moved left (go to the next work),
 * `-1` when it moved right (the previous one), `0` when it was not a swipe.
 */
export function detectSwipe(start: Press, end: Press): -1 | 0 | 1 {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (end.at - start.at > SWIPE_MS || Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) < 1.5 * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}
