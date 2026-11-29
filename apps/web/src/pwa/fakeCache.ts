/** For tests: an in-memory stand-in for the browser's cache storage, as far as the share stash uses it. */
import type { StashCache } from "./shareStash";

const ORIGIN = "http://drawtrail.test";

export class FakeCache implements StashCache {
  readonly entries = new Map<string, Response>();

  put = (request: string, response: Response): Promise<void> => {
    this.entries.set(new URL(request, ORIGIN).href, response);
    return Promise.resolve();
  };

  keys = (): Promise<Request[]> => Promise.resolve([...this.entries.keys()].map((url) => new Request(url)));

  // A stored response can be read once; hand out copies, as the real cache does.
  match = (request: Request): Promise<Response | undefined> => Promise.resolve(this.entries.get(request.url)?.clone());

  delete = (request: Request): Promise<boolean> => Promise.resolve(this.entries.delete(request.url));
}

/** A `caches` global holding the given caches by name. */
export function fakeCacheStorage(caches: Record<string, FakeCache>): Pick<CacheStorage, "has" | "open"> {
  return {
    has: (name) => Promise.resolve(name in caches),
    open: (name) => {
      caches[name] ??= new FakeCache();
      return Promise.resolve(caches[name] as unknown as Cache);
    },
  };
}
