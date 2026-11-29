import { describe, expect, test } from "vitest";

import { detectDoubleTap, detectSwipe, isTap } from "./gestures";

const at = (x: number, y: number, time: number) => ({ x, y, at: time });

describe("isTap", () => {
  test("a short press that stays put is a tap", () => {
    expect(isTap(at(100, 100, 0), at(103, 98, 120))).toBe(true);
  });

  test("a drag or a long press is not", () => {
    expect(isTap(at(100, 100, 0), at(160, 100, 120))).toBe(false);
    expect(isTap(at(100, 100, 0), at(100, 100, 900))).toBe(false);
  });
});

describe("detectDoubleTap", () => {
  const first = at(200, 300, 1000);

  test("two quick taps in the same place", () => {
    expect(detectDoubleTap(first, at(204, 298, 1150), at(205, 299, 1220))).toBe(true);
  });

  test("not without a first tap", () => {
    expect(detectDoubleTap(null, at(204, 298, 1150), at(205, 299, 1220))).toBe(false);
  });

  test("not when the second tap is late or far away", () => {
    expect(detectDoubleTap(first, at(204, 298, 1700), at(205, 299, 1760))).toBe(false);
    expect(detectDoubleTap(first, at(400, 298, 1150), at(400, 299, 1220))).toBe(false);
  });

  test("not when the second press is a drag", () => {
    expect(detectDoubleTap(first, at(204, 298, 1100), at(230, 299, 1200))).toBe(false);
  });
});

describe("detectSwipe", () => {
  test("a flick to the left goes to the next work, to the right to the previous", () => {
    expect(detectSwipe(at(300, 400, 0), at(180, 410, 200))).toBe(1);
    expect(detectSwipe(at(100, 400, 0), at(260, 390, 200))).toBe(-1);
  });

  test("short, slow or mostly vertical moves are not swipes", () => {
    expect(detectSwipe(at(300, 400, 0), at(270, 400, 200))).toBe(0);
    expect(detectSwipe(at(300, 400, 0), at(100, 400, 1500))).toBe(0);
    expect(detectSwipe(at(300, 400, 0), at(220, 520, 200))).toBe(0);
  });
});
