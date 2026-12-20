import { ImageLayer, ImageStage, fitScale, isFit } from "@vitavision/stage2d";
import type { FitOptions, StageHandle, StageView, StageViewChange } from "@vitavision/stage2d";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { IconButton } from "../ui/Button";
import {
  DOUBLE_TAP_MS,
  detectDoubleTap,
  isTap,
  lockAxis,
  rubberBand,
  shouldCommitHorizontalSwipe,
  shouldCommitVerticalSwipe,
} from "./gestures";
import type { Press } from "./gestures";

/** How far past fit a double-tap goes. */
const DOUBLE_TAP_ZOOM = 3;
/** One press of a zoom button. */
const ZOOM_STEP = 1.6;
/** Deepest zoom, in screen pixels per image pixel: enough to inspect a pencil line, not a blur. */
const MAX_SCALE = 8;
/** A margin around the fitted drawing, so it never touches the screen edge or sits under the buttons' corners. */
const FIT: FitOptions = { padding: 12 };
/**
 * The stage measures its lowest scale against an unpadded fit. Until the screen is measured the
 * margin's share is unknown, so this stands in; after that the exact ratio is used and a pinch
 * stops at fit.
 */
const MIN_SCALE_VS_FIT = 0.8;
/** Long edge of the server's preview derivative. */
const PREVIEW_EDGE = 2000;
/** Duration of the snap/settle animation after a touch drag finishes. */
const SETTLE_MS = 150;
/** Maximum subtle vertical visual offset while dragging up or down. */
const MAX_VERTICAL_OFFSET = 28;

export interface ViewerImage {
  /** Pixel size of the original after orientation. */
  width: number;
  height: number;
  previewUrl: string;
  /** The imported bytes, when they show the same picture as the preview; null while unknown or when the page is corrected. */
  originalUrl: string | null;
}

export interface ViewerStageProps {
  image: ViewerImage;
  alt: string;
  /** A sideways flick while the whole drawing is in view: -1 for the previous work, 1 for the next. */
  onSwipe: (direction: -1 | 1) => void;
  hasPrevious?: boolean;
  hasNext?: boolean;
  previousPreviewUrl?: string | null;
  nextPreviewUrl?: string | null;
  /** Fired after double-tap disambiguation when a touch tap lands at fit. */
  onSingleTap?: (() => void) | undefined;
  /** Fired on a vertical touch swipe at fit: -1 upward, 1 downward. */
  onVerticalSwipe?: ((direction: -1 | 1) => void) | undefined;
  canSwipeUp?: boolean;
  canSwipeDown?: boolean;
}

interface DragState {
  axis: "x" | "y";
  offset: number;
  settling: boolean;
  /** True when the drag crossed into an empty wall edge (no neighbour in that direction). */
  atEdge: boolean;
}

/**
 * The zoomable drawing: `@vitavision/stage2d` under DrawTrail's own controls (ADR 0005).
 *
 * The stage gives wheel zoom, drag pan and pinch. This component adds what a picture viewer
 * needs on top: double-tap to zoom in and back, live finger-tracking horizontal swipe with
 * adjacent-drawing peek and edge rubber-banding, vertical swipe & single-tap hooks for mobile
 * info sheets, and zoom buttons for desktop. The preview is shown first; the original bytes are
 * fetched only once the view would magnify the preview.
 *
 * Mount with a `key` per work, so each drawing opens at fit.
 */
export function ViewerStage({
  image,
  alt,
  onSwipe,
  hasPrevious = false,
  hasNext = false,
  previousPreviewUrl = null,
  nextPreviewUrl = null,
  onSingleTap,
  onVerticalSwipe,
  canSwipeUp = false,
  canSwipeDown = false,
}: ViewerStageProps) {
  const size = useMemo(() => ({ width: image.width, height: image.height }), [image.width, image.height]);
  const [view, setView] = useState<StageView | null>(null);
  const [atFit, setAtFit] = useState(true);
  const [fitted, setFitted] = useState(0);
  const [minVsFit, setMinVsFit] = useState(MIN_SCALE_VS_FIT);
  const [drag, setDrag] = useState<DragState | null>(null);

  const container = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle>(null);
  const press = useRef<Press | null>(null);
  const axisRef = useRef<"x" | "y" | null>(null);
  const lastTap = useRef<Press | null>(null);
  const singleTapTimer = useRef<number | null>(null);
  const settleTimer = useRef<number | null>(null);
  const fingers = useRef(0);

  const previewWidth = Math.round(image.width * Math.min(1, PREVIEW_EDGE / Math.max(image.width, image.height)));

  const clearSingleTap = () => {
    if (singleTapTimer.current !== null) {
      window.clearTimeout(singleTapTimer.current);
      singleTapTimer.current = null;
    }
  };

  const clearSettle = () => {
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearSingleTap();
      clearSettle();
    };
  }, []);

  const onView = (next: StageView, change: StageViewChange) => {
    setView(next);
    setAtFit(isFit(next, change.box, size, FIT));
    const padded = fitScale(change.box, size, FIT);
    setFitted(padded);
    // The padded fit as a share of the unpadded one: the lowest scale is then fit itself.
    const bare = fitScale(change.box, size);
    if (bare > 0) setMinVsFit(Math.min(1, padded / bare));
  };

  const zoomOut = () => {
    if (!view) return;
    const scale = view.scale / ZOOM_STEP;
    // Never leave the drawing smaller than the screen: the last step out lands on fit.
    if (scale <= fitted * 1.05) stage.current?.fit();
    else stage.current?.zoomTo(scale);
  };

  const onPointerDown = (event: PointerEvent) => {
    clearSettle();
    fingers.current += 1;
    // A second finger makes it a pinch, never a tap or a swipe.
    if (fingers.current === 1) {
      press.current = { x: event.clientX, y: event.clientY, at: event.timeStamp };
      axisRef.current = null;
    } else {
      press.current = null;
      axisRef.current = null;
      lastTap.current = null;
      clearSingleTap();
      setDrag(null);
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const start = press.current;
    if (!start || !atFit || fingers.current !== 1 || event.pointerType === "mouse") return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;

    let axis = axisRef.current;
    if (!axis) {
      axis = lockAxis(dx, dy);
      if (!axis) return;
      axisRef.current = axis;
      clearSingleTap();
      lastTap.current = null;
    }

    if (axis === "x") {
      const hasTarget = dx < 0 ? hasNext : hasPrevious;
      setDrag({ axis: "x", offset: rubberBand(dx, hasTarget), settling: false, atEdge: !hasTarget });
    } else if (onVerticalSwipe) {
      const hasTarget = dy < 0 ? canSwipeUp : canSwipeDown;
      const scaled = dy * (hasTarget ? 0.25 : 0.12);
      const offset = Math.max(-MAX_VERTICAL_OFFSET, Math.min(MAX_VERTICAL_OFFSET, scaled));
      setDrag({ axis: "y", offset, settling: false, atEdge: !hasTarget });
    }
  };

  const settleBack = (axis: "x" | "y") => {
    setDrag({ axis, offset: 0, settling: true, atEdge: false });
    clearSettle();
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      setDrag(null);
    }, SETTLE_MS);
  };

  const onPointerUp = (event: PointerEvent) => {
    fingers.current = Math.max(0, fingers.current - 1);
    const start = press.current;
    const lockedAxis = axisRef.current;
    press.current = null;
    axisRef.current = null;
    if (!start || !view) {
      setDrag(null);
      return;
    }
    const end: Press = { x: event.clientX, y: event.clientY, at: event.timeStamp };

    if (detectDoubleTap(lastTap.current, start, end)) {
      clearSingleTap();
      lastTap.current = null;
      setDrag(null);
      if (atFit) stage.current?.zoomTo(view.scale * DOUBLE_TAP_ZOOM, { x: end.x, y: end.y });
      else stage.current?.fit();
      return;
    }

    if (atFit && event.pointerType !== "mouse") {
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const elapsed = end.at - start.at;

      if (lockedAxis === "x" || (!lockedAxis && Math.abs(dx) >= 1.2 * Math.abs(dy))) {
        const hasTarget = dx < 0 ? hasNext : hasPrevious;
        const direction = shouldCommitHorizontalSwipe(dx, elapsed, hasTarget);
        if (direction !== 0) {
          clearSingleTap();
          lastTap.current = null;
          const width = container.current?.clientWidth ?? 360;
          setDrag({ axis: "x", offset: -direction * (width + 16), settling: true, atEdge: false });
          clearSettle();
          settleTimer.current = window.setTimeout(() => {
            settleTimer.current = null;
            onSwipe(direction);
          }, SETTLE_MS);
          return;
        }
        if (lockedAxis === "x") {
          settleBack("x");
          return;
        }
      }

      if (onVerticalSwipe && (lockedAxis === "y" || (!lockedAxis && Math.abs(dy) >= 1.2 * Math.abs(dx)))) {
        const direction = shouldCommitVerticalSwipe(dy, elapsed);
        if (direction !== 0) {
          clearSingleTap();
          lastTap.current = null;
          setDrag(null);
          onVerticalSwipe(direction);
          return;
        }
        if (lockedAxis === "y") {
          settleBack("y");
          return;
        }
      }
    }

    if (isTap(start, end)) {
      lastTap.current = end;
      if (onSingleTap && atFit && event.pointerType !== "mouse") {
        clearSingleTap();
        singleTapTimer.current = window.setTimeout(() => {
          singleTapTimer.current = null;
          onSingleTap();
        }, DOUBLE_TAP_MS);
      }
    } else {
      lastTap.current = null;
      if (drag) settleBack(drag.axis);
    }
  };

  const onPointerCancel = () => {
    fingers.current = Math.max(0, fingers.current - 1);
    press.current = null;
    axisRef.current = null;
    if (drag) settleBack(drag.axis);
  };

  const dragX = drag?.axis === "x" ? drag.offset : 0;
  const dragY = drag?.axis === "y" ? drag.offset : 0;
  const showingHorizontal = drag?.axis === "x" && Math.abs(drag.offset) > 2;
  const showingVertical = drag?.axis === "y" && Math.abs(drag.offset) > 6;

  return (
    <div
      ref={container}
      className="relative min-h-0 flex-1 overflow-hidden"
      onPointerDownCapture={onPointerDown}
      onPointerMoveCapture={onPointerMove}
      onPointerUpCapture={onPointerUp}
      onPointerCancelCapture={onPointerCancel}
    >
      <div
        data-drag-axis={drag?.axis ?? undefined}
        style={{
          transform: drag ? `translate3d(${dragX}px, ${dragY}px, 0)` : undefined,
        }}
        className={cn("relative size-full", drag?.settling && "transition-transform duration-150 ease-out")}
      >
        <ImageStage
          ref={stage}
          image={size}
          view={view}
          onView={onView}
          initialView="fit"
          fit={FIT}
          doubleClickFit={false}
          panKeys={false}
          clamp={{ minScaleVsFit: minVsFit, maxScale: MAX_SCALE }}
          label={t("viewer.stage")}
          className="rounded-none border-0 bg-transparent focus-visible:outline-3 focus-visible:-outline-offset-4 focus-visible:outline-stage-ink-muted focus-visible:ring-0"
        >
          <ImageLayer
            src={image.originalUrl ?? undefined}
            preview={{ src: image.previewUrl, width: previewWidth }}
            alt={alt}
            pixelatedAbove={MAX_SCALE}
          />
        </ImageStage>

        {/* Incoming neighbour peek while dragging horizontally */}
        {showingHorizontal && hasPrevious && dragX > 0 ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-full mr-4 grid w-full place-items-center p-3">
            {previousPreviewUrl ? (
              <img src={previousPreviewUrl} alt="" className="max-h-full max-w-full object-contain opacity-90" />
            ) : (
              <span className="grid size-12 place-items-center rounded-pill bg-stage-raised text-stage-ink">
                <ChevronLeft size={28} />
              </span>
            )}
          </div>
        ) : null}

        {showingHorizontal && hasNext && dragX < 0 ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-full ml-4 grid w-full place-items-center p-3">
            {nextPreviewUrl ? (
              <img src={nextPreviewUrl} alt="" className="max-h-full max-w-full object-contain opacity-90" />
            ) : (
              <span className="grid size-12 place-items-center rounded-pill bg-stage-raised text-stage-ink">
                <ChevronRight size={28} />
              </span>
            )}
          </div>
        ) : null}
      </div>

      {/* Subtle directional or boundary feedback pill while dragging */}
      {showingHorizontal && drag.atEdge ? (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-pill bg-stage-raised/90 px-3 py-1.5 font-display text-small font-semibold text-stage-ink-muted",
            dragX > 0 ? "left-3" : "right-3",
          )}
        >
          {t("viewer.swipe.edge")}
        </div>
      ) : null}

      {showingVertical && !drag.atEdge ? (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-pill bg-stage-raised/90 px-3 py-1.5 font-display text-small font-semibold text-stage-ink",
            dragY < 0 ? "bottom-3" : "top-3",
          )}
        >
          {dragY < 0 ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          <span>{dragY < 0 ? t("viewer.swipe.details") : t("common.close")}</span>
        </div>
      ) : null}

      <div className="absolute top-3 right-3 hidden gap-1 sm:flex">
        <IconButton label={t("viewer.zoomOut")} variant="stage" disabled={atFit} onClick={zoomOut}>
          <ZoomOut size={20} />
        </IconButton>
        <IconButton label={t("viewer.zoomIn")} variant="stage" onClick={() => view && stage.current?.zoomTo(view.scale * ZOOM_STEP)}>
          <ZoomIn size={20} />
        </IconButton>
        <IconButton label={t("viewer.fit")} variant="stage" disabled={atFit} onClick={() => stage.current?.fit()}>
          <Maximize size={20} />
        </IconButton>
      </div>
    </div>
  );
}
