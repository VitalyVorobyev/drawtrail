import { Eye } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import type { Quad, Size } from "./quad";
import { applyLutsToImageData, composeChannelLuts, computeHistogram, isFullFrameQuad } from "./toneCurve";
import type { HistogramData, ToneCurvesDraft } from "./toneCurve";

/** Max long edge of the interactive preview canvas (fast 60 fps updates on iPhone). */
const MAX_CANVAS_EDGE = 1200;

interface Projection {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  g: number;
  h: number;
}

function unitSquareToQuad(quad: Quad): Projection {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2;
  const dy1 = y1 - y2;
  const dx2 = x3 - x2;
  const dy2 = y3 - y2;
  const denom = dx1 * dy2 - dx2 * dy1;
  const g = (sx === 0 && sy === 0) || denom === 0 ? 0 : (sx * dy2 - dx2 * sy) / denom;
  const h = (sx === 0 && sy === 0) || denom === 0 ? 0 : (dx1 * sy - sx * dy1) / denom;
  return {
    a: x1 - x0 + g * x1,
    b: x3 - x0 + h * x3,
    c: x0,
    d: y1 - y0 + g * y1,
    e: y3 - y0 + h * y3,
    f: y0,
    g,
    h,
  };
}

function renderBaseImageData(img: HTMLImageElement, sourceSize: Size, shape: Quad, quarterTurns: number): ImageData {
  const side = (a: number, b: number) => Math.hypot(shape[a]![0] - shape[b]![0], shape[a]![1] - shape[b]![1]);
  const full = isFullFrameQuad(shape, sourceSize);
  const rawW = full ? img.naturalWidth : Math.max(1, Math.round(Math.max(side(0, 1), side(3, 2)) * (img.naturalWidth / sourceSize.width)));
  const rawH = full
    ? img.naturalHeight
    : Math.max(1, Math.round(Math.max(side(0, 3), side(1, 2)) * (img.naturalHeight / sourceSize.height)));
  const scale = Math.min(1, MAX_CANVAS_EDGE / Math.max(rawW, rawH));
  const outW = Math.max(1, Math.round(rawW * scale));
  const outH = Math.max(1, Math.round(rawH * scale));

  // First draw the oriented source into an offscreen buffer.
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = img.naturalWidth;
  srcCanvas.height = img.naturalHeight;
  const srcCtx = srcCanvas.getContext("2d")!;
  srcCtx.drawImage(img, 0, 0);

  // Produce straightened canvas.
  const straight = document.createElement("canvas");
  straight.width = outW;
  straight.height = outH;
  const straightCtx = straight.getContext("2d")!;

  if (full) {
    straightCtx.drawImage(srcCanvas, 0, 0, outW, outH);
  } else {
    const srcData = srcCtx.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data;
    const dst = straightCtx.createImageData(outW, outH);
    const sx = img.naturalWidth / sourceSize.width;
    const sy = img.naturalHeight / sourceSize.height;
    const scaledQuad: Quad = [
      [shape[0][0] * sx, shape[0][1] * sy],
      [shape[1][0] * sx, shape[1][1] * sy],
      [shape[2][0] * sx, shape[2][1] * sy],
      [shape[3][0] * sx, shape[3][1] * sy],
    ];
    const map = unitSquareToQuad(scaledQuad);
    const maxX = img.naturalWidth - 1;
    const maxY = img.naturalHeight - 1;
    for (let v = 0; v < outH; v += 1) {
      const tNorm = (v + 0.5) / outH;
      for (let u = 0; u < outW; u += 1) {
        const sNorm = (u + 0.5) / outW;
        const w = map.g * sNorm + map.h * tNorm + 1;
        const px = Math.max(0, Math.min(maxX, Math.round((map.a * sNorm + map.b * tNorm + map.c) / w - 0.5)));
        const py = Math.max(0, Math.min(maxY, Math.round((map.d * sNorm + map.e * tNorm + map.f) / w - 0.5)));
        const si = (py * img.naturalWidth + px) * 4;
        const di = (v * outW + u) * 4;
        dst.data[di] = srcData[si]!;
        dst.data[di + 1] = srcData[si + 1]!;
        dst.data[di + 2] = srcData[si + 2]!;
        dst.data[di + 3] = 255;
      }
    }
    straightCtx.putImageData(dst, 0, 0);
  }

  const turns = ((quarterTurns % 4) + 4) % 4;
  if (turns === 0) return straightCtx.getImageData(0, 0, outW, outH);

  const rot = document.createElement("canvas");
  rot.width = turns % 2 === 1 ? outH : outW;
  rot.height = turns % 2 === 1 ? outW : outH;
  const rotCtx = rot.getContext("2d")!;
  rotCtx.translate(rot.width / 2, rot.height / 2);
  rotCtx.rotate((turns * Math.PI) / 2);
  rotCtx.drawImage(straight, -outW / 2, -outH / 2);
  return rotCtx.getImageData(0, 0, rot.width, rot.height);
}

export interface TonePreviewCanvasProps {
  previewUrl: string;
  sourceSize: Size;
  shape: Quad;
  quarterTurns: number;
  curves: ToneCurvesDraft;
  onHistograms: (base: HistogramData | null, live: HistogramData | null) => void;
}

/** Real-time canvas preview applying draft crop, rotation and tone curves, with Before/After compare. */
export function TonePreviewCanvas({ previewUrl, sourceSize, shape, quarterTurns, curves, onHistograms }: TonePreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cacheRef = useRef<{
    img: HTMLImageElement;
    sourceSize: Size;
    shape: Quad;
    quarterTurns: number;
    base: ImageData;
    hist: HistogramData;
  } | null>(null);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [comparing, setComparing] = useState(false);

  const luts = useMemo(() => composeChannelLuts(curves), [curves]);

  // Load preview image once.
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) {
        setFailed(false);
        setLoadedImg(img);
      }
    };
    img.onerror = () => {
      if (!cancelled) setFailed(true);
    };
    img.src = previewUrl;
    return () => {
      cancelled = true;
    };
  }, [previewUrl]);

  // Build warped/rotated base ImageData when geometry changes, then apply LUTs and emit histograms.
  useEffect(() => {
    if (!loadedImg) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let cached = cacheRef.current;
    if (
      !cached ||
      cached.img !== loadedImg ||
      cached.sourceSize !== sourceSize ||
      cached.shape !== shape ||
      cached.quarterTurns !== quarterTurns
    ) {
      const base = renderBaseImageData(loadedImg, sourceSize, shape, quarterTurns);
      cached = { img: loadedImg, sourceSize, shape, quarterTurns, base, hist: computeHistogram(base.data) };
      cacheRef.current = cached;
      canvas.width = base.width;
      canvas.height = base.height;
    }

    if (comparing) {
      ctx.putImageData(cached.base, 0, 0);
      onHistograms(cached.hist, cached.hist);
      return;
    }
    const output = ctx.createImageData(cached.base.width, cached.base.height);
    applyLutsToImageData(cached.base.data, output.data, luts);
    ctx.putImageData(output, 0, 0);
    onHistograms(cached.hist, computeHistogram(output.data));
  }, [loadedImg, sourceSize, shape, quarterTurns, luts, comparing, onHistograms]);

  if (failed) {
    return (
      <div className="grid min-h-48 flex-1 place-items-center px-6 text-center text-stage-ink-muted">
        <p>{t("correction.curves.loadFailed")}</p>
      </div>
    );
  }

  return (
    <div className="relative grid min-h-48 flex-1 place-items-center overflow-hidden p-3">
      {!loadedImg ? <Spinner label={t("common.loading")} className="text-stage-ink-muted" /> : null}
      <canvas
        ref={canvasRef}
        aria-label={t("correction.tab.tone")}
        className={cn("max-h-full max-w-full object-contain", !loadedImg && "hidden")}
      />
      {loadedImg ? (
        <div className="absolute top-3 right-3">
          <Button
            variant="stage"
            size="sm"
            aria-pressed={comparing}
            icon={<Eye size={16} />}
            className={cn(comparing && "bg-stage-ink! text-stage!")}
            onPointerDown={() => setComparing(true)}
            onPointerUp={() => setComparing(false)}
            onPointerLeave={() => setComparing(false)}
            onPointerCancel={() => setComparing(false)}
            onClick={(event) => {
              // Keyboard activation (detail === 0) toggles cleanly.
              if (event.detail === 0) setComparing((prev) => !prev);
            }}
          >
            {comparing ? t("correction.curves.showingOriginal") : t("correction.curves.compare")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
