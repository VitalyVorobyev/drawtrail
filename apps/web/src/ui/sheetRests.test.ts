import { expect, test } from "vitest";

import { SETTLE_DISTANCE, dragHeight, settle, sheetHeights } from "./sheetRests";

test("the peek is about a third of the screen and never more than half of it", () => {
  for (const viewport of [320, 480, 667, 844, 932, 1200]) {
    const { peek, expanded } = sheetHeights(viewport);
    expect(peek, String(viewport)).toBeLessThanOrEqual(viewport / 2);
    expect(expanded, String(viewport)).toBeGreaterThanOrEqual(peek);
  }
  expect(sheetHeights(844).peek).toBe(287);
  expect(sheetHeights(844).expanded).toBe(523);
});

test("a short drag keeps the rest; a long one moves to the next", () => {
  expect(settle("peek", -SETTLE_DISTANCE + 1)).toBe("peek");
  expect(settle("peek", -SETTLE_DISTANCE)).toBe("expanded");
  expect(settle("peek", SETTLE_DISTANCE)).toBe("closed");
  expect(settle("expanded", -200)).toBe("expanded");
  expect(settle("expanded", SETTLE_DISTANCE)).toBe("peek");
  // From the top it goes down one rest at a time: closing is the peek's drag, or its button.
  expect(settle("expanded", 600)).toBe("peek");
});

test("while dragging the sheet follows the finger between closed and the top rest", () => {
  const heights = sheetHeights(844);
  expect(dragHeight(heights.peek, -100, heights)).toBe(heights.peek + 100);
  expect(dragHeight(heights.peek, -2000, heights)).toBe(heights.expanded);
  expect(dragHeight(heights.peek, 2000, heights)).toBe(0);
});
