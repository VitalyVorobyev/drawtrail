/** The page's side of shares: the address the service worker opens the app with, and shares an older version left behind. */
import { LEGACY_SHARE_CACHE, readStashedFiles } from "./shareStash";

export { SHARED_PARAM, sharedOutcome } from "./shareStash";

let line: Promise<unknown> = Promise.resolve();

/**
 * Hands the shared pictures an older version of the app put aside in Cache Storage, if any, to
 * `keep`, and empties that stash only once `keep` says they are safe elsewhere (in the outbox, on
 * the device). Callers are served one after the other, so files are handed out once. Does nothing
 * where the browser has no cache storage (plain http, tests) or it fails.
 */
export function moveLegacySharedFiles(keep: (files: File[]) => Promise<boolean>): Promise<void> {
  const turn = line.then(async () => {
    if (typeof caches === "undefined") return;
    try {
      // Opening would create the cache; a device that never received a share needs none.
      if (!(await caches.has(LEGACY_SHARE_CACHE))) return;
      const files = await readStashedFiles(await caches.open(LEGACY_SHARE_CACHE));
      if (files.length === 0 || (await keep(files))) await caches.delete(LEGACY_SHARE_CACHE);
    } catch {
      // Left where it is; moved at the next start.
    }
  });
  line = turn;
  return turn;
}
