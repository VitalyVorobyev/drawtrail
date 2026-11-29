/** Moving one item of an ordered list: the logic behind dragging and the keyboard alternative. */

/** `items` with the one at `from` moved to position `to`. Out-of-range moves return the list unchanged. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from === to || from < 0 || from >= next.length || to < 0 || to >= next.length) return next;
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(to, 0, item);
  return next;
}

/** Where an item dragged from `from` lands when dropped on the slot of `over`. */
export function dropIndex(from: number, over: number, count: number): number {
  if (from < 0 || from >= count) return from;
  return Math.min(count - 1, Math.max(0, over));
}

/** Whether two orders name the same items in the same sequence. */
export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}
