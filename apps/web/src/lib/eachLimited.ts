export interface Settled<T> {
  /** The items whose work finished, in the order given. */
  done: T[];
  /** The items whose work failed. */
  failed: T[];
  /** What the first failure was. */
  error: unknown;
}

/**
 * Runs `work` for every item, at most `limit` at a time, and waits for all of them. One failure
 * does not stop the rest: many small requests to a home server should not hinge on a single one.
 */
export async function eachLimited<T>(items: readonly T[], limit: number, work: (item: T) => Promise<unknown>): Promise<Settled<T>> {
  const ok: boolean[] = [];
  let error: unknown = null;
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index] as T;
      try {
        await work(item);
        ok[index] = true;
      } catch (cause) {
        ok[index] = false;
        error ??= cause;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return { done: items.filter((_, index) => ok[index] === true), failed: items.filter((_, index) => ok[index] !== true), error };
}
