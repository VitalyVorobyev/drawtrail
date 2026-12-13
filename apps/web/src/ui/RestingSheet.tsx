import { X } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { IconButton } from "./Button";
import { TAP_SLOP, dragHeight, settle, sheetHeights } from "./sheetRests";
import type { Rest } from "./sheetRests";

function subscribeResize(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export interface RestingSheetProps {
  /** The name of the region, for assistive technology. */
  label: string;
  rest: Rest;
  /** Where the sheet goes when tapped, dragged or closed. */
  onRest: (rest: Rest | "closed") => void;
  children: ReactNode;
  className?: string;
}

/**
 * A bottom sheet with two resting heights, a peek and expanded, under the content it belongs to
 * (the content above shrinks to make room, so the drawing is never covered). The grip is a real
 * button: a tap or Enter switches the rest, Arrow Up and Down move between them, and it can be
 * dragged. Not a dialog at either height: nothing around it is dimmed or locked, and focus
 * moves through it like any part of the page.
 */
export function RestingSheet({ label, rest, onRest, children, className }: RestingSheetProps) {
  const viewport = useSyncExternalStore(
    subscribeResize,
    () => window.innerHeight,
    () => 800,
  );
  const heights = sheetHeights(viewport);
  const [drag, setDrag] = useState<{ startY: number; height: number; moved: boolean } | null>(null);
  // Set when a drag ends, so the click that follows it is not taken for a tap.
  const dragged = useRef(false);
  const expanded = rest === "expanded";

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ startY: event.clientY, height: heights[rest], moved: false });
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const dy = event.clientY - drag.startY;
    const moved = drag.moved || Math.abs(dy) > TAP_SLOP;
    if (moved) setDrag({ ...drag, moved, height: dragHeight(heights[rest], dy, heights) });
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const dy = event.clientY - drag.startY;
    setDrag(null);
    dragged.current = drag.moved;
    if (drag.moved) onRest(settle(rest, dy));
    // Not moved: the click that follows is the tap.
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowUp" && !expanded) onRest("expanded");
    else if (event.key === "ArrowDown" && expanded) onRest("peek");
    else return;
    event.preventDefault();
  };

  return (
    <aside
      aria-label={label}
      style={{ height: drag?.moved ? drag.height : heights[rest] }}
      className={cn(
        "animate-sheet-up z-20 flex shrink-0 flex-col rounded-t-panel bg-paper-raised text-ink",
        // Follows the finger while dragging; eases between rests otherwise.
        !drag && "transition-[height] duration-200 ease-out",
        className,
      )}
    >
      <div className="flex items-center pr-2 pl-14">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? t("viewer.sheet.collapse") : t("viewer.sheet.expand")}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => setDrag(null)}
          onClick={() => {
            if (!dragged.current) onRest(expanded ? "peek" : "expanded");
            dragged.current = false;
          }}
          onKeyDown={onKeyDown}
          className="grid h-11 min-w-0 flex-1 cursor-grab touch-none place-items-center rounded-control active:cursor-grabbing"
        >
          <span aria-hidden="true" className="h-1.5 w-10 rounded-pill bg-line" />
        </button>
        <IconButton label={t("viewer.hideDetails")} onClick={() => onRest("closed")}>
          <X size={22} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">{children}</div>
    </aside>
  );
}
