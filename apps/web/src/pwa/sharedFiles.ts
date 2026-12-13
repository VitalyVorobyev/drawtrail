/** The page's side of shares: the address the service worker opens the app with, and shares an older version left behind. */
import { LEGACY_SHARE_CACHE, takeStashedFiles } from "./shareStash";

export { SHARED_PARAM, sharedOutcome } from "./shareStash";

let line: Promise<unknown> = Promise.resolve();

/**
 * Takes the shared pictures an older version of the app put aside in Cache Storage, if any, so
 * they can go into the outbox. Callers are served one after the other, so files are handed out
 * once. Resolves with none where the browser has no cache storage (plain http, tests) or it fails.
 */
export function takeLegacySharedFiles(): Promise<File[]> {
  const turn = line.then(async () => {
    if (typeof caches === "undefined") return [];
    try {
      // Opening would create the cache; a device that never received a share needs none.
      if (!(await caches.has(LEGACY_SHARE_CACHE))) return [];
      const files = await takeStashedFiles(await caches.open(LEGACY_SHARE_CACHE));
      await caches.delete(LEGACY_SHARE_CACHE);
      return files;
    } catch {
      return [];
    }
  });
  line = turn;
  return turn;
}
