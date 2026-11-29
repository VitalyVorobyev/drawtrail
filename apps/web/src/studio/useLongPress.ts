import { useRef } from "react";
import type { MouseEvent, PointerEvent } from "react";

/** How long a finger rests before it counts as a long press. */
export const LONG_PRESS_MS = 450;
/** A finger that travels further than this is scrolling, not pressing. */
const SLOP = 10;

export interface LongPressHandlers {
  onPointerDown: (event: PointerEvent) => void;
  onPointerMove: (event: PointerEvent) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onPointerLeave: () => void;
  onClickCapture: (event: MouseEvent) => void;
  onContextMenu: (event: MouseEvent) => void;
}

/**
 * Long press with a finger or a pen: `onLongPress` runs once the press has lasted, and the tap
 * that the browser reports when the finger lifts is swallowed, as is the context menu a long
 * press would open. A mouse is left alone: it has a button for this.
 */
export function useLongPress(onLongPress: (() => void) | undefined): LongPressHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const touching = useRef(false);

  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };

  return {
    onPointerDown: (event) => {
      fired.current = false;
      touching.current = event.pointerType !== "mouse";
      if (!onLongPress || !touching.current || !event.isPrimary) return;
      cancel();
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = setTimeout(() => {
        timer.current = null;
        fired.current = true;
        onLongPress();
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event) => {
      const from = start.current;
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLOP) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture: (event) => {
      if (!fired.current) return;
      fired.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu: (event) => {
      // The long press is ours: no link menu, no image preview.
      if (onLongPress && touching.current) event.preventDefault();
    },
  };
}
