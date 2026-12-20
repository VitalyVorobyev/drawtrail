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
/** Distance before a drag locks onto the horizontal or vertical axis. */
export const SWIPE_LOCK_SLOP = 10;
/** Minimum flick velocity (CSS px / ms) for a shorter quick swipe to commit. */
export const SWIPE_VELOCITY = 0.35;
/** Minimum vertical travel to open/close the info panel. */
export const VERTICAL_SWIPE_DISTANCE = 48;
/** Minimum travel for a fast flick to commit. */
export const FLICK_MIN_DISTANCE = 28;
/** Damping factor and max visual travel at wall boundaries. */
export const EDGE_RESISTANCE = 0.28;
export const EDGE_MAX_OFFSET = 72;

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

/** Locks a touch drag onto either `"x"` or `"y"` once movement passes `SWIPE_LOCK_SLOP`. */
export function lockAxis(dx: number, dy: number): "x" | "y" | null {
  if (Math.hypot(dx, dy) < SWIPE_LOCK_SLOP) return null;
  if (Math.abs(dx) >= 1.2 * Math.abs(dy)) return "x";
  if (Math.abs(dy) >= 1.2 * Math.abs(dx)) return "y";
  return null;
}

/** Follows the finger 1:1 when a target exists, or applies damped resistance at a boundary. */
export function rubberBand(delta: number, hasTarget: boolean): number {
  if (hasTarget) return delta;
  return Math.max(-EDGE_MAX_OFFSET, Math.min(EDGE_MAX_OFFSET, delta * EDGE_RESISTANCE));
}

/**
 * Decides whether a horizontal drag should commit to the next (`1`) or previous (`-1`) work.
 * Returns `0` when there is no neighbour in that direction or the gesture was too short/slow.
 */
export function shouldCommitHorizontalSwipe(dx: number, elapsedMs: number, hasNeighbor: boolean): -1 | 0 | 1 {
  if (!hasNeighbor || elapsedMs > SWIPE_MS) return 0;
  const abs = Math.abs(dx);
  const velocity = elapsedMs > 0 ? abs / elapsedMs : 0;
  if (abs >= SWIPE_DISTANCE || (abs >= FLICK_MIN_DISTANCE && velocity >= SWIPE_VELOCITY)) {
    return dx < 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Decides whether a vertical drag should commit: `-1` for upward swipe (open/expand details),
 * `1` for downward swipe (collapse/close details), `0` otherwise.
 */
export function shouldCommitVerticalSwipe(dy: number, elapsedMs: number): -1 | 0 | 1 {
  if (elapsedMs > SWIPE_MS) return 0;
  const abs = Math.abs(dy);
  const velocity = elapsedMs > 0 ? abs / elapsedMs : 0;
  if (abs >= VERTICAL_SWIPE_DISTANCE || (abs >= FLICK_MIN_DISTANCE && velocity >= SWIPE_VELOCITY)) {
    return dy < 0 ? -1 : 1;
  }
  return 0;
}
