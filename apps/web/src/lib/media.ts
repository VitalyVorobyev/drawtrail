import { useSyncExternalStore } from "react";

/**
 * The layout where the details sit beside the drawing: a wide screen, or a phone held sideways
 * (too short to stack). The same query is the `wide` variant in `styles/app.css`.
 */
export const WIDE = "(min-width: 64rem), (orientation: landscape) and (max-height: 32rem)";

export function matches(query: string): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

function subscribe(query: string, onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(query);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

/** Whether a media query matches, kept up to date as the window turns or resizes. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => subscribe(query, onChange),
    () => matches(query),
    () => false,
  );
}
