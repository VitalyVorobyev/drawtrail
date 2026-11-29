import { useCallback, useSyncExternalStore } from "react";
import type { RefObject } from "react";

/** The visible window moves in steps of this many pixels, so scrolling re-renders the wall a few times a second, not every frame. */
const STEP = 200;

export interface WallViewport {
  /** Content width of the wall element; 0 until it is mounted. */
  width: number;
  /** The part of the wall to render, in the wall's own vertical coordinates, including overscan. */
  top: number;
  bottom: number;
}

function subscribeWidth(element: HTMLElement | null, notify: () => void): () => void {
  if (!element || typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(notify);
  observer.observe(element);
  return () => observer.disconnect();
}

function subscribeScroll(notify: () => void): () => void {
  window.addEventListener("scroll", notify, { passive: true });
  window.addEventListener("resize", notify, { passive: true });
  return () => {
    window.removeEventListener("scroll", notify);
    window.removeEventListener("resize", notify);
  };
}

/**
 * Tracks the wall's width and which vertical slice of it is near the screen, for a wall that
 * scrolls with the page. Both are external state read with `useSyncExternalStore`, so the
 * first measurement happens right after mount without an effect that sets state.
 */
export function useWallViewport(ref: RefObject<HTMLElement | null>): WallViewport {
  const width = useSyncExternalStore(
    useCallback((notify: () => void) => subscribeWidth(ref.current, notify), [ref]),
    () => ref.current?.clientWidth ?? 0,
    () => 0,
  );

  // Encoded as a string so the snapshot is stable between changes.
  const slice = useSyncExternalStore(
    subscribeScroll,
    () => {
      const element = ref.current;
      const screen = window.innerHeight;
      if (!element) return `0:${screen}`;
      // One screen of overscan each way keeps fast flicks from showing blank rows.
      const scrolled = -element.getBoundingClientRect().top;
      const top = Math.floor((scrolled - screen) / STEP) * STEP;
      const bottom = Math.ceil((scrolled + 2 * screen) / STEP) * STEP;
      return `${top}:${bottom}`;
    },
    () => "0:0",
  );

  const [top = 0, bottom = 0] = slice.split(":").map(Number);
  return { width, top, bottom };
}
