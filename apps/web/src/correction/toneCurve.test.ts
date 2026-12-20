import { describe, expect, test } from "vitest";

import {
  applyLutsToImageData,
  autoLevelsCurve,
  buildCurveLut,
  composeChannelLuts,
  computeHistogram,
  draftFromCurves,
  emptyCurvesDraft,
  identityCurve,
  isFullFrameQuad,
  isIdentityCurve,
  normalizeCurves,
} from "./toneCurve";

describe("toneCurve", () => {
  test("identity detection and normalization drop untouched channels", () => {
    expect(isIdentityCurve(identityCurve())).toBe(true);
    expect(normalizeCurves(emptyCurvesDraft())).toBeNull();

    const draft = emptyCurvesDraft();
    draft.rgb = [
      [0, 0],
      [0.5, 0.6],
      [1, 1],
    ];
    const normalized = normalizeCurves(draft);
    expect(normalized).toEqual({
      rgb: [
        [0, 0],
        [0.5, 0.6],
        [1, 1],
      ],
    });
    expect(draftFromCurves(normalized).rgb).toEqual(draft.rgb);
    expect(isIdentityCurve(draftFromCurves(normalized).red)).toBe(true);
  });

  test("full-frame quad detection", () => {
    const size = { width: 100, height: 80 };
    expect(
      isFullFrameQuad(
        [
          [0, 0],
          [100, 0],
          [100, 80],
          [0, 80],
        ],
        size,
      ),
    ).toBe(true);
    expect(
      isFullFrameQuad(
        [
          [2, 0],
          [100, 0],
          [100, 80],
          [0, 80],
        ],
        size,
      ),
    ).toBe(false);
  });

  test("levels clamping and monotone S-curve match Rust golden vector", () => {
    const levels = buildCurveLut([
      [0.2, 0],
      [0.8, 1],
    ]);
    expect(levels[0]).toBe(0);
    expect(levels[51]).toBe(0);
    expect(levels[128]).toBe(128);
    expect(levels[204]).toBe(255);
    expect(levels[255]).toBe(255);

    const sCurve = buildCurveLut([
      [0, 0],
      [0.25, 0.15],
      [0.5, 0.5],
      [0.75, 0.85],
      [1, 1],
    ]);
    for (let i = 1; i < 256; i += 1) {
      expect(sCurve[i]!).toBeGreaterThanOrEqual(sCurve[i - 1]!);
    }
    expect([sCurve[0], sCurve[32], sCurve[64], sCurve[96], sCurve[128], sCurve[160], sCurve[191], sCurve[224], sCurve[255]]).toEqual([
      0, 16, 39, 80, 128, 176, 216, 239, 255,
    ]);
  });

  test("composes per-channel curves before Master RGB", () => {
    const draft = emptyCurvesDraft();
    draft.rgb = [
      [0, 0],
      [1, 0.5],
    ];
    draft.red = [
      [0, 0],
      [0.5, 1],
    ];
    draft.blue = [
      [0, 0.2],
      [1, 0.2],
    ];
    const luts = composeChannelLuts(draft);
    const src = new Uint8ClampedArray([100, 100, 100, 255]);
    const dst = new Uint8ClampedArray(4);
    applyLutsToImageData(src, dst, luts);
    expect(Math.abs(dst[0]! - 100)).toBeLessThanOrEqual(2);
    expect(Math.abs(dst[1]! - 50)).toBeLessThanOrEqual(1);
    expect(Math.abs(dst[2]! - 26)).toBeLessThanOrEqual(1);
    expect(dst[3]).toBe(255);
  });

  test("computes histogram bins and auto-levels endpoints", () => {
    const rgba = new Uint8ClampedArray([20, 20, 20, 255, 100, 100, 100, 255, 200, 200, 200, 255, 200, 200, 200, 255]);
    const hist = computeHistogram(rgba);
    expect(hist.red[20]).toBe(1);
    expect(hist.red[100]).toBe(1);
    expect(hist.red[200]).toBe(2);
    expect(hist.luma[200]).toBe(2);

    const levels = autoLevelsCurve(hist.luma, 0.01);
    expect(levels[0]![0]).toBeCloseTo(20 / 255, 5);
    expect(levels[0]![1]).toBe(0);
    expect(levels[1]![0]).toBeCloseTo(200 / 255, 5);
    expect(levels[1]![1]).toBe(1);

    // Degenerate flat histogram stays identity.
    const flat = new Uint32Array(256);
    flat[128] = 100;
    expect(autoLevelsCurve(flat)).toEqual(identityCurve());
  });
});
