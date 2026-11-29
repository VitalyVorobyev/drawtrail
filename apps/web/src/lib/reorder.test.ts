import { describe, expect, test } from "vitest";

import { dropIndex, moveItem, sameOrder } from "./reorder";

describe("moveItem", () => {
  const pages = ["a", "b", "c", "d"];

  test("moves one item and keeps the rest in order", () => {
    expect(moveItem(pages, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(pages, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(pages, 1, 2)).toEqual(["a", "c", "b", "d"]);
  });

  test("does not change the list it was given", () => {
    moveItem(pages, 0, 3);
    expect(pages).toEqual(["a", "b", "c", "d"]);
  });

  test("a move to the same place or out of range changes nothing", () => {
    expect(moveItem(pages, 2, 2)).toEqual(pages);
    expect(moveItem(pages, -1, 2)).toEqual(pages);
    expect(moveItem(pages, 0, 4)).toEqual(pages);
    expect(moveItem([], 0, 0)).toEqual([]);
  });

  test("never loses or repeats an item", () => {
    for (let from = 0; from < pages.length; from += 1) {
      for (let to = 0; to < pages.length; to += 1) {
        expect(moveItem(pages, from, to).sort()).toEqual(pages);
      }
    }
  });
});

test("dropIndex lands on the slot dropped on, inside the list", () => {
  expect(dropIndex(0, 2, 4)).toBe(2);
  expect(dropIndex(3, -1, 4)).toBe(0);
  expect(dropIndex(1, 9, 4)).toBe(3);
  expect(dropIndex(7, 1, 4)).toBe(7);
});

test("sameOrder compares sequences", () => {
  expect(sameOrder(["a", "b"], ["a", "b"])).toBe(true);
  expect(sameOrder(["a", "b"], ["b", "a"])).toBe(false);
  expect(sameOrder(["a"], ["a", "b"])).toBe(false);
});
