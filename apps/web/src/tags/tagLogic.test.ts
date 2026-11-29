import { describe, expect, test } from "vitest";

import { tag, work } from "../test/harness";
import { chunks, cleanTagLabel, nextTagState, sortTags, tagChanges, tagKey, tagSections, tagStates } from "./tagLogic";
import type { TagState } from "./tagLogic";
import { tagOrderFromSearch, wallForTag } from "./TagsPage";

describe("labels", () => {
  test("case and space around or doubled inside do not make a new tag", () => {
    expect(tagKey("  Sea   Monster ")).toBe("sea monster");
    expect(tagKey("ДРАКОН")).toBe(tagKey("дракон"));
    expect(cleanTagLabel("  Sea   Monster ")).toBe("Sea Monster");
    expect(cleanTagLabel("x".repeat(80))).toHaveLength(50);
  });
});

describe("a tag across the selected works", () => {
  const tags = [tag("t-all", "all"), tag("t-some", "some"), tag("t-none", "none")];
  const works = [
    work("a", { tag_ids: ["t-all", "t-some"] }),
    work("b", { tag_ids: ["t-all"] }),
    work("c", { tag_ids: ["t-all", "t-other"] }),
  ];

  test("is on all, on some or on none of them", () => {
    expect([...tagStates(works, tags)]).toEqual([
      ["t-all", "all"],
      ["t-some", "some"],
      ["t-none", "none"],
    ]);
  });

  test("with one work there is no in-between, and with none everything is off", () => {
    expect([...tagStates(works.slice(0, 1), tags).values()]).toEqual(["all", "all", "none"]);
    expect([...tagStates([], tags).values()]).toEqual(["none", "none", "none"]);
  });

  test("a tap flips a tag that was on all or on none", () => {
    expect(nextTagState("all", "all")).toBe("none");
    expect(nextTagState("all", "none")).toBe("all");
    expect(nextTagState("none", "none")).toBe("all");
    expect(nextTagState("none", "all")).toBe("none");
  });

  test("a tag that was on some goes: all, none, and back to as it was", () => {
    const stops: TagState[] = [];
    let state: TagState = "some";
    for (let tap = 0; tap < 4; tap += 1) {
      state = nextTagState("some", state);
      stops.push(state);
    }
    expect(stops).toEqual(["all", "none", "some", "all"]);
  });

  test("only real changes are sent: a tag left as it was is neither added nor removed", () => {
    const original = tagStates(works, tags);
    expect(tagChanges(original, new Map())).toEqual({ add: [], remove: [] });
    const chosen = new Map<string, TagState>([
      ["t-all", "none"],
      ["t-some", "all"],
      ["t-none", "none"],
    ]);
    expect(tagChanges(original, chosen)).toEqual({ add: ["t-some"], remove: ["t-all"] });
    // Tapped round to where it started.
    expect(tagChanges(original, new Map<string, TagState>([["t-some", "some"]]))).toEqual({ add: [], remove: [] });
    expect(tagChanges(original, new Map<string, TagState>([["t-some", "none"]]))).toEqual({ add: [], remove: ["t-some"] });
  });
});

describe("the order of tags", () => {
  const tags = [
    tag("1", "school", { artwork_count: 3, last_tagged_at: "2026-03-01T10:00:00.000Z" }),
    tag("2", "Comics", { artwork_count: 12, last_tagged_at: "2026-01-01T10:00:00.000Z" }),
    tag("3", "ёж", { artwork_count: 3, last_tagged_at: null }),
    tag("4", "dragon", { artwork_count: 0, last_tagged_at: "2026-04-01T10:00:00.000Z" }),
  ];
  const labels = (order: Parameters<typeof sortTags>[1]) => sortTags(tags, order).map((item) => item.label);

  test("by name ignores case; by size and by use fall back to the name", () => {
    expect(labels("name")).toEqual(["Comics", "dragon", "school", "ёж"]);
    expect(labels("size")).toEqual(["Comics", "school", "ёж", "dragon"]);
    expect(labels("recent")).toEqual(["dragon", "school", "Comics", "ёж"]);
    // The list given is left as it was.
    expect(tags[0]?.label).toBe("school");
  });

  test("the order lives in the address, by name unless it says otherwise", () => {
    expect(tagOrderFromSearch(new URLSearchParams(""))).toBe("name");
    expect(tagOrderFromSearch(new URLSearchParams("by=size"))).toBe("size");
    expect(tagOrderFromSearch(new URLSearchParams("by=nonsense"))).toBe("name");
  });

  test("a tag's card leads to the wall narrowed to it", () => {
    expect(wallForTag("sea monster & co")).toBe("/?tag=sea+monster+%26+co");
  });
});

describe("sections of a grouped wall", () => {
  const under = (id: string, label: string | null) =>
    work(id, { group_tag: label === null ? null : { id: `t-${label}`, label, color: null } });

  test("a run of rows with the same tag is a section; a work can be in several", () => {
    const sections = tagSections([under("a", "x"), under("b", "x"), under("a", "y"), under("c", null), under("d", null)]);
    expect(sections.map((section) => [section.tag?.label ?? null, section.works.map((item) => item.id)])).toEqual([
      ["x", ["a", "b"]],
      ["y", ["a"]],
      [null, ["c", "d"]],
    ]);
    expect(tagSections([])).toEqual([]);
  });
});

test("a long list is cut into pieces the server accepts", () => {
  expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  expect(chunks([], 2)).toEqual([]);
});
