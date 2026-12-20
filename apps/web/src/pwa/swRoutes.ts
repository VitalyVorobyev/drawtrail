/**
 * What the service worker does with a request. Kept apart from the worker so it can be tested:
 * the rule that matters is what it leaves alone.
 *
 * - `share`: a share from another app: its pictures go into the outbox (see shareStash.ts).
 * - `shell`: opening the app at any of its addresses: answered with the stored `index.html`, so
 *   the app opens at once and can say for itself when the server is out of reach.
 * - `precache`: a file of the app's build, stored when this version was installed.
 * - `network`: everything else goes to the server untouched. The API and the media are never
 *   stored by the worker: the server is the source of truth, and HTTP caching already covers
 *   the immutable media. Uploads waiting in the outbox are sent by the page, not the worker.
 */
import { SHARE_TARGET_PATH } from "./shareStash";

export type SwRoute = "share" | "shell" | "precache" | "network";

export interface RequestFacts {
  method: string;
  /** `Request.mode`: `navigate` when the browser is opening a page. */
  mode: string;
  url: URL;
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** Cloudflare-managed paths (Access login, callback, logout) must always hit the network. */
export function isCloudflarePath(pathname: string): boolean {
  return pathname === "/cdn-cgi" || pathname.startsWith("/cdn-cgi/");
}

export function routeRequest(request: RequestFacts, origin: string, precached: ReadonlySet<string>): SwRoute {
  const { method, mode, url } = request;
  if (url.origin !== origin) return "network";
  if (method === "POST" && url.pathname === SHARE_TARGET_PATH) return "share";
  if (method !== "GET") return "network";
  // Includes links that download from the API, such as the export.
  if (isApiPath(url.pathname)) return "network";
  // Cloudflare Access login/callback/logout navigations must never return the cached shell.
  if (isCloudflarePath(url.pathname)) return "network";
  if (precached.has(url.pathname)) return "precache";
  // A file that is not part of this build (an asset of a newer one, a typo) is the server's to answer.
  if (mode === "navigate") return "shell";
  return "network";
}

/** The caches of other versions of the app shell: everything of ours but the current one. */
export function staleShellCaches(names: readonly string[], prefix: string, current: string): string[] {
  return names.filter((name) => name.startsWith(prefix) && name !== current);
}
