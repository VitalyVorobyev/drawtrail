import { describe, expect, test } from "vitest";

import { audioExtension, canRecord, formatSeconds, pickAudioMime } from "../artwork/recorder";
import { storyRole } from "../artwork/StoryPanel";
import { addTag } from "../artwork/TagInput";
import { ALL_WORKS } from "../api/queries";
import type { WallFilters } from "../api/queries";
import { syncLine } from "../shell/ReplicaBanner";
import { t } from "../messages";
import { artist, parent, replicaLibrary, work } from "../test/harness";
import { filtersFromSearch, isFiltered, searchFromFilters } from "./filters";
import { fileKey, isClutter, looksLikeImage, picturesOf } from "./import/files";
import { suggestTags } from "../tags/tagLogic";
import { splitByKnownDate, wallBlocks } from "./StudioPage";

describe("wall filters in the address", () => {
  test("the plain wall has no query string", () => {
    expect(searchFromFilters(ALL_WORKS)).toBe("");
    expect(filtersFromSearch(new URLSearchParams(""))).toEqual(ALL_WORKS);
  });

  test("every filter round-trips, including several tags with spaces and other scripts", () => {
    const filters: WallFilters = {
      sort: "created",
      favorite: true,
      artist: "profile-1",
      tags: ["морской дракон & co", "comics", "a=b&c"],
      untagged: false,
      group: true,
    };
    const search = searchFromFilters(filters);
    expect(search.startsWith("?")).toBe(true);
    expect(filtersFromSearch(new URLSearchParams(search))).toEqual(filters);
    expect(new URLSearchParams(search).getAll("tag")).toEqual(filters.tags);
  });

  test("tags are read in the order given, each once whatever its case, without empty ones", () => {
    const filters = filtersFromSearch(new URLSearchParams("tag=Dragon&tag=&tag=sea&tag=%20DRAGON%20&tag=sea"));
    expect(filters.tags).toEqual(["Dragon", "sea"]);
    expect(searchFromFilters(filters)).toBe("?tag=Dragon&tag=sea");
  });

  test("a single tag still reads as before", () => {
    expect(filtersFromSearch(new URLSearchParams("sort=made&tag=dragon"))).toEqual({ ...ALL_WORKS, sort: "created", tags: ["dragon"] });
  });

  test("without tags and with a tag cannot both hold: without tags wins", () => {
    const filters = filtersFromSearch(new URLSearchParams("untagged=1&tag=dragon"));
    expect(filters).toEqual({ ...ALL_WORKS, untagged: true });
    expect(searchFromFilters({ ...ALL_WORKS, untagged: true, tags: ["dragon"] })).toBe("?untagged=1");
  });

  test("unknown values fall back to the defaults", () => {
    expect(filtersFromSearch(new URLSearchParams("sort=sideways&fav=yes&tag=&untagged=true&group=artist"))).toEqual(ALL_WORKS);
  });

  test("sorting and grouping are not filters", () => {
    expect(isFiltered({ ...ALL_WORKS, sort: "created", group: true })).toBe(false);
    expect(isFiltered({ ...ALL_WORKS, tags: ["dragon"] })).toBe(true);
    expect(isFiltered({ ...ALL_WORKS, untagged: true })).toBe(true);
  });
});

describe("the wall in blocks", () => {
  const under = (id: string, tag: string | null) =>
    work(id, { group_tag: tag === null ? null : { id: `tag-${tag}`, label: tag, color: tag === "sea" ? "teal" : null } });
  const shape = (blocks: ReturnType<typeof wallBlocks>) =>
    blocks.map((block) => [block.heading?.title ?? null, block.offset, block.works.map((item) => item.id).join("")]);

  test("plain: one block without a heading", () => {
    expect(shape(wallBlocks([work("a"), work("b")], ALL_WORKS))).toEqual([[null, 0, "ab"]]);
    expect(wallBlocks([], ALL_WORKS)).toEqual([]);
  });

  test("grouped by tag: a section per tag in the order sent, a work under each of its tags, the untagged last", () => {
    const rows = [under("a", "dragon"), under("b", "dragon"), under("a", "sea"), under("c", "sea"), under("d", null)];
    const blocks = wallBlocks(rows, { sort: "imported", group: true });
    expect(shape(blocks)).toEqual([
      ["dragon", 0, "ab"],
      ["sea", 2, "ac"],
      [t("wall.untagged.title"), 4, "d"],
    ]);
    expect(blocks[1]?.heading?.tag).toEqual({ id: "tag-sea", label: "sea", color: "teal" });
    expect(blocks[2]?.heading?.tag).toBeNull();
    expect(new Set(blocks.map((block) => block.key)).size).toBe(3);
  });

  test("grouped: a later page that continues a group joins its section", () => {
    const first = [under("a", "dragon"), under("b", "dragon")];
    const more = [under("c", "dragon"), under("d", "sea")];
    expect(shape(wallBlocks([...first, ...more], { sort: "created", group: true }))).toEqual([
      ["dragon", 0, "abc"],
      ["sea", 3, "d"],
    ]);
  });

  test("grouped at 2,000 works over 40 tags: every row lands in a section, positions run on", () => {
    const rows = Array.from({ length: 2000 }, (_, index) => under(`w${index}`, `tag ${String(Math.floor(index / 50)).padStart(2, "0")}`));
    const blocks = wallBlocks(rows, { sort: "imported", group: true });
    expect(blocks).toHaveLength(40);
    expect(blocks.every((block, index) => block.offset === index * 50 && block.works.length === 50)).toBe(true);
  });

  test("by date made: dated works, then the undated ones under their heading", () => {
    const works = [work("a", { created_date: { precision: "year", value: "2025" } }), work("b"), work("c")];
    expect(shape(wallBlocks(works, { sort: "created", group: false }))).toEqual([
      [null, 0, "a"],
      [t("wall.undated.title"), 1, "bc"],
    ]);
  });
});

test("sorted by date made, works without a date form their own group in the order given", () => {
  const works = [
    work("a", { created_date: { precision: "year", value: "2025" } }),
    work("b", { created_date: { precision: "day", value: "2024-01-02" } }),
    work("c"),
    work("d"),
  ];
  const { dated, undated } = splitByKnownDate(works);
  expect(dated.map((item) => item.id)).toEqual(["a", "b"]);
  expect(undated.map((item) => item.id)).toEqual(["c", "d"]);
});

describe("folder import", () => {
  const named = (name: string, type = "", path = "") => {
    const file = new File(["x"], name, { type });
    Object.defineProperty(file, "webkitRelativePath", { value: path });
    return file;
  };

  test("keeps pictures by type or extension and drops clutter", () => {
    expect(looksLikeImage({ name: "a.bin", type: "image/png" })).toBe(true);
    expect(looksLikeImage({ name: "IMG_1.HEIC", type: "" })).toBe(true);
    expect(looksLikeImage({ name: "notes.txt", type: "text/plain" })).toBe(false);
    expect(looksLikeImage({ name: "noextension", type: "" })).toBe(false);
    expect(isClutter(".DS_Store")).toBe(true);
    expect(isClutter("Thumbs.db")).toBe(true);
  });

  test("orders a folder by path with numbers in their natural order", () => {
    const files = [
      named("page10.jpg", "image/jpeg", "book/page10.jpg"),
      named(".DS_Store", "", "book/.DS_Store"),
      named("page2.jpg", "image/jpeg", "book/page2.jpg"),
      named("readme.txt", "text/plain", "book/readme.txt"),
      named("cover.png", "image/png", "a/cover.png"),
    ];
    expect(picturesOf(files).map((file) => file.name)).toEqual(["cover.png", "page2.jpg", "page10.jpg"]);
  });

  test("the same file picked twice has the same key; a changed one does not", () => {
    const a = { name: "a.jpg", size: 10, lastModified: 5 };
    expect(fileKey(a)).toBe(fileKey({ ...a }));
    expect(fileKey(a)).not.toBe(fileKey({ ...a, size: 11 }));
    expect(fileKey(a)).not.toBe(fileKey({ ...a, lastModified: 6 }));
  });
});

describe("recording", () => {
  test("needs a secure page, the microphone API and MediaRecorder", () => {
    const all = { isSecureContext: true, hasMicrophoneApi: true, hasMediaRecorder: true };
    expect(canRecord(all)).toBe(true);
    expect(canRecord({ ...all, isSecureContext: false })).toBe(false);
    expect(canRecord({ ...all, hasMicrophoneApi: false })).toBe(false);
    expect(canRecord({ ...all, hasMediaRecorder: false })).toBe(false);
  });

  test("picks the first format the browser records: WebM in Chrome, MP4 in Safari", () => {
    expect(pickAudioMime(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickAudioMime((mime) => mime === "audio/mp4")).toBe("audio/mp4");
    expect(pickAudioMime(() => false)).toBe("");
  });

  test("names the file by what it holds", () => {
    expect(audioExtension("audio/webm;codecs=opus")).toBe("webm");
    expect(audioExtension("audio/mp4")).toBe("m4a");
    expect(audioExtension("audio/ogg; codecs=opus")).toBe("ogg");
    expect(audioExtension("")).toBe("webm");
  });

  test("shows the time as minutes and seconds", () => {
    expect(formatSeconds(0)).toBe("0:00");
    expect(formatSeconds(75.9)).toBe("1:15");
  });
});

test("the artist tells the story; a grown-up may write it down; other children read", () => {
  const sibling = { ...artist, id: "profile-sibling" };
  expect(storyRole(artist, artist.id)).toBe("artist");
  expect(storyRole(parent, artist.id)).toBe("scribe");
  expect(storyRole(sibling, artist.id)).toBe("reader");
  expect(storyRole(parent, parent.id)).toBe("artist");
});

describe("tags", () => {
  test("adding trims, collapses spaces and ignores repeats in any case", () => {
    expect(addTag(["dragon"], "  sea   monster ")).toEqual(["dragon", "sea monster"]);
    expect(addTag(["dragon"], "Dragon")).toEqual(["dragon"]);
    expect(addTag(["dragon"], "   ")).toEqual(["dragon"]);
  });

  test("suggests known tags not on the work yet, matching what is typed, most used first", () => {
    const known = [
      { label: "robot", artwork_count: 2 },
      { label: "dragon", artwork_count: 9 },
      { label: "Dragonfly", artwork_count: 4 },
      { label: "comic", artwork_count: 4 },
    ];
    const labels = (tags: readonly { label: string }[]) => tags.map((tag) => tag.label);
    expect(labels(suggestTags(known, ["dragon"], ""))).toEqual(["comic", "Dragonfly", "robot"]);
    expect(labels(suggestTags(known, [], "DRAG"))).toEqual(["dragon", "Dragonfly"]);
    expect(labels(suggestTags(known, [], "", 1))).toEqual(["dragon"]);
  });
});

describe("how fresh a copy is", () => {
  const status = replicaLibrary.replica;
  if (!status) throw new Error("fixture has no replica status");

  test("says when it was last equal to the primary", () => {
    // The hour depends on the time zone the test runs in; the day does not.
    expect(syncLine(status)).toMatch(/^Up to date as of 1 Mar, \d\d:\d\d\.$/);
    expect(syncLine({ ...status, last_sync_at: null, last_sync_status: "never" })).toBe(t("replica.never"));
  });

  test("says that a pull is running, with the count when known", () => {
    expect(syncLine({ ...status, in_progress: true, originals_present: 1, originals_expected: 3 })).toBe(
      t("replica.syncing.count", { present: 1, expected: 3 }),
    );
    expect(syncLine({ ...status, in_progress: true, originals_expected: 0 })).toBe(t("replica.syncing"));
  });

  test("a failed pull says why and that the older copy is still shown", () => {
    const failed = syncLine({ ...status, last_sync_status: "failed", last_error: "primary_unreachable" });
    expect(failed).toContain(t("replica.error.primary_unreachable"));
    expect(failed).toContain("1 Mar");
    expect(syncLine({ ...status, last_sync_status: "failed", last_error: "io", last_sync_at: null })).toBe(
      t("replica.failed.never", { reason: t("replica.error.other") }),
    );
  });
});
