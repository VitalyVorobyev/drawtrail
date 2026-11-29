/** The page's access to the pictures the service worker put aside after a share (shareStash.ts). */
import { SHARE_CACHE, takeStashedFiles } from "./shareStash";

export { SHARED_PARAM, sharedOutcome } from "./shareStash";

let line: Promise<unknown> = Promise.resolve();

/**
 * Takes the shared pictures that wait on this device, if any. Callers are served one after the
 * other, so files are handed out once even when two parts of the app ask at the same moment.
 * Resolves with none where the browser has no cache storage (plain http, tests) or it fails.
 */
export function takeSharedFiles(): Promise<File[]> {
  const turn = line.then(async () => {
    if (typeof caches === "undefined") return [];
    try {
      // Opening would create the cache; a device that never received a share needs none.
      if (!(await caches.has(SHARE_CACHE))) return [];
      return await takeStashedFiles(await caches.open(SHARE_CACHE));
    } catch {
      return [];
    }
  });
  line = turn;
  return turn;
}
