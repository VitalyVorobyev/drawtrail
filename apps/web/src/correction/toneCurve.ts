/**
 * Non-destructive tone curve and histogram math.
 *
 * Exact TypeScript mirror of `crates/drawtrail-server/src/correction.rs` (Fritsch-Carlson
 * monotone cubic Hermite spline) so browser live previews match server-rendered derivatives.
 */
import type { ToneCurves } from "../api/types";
import type { Quad, Size } from "./quad";

export type CurveChannel = "rgb" | "red" | "green" | "blue";
export type CurvePoint = [number, number];
export type CurvePoints = CurvePoint[];

export interface ToneCurvesDraft {
  rgb: CurvePoints;
  red: CurvePoints;
  green: CurvePoints;
  blue: CurvePoints;
}

export interface HistogramData {
  luma: Uint32Array;
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
}

export interface ChannelLuts {
  red: Uint8Array;
  green: Uint8Array;
  blue: Uint8Array;
}

export const CURVE_CHANNELS: readonly CurveChannel[] = ["rgb", "red", "green", "blue"];
export const MAX_CURVE_POINTS = 16;
export const MIN_CURVE_DX = 1e-4;
const IDENTITY_EPS = 1e-6;

export function identityCurve(): CurvePoints {
  return [
    [0, 0],
    [1, 1],
  ];
}

export function emptyCurvesDraft(): ToneCurvesDraft {
  return {
    rgb: identityCurve(),
    red: identityCurve(),
    green: identityCurve(),
    blue: identityCurve(),
  };
}

export interface ApiToneCurves {
  rgb?: readonly (readonly number[])[] | null | undefined;
  red?: readonly (readonly number[])[] | null | undefined;
  green?: readonly (readonly number[])[] | null | undefined;
  blue?: readonly (readonly number[])[] | null | undefined;
}

export function draftFromCurves(curves: ApiToneCurves | null | undefined): ToneCurvesDraft {
  const clone = (points: readonly (readonly number[])[] | null | undefined): CurvePoints => {
    if (!points || points.length < 2) return identityCurve();
    const out: CurvePoints = [];
    for (const pair of points) {
      if (pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
        out.push([pair[0]!, pair[1]!]);
      }
    }
    return out.length >= 2 ? out : identityCurve();
  };
  return {
    rgb: clone(curves?.rgb),
    red: clone(curves?.red),
    green: clone(curves?.green),
    blue: clone(curves?.blue),
  };
}

export function isIdentityCurve(points: readonly CurvePoint[]): boolean {
  if (points.length !== 2) return false;
  const first = points[0];
  const last = points[1];
  if (!first || !last) return false;
  return (
    Math.abs(first[0]) <= IDENTITY_EPS &&
    Math.abs(first[1]) <= IDENTITY_EPS &&
    Math.abs(last[0] - 1) <= IDENTITY_EPS &&
    Math.abs(last[1] - 1) <= IDENTITY_EPS
  );
}

/** Drops identity channels and returns `null` when all four channels are untouched. */
export function normalizeCurves(draft: ToneCurvesDraft): ToneCurves | null {
  const out: ToneCurves = {};
  let any = false;
  for (const channel of CURVE_CHANNELS) {
    if (!isIdentityCurve(draft[channel])) {
      out[channel] = draft[channel].map(([x, y]) => [Number(x.toFixed(5)), Number(y.toFixed(5))]);
      any = true;
    }
  }
  return any ? out : null;
}

/** True when the quad outlines the entire image frame without crop or warp. */
export function isFullFrameQuad(quad: Quad, size: Size): boolean {
  const full: Quad = [
    [0, 0],
    [size.width, 0],
    [size.width, size.height],
    [0, size.height],
  ];
  return quad.every((corner, index) => {
    const target = full[index];
    return target !== undefined && Math.abs(corner[0] - target[0]) <= IDENTITY_EPS && Math.abs(corner[1] - target[1]) <= IDENTITY_EPS;
  });
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function computeTangents(points: readonly CurvePoint[]): number[] {
  const n = points.length;
  const tangents = new Array<number>(n).fill(0);
  if (n <= 2) return tangents;

  const secants = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    secants[i] = (b[1] - a[1]) / (b[0] - a[0]);
  }
  tangents[0] = secants[0]!;
  tangents[n - 1] = secants[n - 2]!;
  for (let i = 1; i < n - 1; i += 1) {
    const prev = secants[i - 1]!;
    const next = secants[i]!;
    tangents[i] = prev * next <= 0 ? 0 : 0.5 * (prev + next);
  }
  for (let i = 0; i < n - 1; i += 1) {
    const d = secants[i]!;
    if (d === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i]! / d;
      const b = tangents[i + 1]! / d;
      const h = Math.hypot(a, b);
      if (h > 3) {
        const scale = 3 / h;
        tangents[i] = scale * a * d;
        tangents[i + 1] = scale * b * d;
      }
    }
  }
  return tangents;
}

export function evaluateCurve(points: readonly CurvePoint[], x: number, tangents?: readonly number[]): number {
  const n = points.length;
  if (n < 2) return clamp01(x);
  const first = points[0]!;
  const last = points[n - 1]!;
  if (x <= first[0]) return clamp01(first[1]);
  if (x >= last[0]) return clamp01(last[1]);
  if (n === 2) {
    const t = (x - first[0]) / (last[0] - first[0]);
    return clamp01(first[1] + t * (last[1] - first[1]));
  }
  const m = tangents ?? computeTangents(points);
  let seg = 0;
  for (let i = 0; i < n - 1; i += 1) {
    if (x >= points[i]![0] && x <= points[i + 1]![0]) {
      seg = i;
      break;
    }
  }
  const p0 = points[seg]!;
  const p1 = points[seg + 1]!;
  const dx = p1[0] - p0[0];
  const t = (x - p0[0]) / dx;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return clamp01(h00 * p0[1] + h10 * dx * m[seg]! + h01 * p1[1] + h11 * dx * m[seg + 1]!);
}

/** Builds a 256-entry lookup table matching the Rust server's `curve_lut`. */
export function buildCurveLut(points: readonly CurvePoint[]): Uint8Array {
  const lut = new Uint8Array(256);
  const m = computeTangents(points);
  for (let v = 0; v < 256; v += 1) {
    const y = evaluateCurve(points, v / 255, m);
    lut[v] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }
  return lut;
}

function composeLut(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    out[i] = second[first[i]!]!;
  }
  return out;
}

/** Composes per-channel LUTs first, then Master RGB (matches Rust `ToneCurves::apply_in_place`). */
export function composeChannelLuts(draft: ToneCurvesDraft): ChannelLuts {
  const rgb = buildCurveLut(draft.rgb);
  return {
    red: composeLut(buildCurveLut(draft.red), rgb),
    green: composeLut(buildCurveLut(draft.green), rgb),
    blue: composeLut(buildCurveLut(draft.blue), rgb),
  };
}

/** Applies composed RGB LUTs from `source` RGBA bytes into `target` RGBA bytes. */
export function applyLutsToImageData(source: Uint8ClampedArray, target: Uint8ClampedArray, luts: ChannelLuts): void {
  const { red, green, blue } = luts;
  for (let i = 0; i < source.length; i += 4) {
    target[i] = red[source[i]!]!;
    target[i + 1] = green[source[i + 1]!]!;
    target[i + 2] = blue[source[i + 2]!]!;
    target[i + 3] = source[i + 3]!;
  }
}

/** Computes 256-bin histograms for luminance (Rec. 709) and R/G/B channels. */
export function computeHistogram(rgba: Uint8ClampedArray): HistogramData {
  const luma = new Uint32Array(256);
  const red = new Uint32Array(256);
  const green = new Uint32Array(256);
  const blue = new Uint32Array(256);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const y = Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b));
    luma[y] = (luma[y] ?? 0) + 1;
    red[r] = (red[r] ?? 0) + 1;
    green[g] = (green[g] ?? 0) + 1;
    blue[b] = (blue[b] ?? 0) + 1;
  }
  return { luma, red, green, blue };
}

/**
 * Pure mathematical auto-levels suggestion: places black and white points at the clipped
 * lower and upper percentiles (default 0.5% each end). Always editable by the user.
 */
export function autoLevelsCurve(bins: Uint32Array, clipFraction = 0.005): CurvePoints {
  let total = 0;
  for (let i = 0; i < 256; i += 1) total += bins[i]!;
  if (total === 0) return identityCurve();

  const lowTarget = total * clipFraction;
  const highTarget = total * (1 - clipFraction);
  let cumulative = 0;
  let low = 0;
  let high = 255;
  let foundLow = false;
  for (let i = 0; i < 256; i += 1) {
    cumulative += bins[i]!;
    if (!foundLow && cumulative >= lowTarget) {
      low = i;
      foundLow = true;
    }
    if (cumulative >= highTarget) {
      high = i;
      break;
    }
  }
  if (high - low < 3) return identityCurve();
  return [
    [low / 255, 0],
    [high / 255, 1],
  ];
}

export function histogramForChannel(histogram: HistogramData, channel: CurveChannel): Uint32Array {
  return channel === "rgb" ? histogram.luma : histogram[channel];
}
