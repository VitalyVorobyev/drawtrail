/**
 * Which works on the wall are picked, for doing one thing to many. Pure: the wall passes the
 * IDs it shows, in order, and the place that was tapped.
 *
 * A wall grouped by tag shows a work once under each of its tags. It is picked by its ID, so
 * picking it in one place picks it everywhere.
 */
export interface Selection {
  ids: ReadonlySet<string>;
  /** Where the last single pick happened: the fixed end of a range. */
  anchor: number | null;
}

export const NOTHING_SELECTED: Selection = { ids: new Set(), anchor: null };

/** Picks the work at `index`, or lets go of it when it was picked. It becomes the anchor either way. */
export function toggleSelected(selection: Selection, order: readonly string[], index: number): Selection {
  const id = order[index];
  if (id === undefined) return selection;
  const ids = new Set(selection.ids);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return { ids, anchor: index };
}

/**
 * Shift-click: picks everything from the anchor to `index`, both included, and keeps what was
 * picked before. The anchor stays, so a second shift-click stretches or shrinks from the same place.
 * Without an anchor it is a plain pick.
 */
export function selectRange(selection: Selection, order: readonly string[], index: number): Selection {
  const anchor = selection.anchor;
  if (anchor === null || anchor >= order.length) return toggleSelected(selection, order, index);
  if (order[index] === undefined) return selection;
  const ids = new Set(selection.ids);
  for (const id of order.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) ids.add(id);
  return { ids, anchor };
}

/** Everything the wall shows. */
export function selectAll(order: readonly string[]): Selection {
  return { ids: new Set(order), anchor: null };
}

/** The picked IDs that are (still) among `order`, each once, in wall order. */
export function selectedIds(selection: Selection, order: readonly string[]): string[] {
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const id of order) {
    if (!selection.ids.has(id) || seen.has(id)) continue;
    seen.add(id);
    picked.push(id);
  }
  return picked;
}
