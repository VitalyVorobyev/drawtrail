/** What the tag screens work out, without React: comparing labels, the state of a tag across a selection, order, sections. */
import type { ArtworkSummary, Tag, TagColor } from "../api/types";

export const MAX_TAG_CHARS = 50;
/** Most works one bulk request may name (the server's limit). */
export const BULK_CHUNK = 1000;

/** The palette a tag's colour comes from, in the order it is offered. Keys only: the colours are tokens. */
export const TAG_COLORS: readonly TagColor[] = ["red", "orange", "yellow", "green", "teal", "blue", "violet", "pink"];

/** How tags are compared: case and surrounding space do not make a new tag. */
export function tagKey(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/** A label as it is stored: no space around it, single spaces inside, not longer than a tag may be. */
export function cleanTagLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").slice(0, MAX_TAG_CHARS);
}

/** How many of the selected works carry a tag. */
export type TagState = "all" | "some" | "none";

/** For every tag: whether all, some or none of `works` carry it. */
export function tagStates(works: readonly Pick<ArtworkSummary, "tag_ids">[], tags: readonly Pick<Tag, "id">[]): Map<string, TagState> {
  const counts = new Map<string, number>();
  for (const work of works) for (const id of work.tag_ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  const states = new Map<string, TagState>();
  for (const tag of tags) {
    const count = counts.get(tag.id) ?? 0;
    states.set(tag.id, count === 0 || works.length === 0 ? "none" : count >= works.length ? "all" : "some");
  }
  return states;
}

/**
 * What a tap on a tag's toggle asks for next. A tag that some of the works carry goes round
 * three stops (on all, off all, as it was), so "leave it alone" can always be reached again;
 * any other tag simply flips.
 */
export function nextTagState(original: TagState, current: TagState): TagState {
  if (original === "some") return current === "some" ? "all" : current === "all" ? "none" : "some";
  return current === "all" ? "none" : "all";
}

/** The tags to put on and to take off so that the works go from `original` to `chosen`. */
export function tagChanges(
  original: ReadonlyMap<string, TagState>,
  chosen: ReadonlyMap<string, TagState>,
): { add: string[]; remove: string[] } {
  const add: string[] = [];
  const remove: string[] = [];
  for (const [id, state] of chosen) {
    const before = original.get(id) ?? "none";
    if (state === before) continue;
    if (state === "all") add.push(id);
    else if (state === "none") remove.push(id);
  }
  return { add, remove };
}

export type TagOrder = "name" | "recent" | "size";

/** Tags in the order asked for. By name is the family's alphabet; the other two fall back to it on a tie. */
export function sortTags<T extends Pick<Tag, "label" | "artwork_count" | "last_tagged_at">>(tags: readonly T[], order: TagOrder): T[] {
  const byName = (a: T, b: T) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  const sorted = [...tags];
  if (order === "name") return sorted.sort(byName);
  if (order === "size") return sorted.sort((a, b) => b.artwork_count - a.artwork_count || byName(a, b));
  // Most recently used first; a tag never used on a work that is still on the wall comes last.
  return sorted.sort((a, b) => (b.last_tagged_at ?? "").localeCompare(a.last_tagged_at ?? "") || byName(a, b));
}

/** Known tags worth offering: not taken yet, matching what is typed, most used first. */
export function suggestTags<T extends Pick<Tag, "label" | "artwork_count">>(
  known: readonly T[],
  taken: readonly string[],
  typed: string,
  limit = 8,
): T[] {
  const skip = new Set(taken.map(tagKey));
  const query = tagKey(typed);
  return [...known]
    .filter((tag) => !skip.has(tagKey(tag.label)) && (query === "" || tagKey(tag.label).includes(query)))
    .sort((a, b) => b.artwork_count - a.artwork_count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

export interface TagSection {
  /** Stable among the sections of one wall. */
  key: string;
  /** The tag the section stands for; null for the works without tags. */
  tag: ArtworkSummary["group_tag"];
  works: ArtworkSummary[];
}

/**
 * The sections of a wall grouped by tag. The server sends the rows group after group (a work
 * once under each of its tags, the works without tags last), so a section is a run of rows with
 * the same tag, and a page that ends inside a group simply continues it.
 */
export function tagSections(rows: readonly ArtworkSummary[]): TagSection[] {
  const sections: TagSection[] = [];
  for (const row of rows) {
    const key = row.group_tag?.id ?? "";
    const last = sections.at(-1);
    if (last?.key === key) last.works.push(row);
    else sections.push({ key, tag: row.group_tag, works: [row] });
  }
  return sections;
}

/** `items` cut into pieces of at most `size`. */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const pieces: T[][] = [];
  for (let start = 0; start < items.length; start += size) pieces.push(items.slice(start, start + size));
  return pieces;
}
