import { describe, expect, test } from "vitest";

import { eachLimited } from "../lib/eachLimited";
import { NOTHING_SELECTED, selectAll, selectRange, selectedIds, toggleSelected } from "./selection";

const order = ["a", "b", "c", "d", "e", "f"];
const ids = (selection: { ids: ReadonlySet<string> }) => [...selection.ids].sort();

describe("picking works on the wall", () => {
  test("a tap picks, a second tap lets go, and the last tap is the anchor", () => {
    const one = toggleSelected(NOTHING_SELECTED, order, 2);
    expect(ids(one)).toEqual(["c"]);
    expect(one.anchor).toBe(2);
    const two = toggleSelected(one, order, 4);
    expect(ids(two)).toEqual(["c", "e"]);
    const back = toggleSelected(two, order, 2);
    expect(ids(back)).toEqual(["e"]);
    expect(back.anchor).toBe(2);
    // The earlier selections were not changed in place.
    expect(ids(one)).toEqual(["c"]);
    expect(NOTHING_SELECTED.ids.size).toBe(0);
  });

  test("shift-click picks everything between the anchor and the click, in either direction", () => {
    const anchor = toggleSelected(NOTHING_SELECTED, order, 1);
    const forward = selectRange(anchor, order, 4);
    expect(ids(forward)).toEqual(["b", "c", "d", "e"]);
    expect(forward.anchor).toBe(1);
    const backward = selectRange(toggleSelected(NOTHING_SELECTED, order, 4), order, 2);
    expect(ids(backward)).toEqual(["c", "d", "e"]);
  });

  test("a range adds to what was picked, and the anchor stays for the next range", () => {
    const start = toggleSelected(toggleSelected(NOTHING_SELECTED, order, 5), order, 0);
    const first = selectRange(start, order, 2);
    expect(ids(first)).toEqual(["a", "b", "c", "f"]);
    const second = selectRange(first, order, 1);
    expect(ids(second)).toEqual(["a", "b", "c", "f"]);
    expect(second.anchor).toBe(0);
  });

  test("a range from a work that was just let go still runs from it", () => {
    const released = toggleSelected(toggleSelected(NOTHING_SELECTED, order, 1), order, 1);
    expect(ids(selectRange(released, order, 3))).toEqual(["b", "c", "d"]);
  });

  test("shift-click without an anchor is a plain pick; a place off the wall changes nothing", () => {
    expect(ids(selectRange(NOTHING_SELECTED, order, 3))).toEqual(["d"]);
    const one = toggleSelected(NOTHING_SELECTED, order, 0);
    expect(toggleSelected(one, order, 99)).toBe(one);
    expect(selectRange(one, order, 99)).toBe(one);
    // The wall got shorter under the anchor (a filter, the trash): start again from the click.
    expect(ids(selectRange({ ids: new Set(["a"]), anchor: 9 }, ["a", "b"], 1))).toEqual(["a", "b"]);
  });

  test("select all takes everything shown", () => {
    expect(ids(selectAll(order))).toEqual(order);
    expect(selectAll(order).anchor).toBeNull();
  });

  test("a work shown in several sections is picked everywhere and counted once", () => {
    const grouped = ["a", "b", "a", "c", "b"];
    const picked = toggleSelected(NOTHING_SELECTED, grouped, 2);
    expect(selectedIds(picked, grouped)).toEqual(["a"]);
    // A range over places covers the works at those places.
    expect(selectedIds(selectRange(picked, grouped, 4), grouped)).toEqual(["a", "b", "c"]);
  });

  test("what is counted is what the wall still shows", () => {
    const picked = selectAll(order);
    expect(selectedIds(picked, ["f", "x", "b"])).toEqual(["f", "b"]);
    expect(selectedIds(picked, [])).toEqual([]);
  });
});

describe("many small requests", () => {
  test("all run, a few at a time, and a failure does not stop the rest", async () => {
    let running = 0;
    let most = 0;
    const result = await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      running += 1;
      most = Math.max(most, running);
      await Promise.resolve();
      running -= 1;
      if (item % 3 === 0) throw new Error(`no ${item}`);
    });
    expect(most).toBeLessThanOrEqual(3);
    expect(result.done).toEqual([1, 2, 4, 5, 7]);
    expect(result.failed).toEqual([3, 6]);
    expect(result.error).toBeInstanceOf(Error);
    expect(await eachLimited([], 3, () => Promise.resolve())).toEqual({ done: [], failed: [], error: null });
  });
});
