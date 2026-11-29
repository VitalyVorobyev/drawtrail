import { describe, expect, test } from "vitest";

import {
  clampCorner,
  correctedSize,
  cornersForApi,
  defaultQuad,
  isValidQuad,
  moveCorner,
  quadFromCorners,
  scaleQuad,
  topSide,
} from "./quad";
import type { Quad } from "./quad";

const photo = { width: 3000, height: 2000 };
const sheet: Quad = [
  [500, 300],
  [2400, 500],
  [2200, 1800],
  [300, 1600],
];

describe("isValidQuad", () => {
  test("accepts a convex outline clockwise from the top-left", () => {
    expect(isValidQuad(sheet, photo)).toBe(true);
    expect(isValidQuad(defaultQuad(photo), photo)).toBe(true);
    expect(isValidQuad(defaultQuad(photo, 0), photo)).toBe(true);
  });

  test("refuses the same corners going the other way round", () => {
    expect(isValidQuad([sheet[0], sheet[3], sheet[2], sheet[1]], photo)).toBe(false);
  });

  test("refuses a crossed outline (two corners swapped)", () => {
    expect(isValidQuad([sheet[1], sheet[0], sheet[2], sheet[3]], photo)).toBe(false);
  });

  test("refuses a dent: a corner pulled inside the shape", () => {
    expect(isValidQuad([sheet[0], sheet[1], [1200, 900], sheet[3]], photo)).toBe(false);
  });

  test("refuses collapsed shapes: three corners in a line, or a side of no length", () => {
    expect(
      isValidQuad(
        [
          [0, 0],
          [1000, 0],
          [2000, 0],
          [0, 1000],
        ],
        photo,
      ),
    ).toBe(false);
    expect(isValidQuad([sheet[0], sheet[0], sheet[2], sheet[3]], photo)).toBe(false);
  });

  test("refuses corners outside the photo or not numbers", () => {
    expect(isValidQuad([[-1, 300], sheet[1], sheet[2], sheet[3]], photo)).toBe(false);
    expect(isValidQuad([sheet[0], [3000.5, 500], sheet[2], sheet[3]], photo)).toBe(false);
    expect(isValidQuad([[Number.NaN, 300], sheet[1], sheet[2], sheet[3]], photo)).toBe(false);
  });
});

describe("corner coordinates", () => {
  test("scale between the preview and the original, and back", () => {
    const preview = { width: 2000, height: 1333.33 };
    const onPreview = scaleQuad(sheet, photo, preview);
    expect(onPreview[1][0]).toBeCloseTo(1600);
    expect(onPreview[1][1]).toBeCloseTo(333.33, 1);
    const back = scaleQuad(onPreview, preview, photo);
    back.forEach((corner, index) => {
      expect(corner[0]).toBeCloseTo(sheet[index]?.[0] ?? -1, 6);
      expect(corner[1]).toBeCloseTo(sheet[index]?.[1] ?? -1, 6);
    });
  });

  test("a moved corner stays inside the photo and the others stay put", () => {
    const moved = moveCorner(sheet, 1, [3500, -40], photo);
    expect(moved[1]).toEqual([3000, 0]);
    expect(moved[0]).toBe(sheet[0]);
    expect(moved[2]).toBe(sheet[2]);
    expect(clampCorner([-5, 2500], photo)).toEqual([0, 2000]);
  });

  test("go to the API in order, in original pixels, rounded and in range", () => {
    expect(cornersForApi(sheet, photo)).toEqual([
      [500, 300],
      [2400, 500],
      [2200, 1800],
      [300, 1600],
    ]);
    expect(
      cornersForApi(
        [
          [0.04, 0.06],
          [2999.96, 0],
          [3000.2, 2000],
          [0, 1999.949],
        ],
        photo,
      ),
    ).toEqual([
      [0, 0.1],
      [3000, 0],
      [3000, 2000],
      [0, 1999.9],
    ]);
  });

  test("stored corners are read back, and nonsense is refused", () => {
    expect(quadFromCorners(sheet.map((corner) => [...corner]))).toEqual(sheet);
    expect(quadFromCorners([[1, 2]])).toBeNull();
    expect(quadFromCorners([[1, 2], [3, 4], [5, 6], [7]])).toBeNull();
    expect(
      quadFromCorners([
        [1, 2],
        [3, 4],
        [5, 6],
        [7, Number.POSITIVE_INFINITY],
      ]),
    ).toBeNull();
  });
});

test("the default outline is the whole photo pulled in a little", () => {
  expect(defaultQuad({ width: 1000, height: 500 }, 0.1)).toEqual([
    [100, 50],
    [900, 50],
    [900, 450],
    [100, 450],
  ]);
});

test("each clockwise quarter turn brings the previous side to the top", () => {
  expect([0, 1, 2, 3, 4].map(topSide)).toEqual([0, 3, 2, 1, 0]);
});

test("the corrected size takes the longer of opposite sides and swaps with odd turns", () => {
  const upright: Quad = [
    [0, 0],
    [400, 0],
    [380, 300],
    [0, 280],
  ];
  expect(correctedSize(upright, 0)).toEqual({ width: 400, height: 301 });
  expect(correctedSize(upright, 1)).toEqual({ width: 301, height: 400 });
});
