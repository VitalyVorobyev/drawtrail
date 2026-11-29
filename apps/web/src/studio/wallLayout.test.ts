import { describe, expect, test } from "vitest";

import { FALLBACK_ASPECT, MAX_ASPECT, MIN_ASPECT, layoutWall, needsPreview, targetRowHeight, tileAspect, visibleRows } from "./wallLayout";

const options = { width: 1000, targetHeight: 200, gap: 6 };

/** A repeatable spread of shapes, portrait to panorama. */
function aspects(count: number): number[] {
  const shapes = [1.5, 0.67, 1, 2.6, 0.5, 1.33, 0.75, 1.78];
  return Array.from({ length: count }, (_, index) => shapes[(index * 5 + 3) % shapes.length] ?? 1);
}

describe("layoutWall", () => {
  test("lays nothing out without works or without a width", () => {
    expect(layoutWall([], options)).toEqual({ rows: [], height: 0 });
    expect(layoutWall([1, 1], { ...options, width: 0 })).toEqual({ rows: [], height: 0 });
  });

  test("places every work exactly once, in order", () => {
    const layout = layoutWall(aspects(57), options);
    const indices = layout.rows.flatMap((row) => row.tiles.map((tile) => tile.index));
    expect(indices).toEqual(Array.from({ length: 57 }, (_, index) => index));
  });

  test("every full row spans the width exactly and keeps each work's shape", () => {
    const input = aspects(60);
    const layout = layoutWall(input, options);
    for (const row of layout.rows.slice(0, -1)) {
      const last = row.tiles.at(-1);
      expect(last && last.left + last.width).toBeCloseTo(options.width, 6);
      expect(row.height).toBeLessThanOrEqual(options.targetHeight);
      expect(row.height).toBeGreaterThan(options.targetHeight * 0.4);
      for (const tile of row.tiles) expect(tile.width / row.height).toBeCloseTo(input[tile.index] ?? 0, 6);
    }
  });

  test("tiles in a row are separated by the gap and never overlap", () => {
    const layout = layoutWall(aspects(40), options);
    for (const row of layout.rows) {
      row.tiles.reduce((previousRight, tile) => {
        if (previousRight >= 0) expect(tile.left - previousRight).toBeCloseTo(options.gap, 6);
        return tile.left + tile.width;
      }, -1);
    }
  });

  test("rows stack with the gap between them and the height ends at the last row", () => {
    const layout = layoutWall(aspects(40), options);
    layout.rows.reduce((previousBottom, row) => {
      if (previousBottom >= 0) expect(row.top - previousBottom).toBeCloseTo(options.gap, 6);
      return row.top + row.height;
    }, -1);
    const last = layout.rows.at(-1);
    expect(layout.height).toBeCloseTo((last?.top ?? 0) + (last?.height ?? 0), 6);
  });

  test("a short last row keeps the target height and stays left-aligned", () => {
    const layout = layoutWall([1, 1, 1, 1, 1, 1, 1], options);
    const last = layout.rows.at(-1);
    expect(last?.height).toBe(options.targetHeight);
    expect(last?.tiles.at(-1)?.left).toBeLessThan(options.width / 2);
  });

  test("one work on a narrow screen never exceeds the width", () => {
    const layout = layoutWall([MAX_ASPECT], { width: 320, targetHeight: 112, gap: 6 });
    expect(layout.rows).toHaveLength(1);
    expect(layout.rows[0]?.tiles[0]?.width).toBeLessThanOrEqual(320);
  });

  test("lays out two thousand works in a few milliseconds", () => {
    const input = aspects(2000);
    const started = performance.now();
    const layout = layoutWall(input, options);
    expect(performance.now() - started).toBeLessThan(50);
    expect(layout.rows.reduce((sum, row) => sum + row.tiles.length, 0)).toBe(2000);
  });
});

describe("tileAspect", () => {
  test("uses the image's shape", () => {
    expect(tileAspect({ width: 3000, height: 2000 })).toBe(1.5);
  });

  test("falls back when the size is unknown or nonsense", () => {
    expect(tileAspect(null)).toBe(FALLBACK_ASPECT);
    expect(tileAspect({ width: null, height: null })).toBe(FALLBACK_ASPECT);
    expect(tileAspect({ width: 0, height: 100 })).toBe(FALLBACK_ASPECT);
  });

  test("clamps extreme shapes", () => {
    expect(tileAspect({ width: 10000, height: 500 })).toBe(MAX_ASPECT);
    expect(tileAspect({ width: 300, height: 6000 })).toBe(MIN_ASPECT);
  });
});

describe("visibleRows", () => {
  const layout = layoutWall(aspects(400), options);

  test("returns the rows that intersect the window", () => {
    const [start, end] = visibleRows(layout.rows, 1000, 1800);
    expect(end).toBeGreaterThan(start);
    for (const [index, row] of layout.rows.entries()) {
      const intersects = row.top + row.height >= 1000 && row.top <= 1800;
      expect(index >= start && index < end).toBe(intersects);
    }
  });

  test("is empty above and below the wall", () => {
    expect(visibleRows(layout.rows, -500, -100)).toEqual([0, 0]);
    const [start, end] = visibleRows(layout.rows, layout.height + 100, layout.height + 900);
    expect(start).toBe(end);
  });

  test("handles no rows", () => {
    expect(visibleRows([], 0, 1000)).toEqual([0, 0]);
  });
});

describe("needsPreview", () => {
  test("a thumbnail is enough for an ordinary tile", () => {
    expect(needsPreview({ width: 3000, height: 2000 }, { width: 285, height: 190 }, 1)).toBe(false);
    expect(needsPreview({ width: 3000, height: 2000 }, { width: 225, height: 150 }, 2)).toBe(false);
  });

  test("a panorama on a dense screen needs the preview", () => {
    expect(needsPreview({ width: 5000, height: 1200 }, { width: 494, height: 190 }, 2)).toBe(true);
  });

  test("a tall strip cropped into a tile needs the preview", () => {
    expect(needsPreview({ width: 300, height: 6000 }, { width: 95, height: 190 }, 1)).toBe(true);
  });
});

test("targetRowHeight grows with the screen", () => {
  expect(targetRowHeight(390)).toBeLessThan(targetRowHeight(820));
  expect(targetRowHeight(820)).toBeLessThan(targetRowHeight(1440));
});
