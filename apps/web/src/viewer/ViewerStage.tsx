import { ImageLayer, ImageStage, fitScale, isFit } from "@vitavision/stage2d";
import type { FitOptions, StageHandle, StageView, StageViewChange } from "@vitavision/stage2d";
import { Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";

import { t } from "../messages";
import { IconButton } from "../ui/Button";
import { detectDoubleTap, detectSwipe, isTap } from "./gestures";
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
}

/**
 * The zoomable drawing: `@vitavision/stage2d` under DrawTrail's own controls (ADR 0005).
 *
 * The stage gives wheel zoom, drag pan and pinch. This component adds what a picture viewer
 * needs on top: double-tap to zoom in and back, swipe to the neighbours while at fit, and
 * buttons for people who do neither. The preview is shown first; the original bytes are
 * fetched only once the view would magnify the preview.
 *
 * Mount with a `key` per work, so each drawing opens at fit.
 */
export function ViewerStage({ image, alt, onSwipe }: ViewerStageProps) {
  const size = useMemo(() => ({ width: image.width, height: image.height }), [image.width, image.height]);
  const [view, setView] = useState<StageView | null>(null);
  const [atFit, setAtFit] = useState(true);
  const [fitted, setFitted] = useState(0);
  const [minVsFit, setMinVsFit] = useState(MIN_SCALE_VS_FIT);
  const stage = useRef<StageHandle>(null);
  const press = useRef<Press | null>(null);
  const lastTap = useRef<Press | null>(null);
  const fingers = useRef(0);

  const previewWidth = Math.round(image.width * Math.min(1, PREVIEW_EDGE / Math.max(image.width, image.height)));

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
    fingers.current += 1;
    // A second finger makes it a pinch, never a tap or a swipe.
    press.current = fingers.current === 1 ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    if (fingers.current > 1) lastTap.current = null;
  };

  const onPointerUp = (event: PointerEvent) => {
    fingers.current = Math.max(0, fingers.current - 1);
    const start = press.current;
    press.current = null;
    if (!start || !view) return;
    const end: Press = { x: event.clientX, y: event.clientY, at: event.timeStamp };

    if (detectDoubleTap(lastTap.current, start, end)) {
      lastTap.current = null;
      if (atFit) stage.current?.zoomTo(view.scale * DOUBLE_TAP_ZOOM, { x: end.x, y: end.y });
      else stage.current?.fit();
      return;
    }
    const swipe = atFit && event.pointerType !== "mouse" ? detectSwipe(start, end) : 0;
    if (swipe !== 0) {
      lastTap.current = null;
      onSwipe(swipe);
      return;
    }
    // Remember a tap (not a drag) as the possible first half of a double-tap.
    lastTap.current = isTap(start, end) ? end : null;
  };

  const onPointerCancel = () => {
    fingers.current = Math.max(0, fingers.current - 1);
    press.current = null;
  };

  return (
    <div
      className="relative min-h-0 flex-1"
      onPointerDownCapture={onPointerDown}
      onPointerUpCapture={onPointerUp}
      onPointerCancelCapture={onPointerCancel}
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
