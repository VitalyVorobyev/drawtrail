import { Sparkles, Trash2, Undo2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

import { cn } from "../lib/cn";
import { t } from "../messages";
import { Button } from "../ui/Button";
import {
  CURVE_CHANNELS,
  MAX_CURVE_POINTS,
  MIN_CURVE_DX,
  autoLevelsCurve,
  buildCurveLut,
  histogramForChannel,
  identityCurve,
  isIdentityCurve,
} from "./toneCurve";
import type { CurveChannel, CurvePoint, CurvePoints, HistogramData, ToneCurvesDraft } from "./toneCurve";

const SIZE = 256;
const HIT_RADIUS = 0.085; // Generous touch hit target (~22 px on a 256 px graph).
const REMOVE_MARGIN = 0.12;
const KEY_STEP = 0.01;
const KEY_STEP_LARGE = 0.05;

const CHANNEL_STROKE: Record<CurveChannel, string> = {
  rgb: "stroke-stage-ink",
  red: "stroke-tag-red",
  green: "stroke-tag-green",
  blue: "stroke-tag-blue",
};

const CHANNEL_FILL: Record<CurveChannel, string> = {
  rgb: "fill-stage-ink/35",
  red: "fill-tag-red/35",
  green: "fill-tag-green/35",
  blue: "fill-tag-blue/35",
};

const CHANNEL_DOT: Record<CurveChannel, string> = {
  rgb: "bg-stage-ink",
  red: "bg-tag-red",
  green: "bg-tag-green",
  blue: "bg-tag-blue",
};

function histogramPath(bins: Uint32Array): string {
  // Sqrt-damped scaling keeps subtle shadow/highlight detail visible beside bright paper peaks.
  let maxVal = 0;
  for (let i = 0; i < 256; i += 1) {
    const v = Math.sqrt(bins[i]!);
    if (v > maxVal) maxVal = v;
  }
  if (maxVal === 0) return "";
  const parts: string[] = [`M 0 ${SIZE}`];
  for (let i = 0; i < 256; i += 1) {
    const h = (Math.sqrt(bins[i]!) / maxVal) * (SIZE - 8);
    parts.push(`L ${i} ${(SIZE - h).toFixed(1)}`);
  }
  parts.push(`L ${SIZE} ${SIZE} Z`);
  return parts.join(" ");
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export interface HistogramCurvesProps {
  curves: ToneCurvesDraft;
  onChange: (curves: ToneCurvesDraft) => void;
  baseHistogram: HistogramData | null;
  liveHistogram: HistogramData | null;
}

/**
 * Interactive RGB + R/G/B tone curve editor overlaid on a live 256-bin histogram.
 * Touch-friendly pointer capture, full keyboard nudging, Auto levels, and Reset channel.
 */
export function HistogramCurves({ curves, onChange, baseHistogram, liveHistogram }: HistogramCurvesProps) {
  const [channel, setChannel] = useState<CurveChannel>("rgb");
  const [selected, setSelected] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragging = useRef<{ index: number; active: boolean } | null>(null);

  const points = curves[channel];
  const lut = useMemo(() => buildCurveLut(points), [points]);

  const curvePolyline = useMemo(() => {
    const coords: string[] = [];
    for (let x = 0; x < 256; x += 2) {
      coords.push(`${x},${SIZE - lut[x]!}`);
    }
    coords.push(`255,${SIZE - lut[255]!}`);
    return coords.join(" ");
  }, [lut]);

  const basePath = useMemo(
    () => (baseHistogram ? histogramPath(histogramForChannel(baseHistogram, channel)) : ""),
    [baseHistogram, channel],
  );
  const livePath = useMemo(
    () => (liveHistogram ? histogramPath(histogramForChannel(liveHistogram, channel)) : ""),
    [liveHistogram, channel],
  );

  const updateChannel = (next: CurvePoints) => {
    onChange({ ...curves, [channel]: next });
  };

  const toNormalized = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0.5, y: 0.5 };
    return {
      x: (clientX - rect.left) / rect.width,
      y: 1 - (clientY - rect.top) / rect.height,
    };
  };

  const clampPointX = (list: readonly CurvePoint[], index: number, rawX: number): number => {
    const prev = index > 0 ? list[index - 1]![0] + MIN_CURVE_DX : 0;
    const next = index < list.length - 1 ? list[index + 1]![0] - MIN_CURVE_DX : 1;
    return Math.max(prev, Math.min(next, clamp01(rawX)));
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    const pos = toNormalized(event.clientX, event.clientY);
    // Find nearest existing point inside hit radius.
    let best = -1;
    let bestDist = HIT_RADIUS;
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i]!;
      const dist = Math.hypot(p[0] - pos.x, p[1] - pos.y);
      if (dist <= bestDist) {
        bestDist = dist;
        best = i;
      }
    }

    event.currentTarget.setPointerCapture(event.pointerId);

    if (best >= 0) {
      setSelected(best);
      dragging.current = { index: best, active: true };
      return;
    }

    // Add a new control point in sorted x order.
    if (points.length >= MAX_CURVE_POINTS) return;
    const x = clamp01(pos.x);
    const y = clamp01(pos.y);
    let insertAt = points.findIndex((p) => p[0] > x);
    if (insertAt === -1) insertAt = points.length;
    const tooClosePrev = insertAt > 0 && x - points[insertAt - 1]![0] < MIN_CURVE_DX;
    const tooCloseNext = insertAt < points.length && points[insertAt]![0] - x < MIN_CURVE_DX;
    if (tooClosePrev || tooCloseNext) return;

    const next = [...points.slice(0, insertAt), [x, y] as CurvePoint, ...points.slice(insertAt)];
    updateChannel(next);
    setSelected(insertAt);
    dragging.current = { index: insertAt, active: true };
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragging.current;
    if (!drag || !drag.active) return;
    const pos = toNormalized(event.clientX, event.clientY);
    const isInterior = drag.index > 0 && drag.index < points.length - 1;
    if (isInterior && (pos.x < -REMOVE_MARGIN || pos.x > 1 + REMOVE_MARGIN || pos.y < -REMOVE_MARGIN || pos.y > 1 + REMOVE_MARGIN)) {
      const next = points.filter((_, idx) => idx !== drag.index);
      updateChannel(next);
      dragging.current = null;
      setSelected(null);
      return;
    }
    const next = points.map((p, idx) => (idx === drag.index ? ([clampPointX(points, idx, pos.x), clamp01(pos.y)] as CurvePoint) : p));
    updateChannel(next);
  };

  const onPointerUp = () => {
    dragging.current = null;
  };

  const removeSelected = () => {
    if (selected === null || selected === 0 || selected === points.length - 1) return;
    updateChannel(points.filter((_, idx) => idx !== selected));
    setSelected(null);
  };

  const onPointKeyDown = (index: number, event: KeyboardEvent<SVGCircleElement>) => {
    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const p = points[index]!;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      updateChannel(points.map((pt, i) => (i === index ? ([clampPointX(points, i, p[0] - step), p[1]] as CurvePoint) : pt)));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      updateChannel(points.map((pt, i) => (i === index ? ([clampPointX(points, i, p[0] + step), p[1]] as CurvePoint) : pt)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      updateChannel(points.map((pt, i) => (i === index ? ([p[0], clamp01(p[1] + step)] as CurvePoint) : pt)));
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      updateChannel(points.map((pt, i) => (i === index ? ([p[0], clamp01(p[1] - step)] as CurvePoint) : pt)));
    } else if ((event.key === "Backspace" || event.key === "Delete") && index > 0 && index < points.length - 1) {
      event.preventDefault();
      updateChannel(points.filter((_, i) => i !== index));
      setSelected(null);
    }
  };

  const canRemove = selected !== null && selected > 0 && selected < points.length - 1;
  const channelModified = !isIdentityCurve(points);

  return (
    <div className="flex w-full shrink-0 flex-col gap-3 px-4 py-3 wide:w-80 wide:px-5">
      {/* Channel pills */}
      <div role="tablist" aria-label={t("correction.channel.label")} className="flex gap-1.5">
        {CURVE_CHANNELS.map((option) => {
          const active = channel === option;
          const modified = !isIdentityCurve(curves[option]);
          return (
            <button
              key={option}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setChannel(option);
                setSelected(null);
              }}
              className={cn(
                "flex h-10 flex-1 items-center justify-center gap-1.5 rounded-control border-2 font-display text-small font-semibold transition-colors",
                active
                  ? "border-stage-ink bg-stage-raised text-stage-ink"
                  : "border-stage-raised text-stage-ink-muted hover:text-stage-ink",
              )}
            >
              <span aria-hidden="true" className={cn("size-2 rounded-pill", CHANNEL_DOT[option], !modified && "opacity-40")} />
              <span>{t(`correction.channel.${option}`)}</span>
            </button>
          );
        })}
      </div>

      {/* Curve + live histogram SVG */}
      <div className="mx-auto w-full max-w-72 rounded-control border border-stage-raised bg-stage-raised/40 p-2">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role="img"
          aria-label={t("correction.curves.graph", { channel: t(`correction.channel.${channel}`) })}
          className="block aspect-square w-full touch-none overflow-visible select-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {/* 4x4 grid */}
          {[64, 128, 192].map((pos) => (
            <g key={pos} className="stroke-stage-ink/15" strokeWidth={1}>
              <line x1={pos} y1={0} x2={pos} y2={SIZE} />
              <line x1={0} y1={pos} x2={SIZE} y2={pos} />
            </g>
          ))}
          {/* Outer frame */}
          <rect x={0} y={0} width={SIZE} height={SIZE} className="fill-none stroke-stage-ink/25" strokeWidth={1} />
          {/* Diagonal identity line */}
          <line x1={0} y1={SIZE} x2={SIZE} y2={0} className="stroke-stage-ink/25" strokeWidth={1} strokeDasharray="4 4" />

          {/* Base histogram (faint) */}
          {basePath ? <path d={basePath} className="fill-stage-ink/12" /> : null}
          {/* Live output histogram */}
          {livePath ? <path d={livePath} className={CHANNEL_FILL[channel]} /> : null}

          {/* Tone curve */}
          <polyline
            points={curvePolyline}
            className={cn("fill-none", CHANNEL_STROKE[channel])}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Control points */}
          {points.map(([x, y], index) => {
            const cx = x * SIZE;
            const cy = (1 - y) * SIZE;
            const active = selected === index;
            const pointKey = `${channel}-${index === 0 ? "start" : index === points.length - 1 ? "end" : `mid-${Math.round(x * 1000)}`}`;
            return (
              <circle
                key={pointKey}
                cx={cx}
                cy={cy}
                r={active ? 8 : 6.5}
                tabIndex={0}
                role="slider"
                aria-label={t("correction.curves.point", { index: index + 1, total: points.length })}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(y * 100)}
                onFocus={() => setSelected(index)}
                onKeyDown={(event) => onPointKeyDown(index, event)}
                className={cn(
                  "cursor-grab fill-stage stroke-2 outline-none active:cursor-grabbing focus-visible:stroke-highlight",
                  CHANNEL_STROKE[channel],
                  active && "fill-stage-ink",
                )}
              />
            );
          })}
        </svg>
      </div>

      {/* Quick actions */}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          variant="stage"
          size="sm"
          icon={<Sparkles size={15} />}
          disabled={!baseHistogram}
          onClick={() => {
            if (!baseHistogram) return;
            updateChannel(autoLevelsCurve(histogramForChannel(baseHistogram, channel)));
            setSelected(null);
          }}
        >
          {t("correction.curves.autoLevels")}
        </Button>
        {canRemove ? (
          <Button variant="stage" size="sm" icon={<Trash2 size={15} />} onClick={removeSelected}>
            {t("correction.curves.removePoint")}
          </Button>
        ) : null}
        <Button
          variant="stage"
          size="sm"
          icon={<Undo2 size={15} />}
          disabled={!channelModified}
          onClick={() => {
            updateChannel(identityCurve());
            setSelected(null);
          }}
        >
          {t("correction.curves.resetChannel")}
        </Button>
      </div>
    </div>
  );
}
