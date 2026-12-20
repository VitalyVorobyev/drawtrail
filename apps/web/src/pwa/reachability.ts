/**
 * Whether the home server answers. The app's own files open from the device (the service worker),
 * so the app can be on screen while the server is not there: the computer is asleep, the phone is
 * offline, or the service is restarting — or while Cloudflare Access needs a fresh sign-in. Every
 * API call reports here how it went, and the shell shows one calm notice instead of an error per
 * request. No React here.
 */

export type Reachability = "unknown" | "reachable" | "unreachable" | "auth_required";

/** What `fetch` gives when there is no answer at all. */
export const NO_ANSWER = 0;

/** Cloudflare Access login path; bypasses the service worker (swRoutes.ts). */
export const ACCESS_LOGIN_URL = "/cdn-cgi/access/login";

/**
 * No answer, or the answer of a proxy whose server is not there: a reverse proxy answers 502/503/504
 * while the DrawTrail service behind it is down, and Cloudflare Tunnel answers 530 (Error 1033)
 * while the MacBook is asleep. An error from the server itself (404, 409, 500) is an answer: the
 * server is there.
 */
export function isUnreachableStatus(status: number): boolean {
  return status === NO_ANSWER || status === 502 || status === 503 || status === 504 || status === 530;
}

/**
 * The DrawTrail server itself never returns 401; a 401 means an authentication proxy in front of
 * it (Cloudflare Access) needs the person to sign in again.
 */
export function isAuthStatus(status: number): boolean {
  return status === 401;
}

export function nextReachability(status: number): Reachability {
  if (isAuthStatus(status)) return "auth_required";
  return isUnreachableStatus(status) ? "unreachable" : "reachable";
}

/** Seconds to wait before asking again by itself: quickly at first, then every 15 s. */
export function retryDelaySeconds(attempt: number): number {
  return Math.min(15, 2 * 2 ** Math.max(0, attempt));
}

let state: Reachability = "unknown";
const listeners = new Set<() => void>();

export function getReachability(): Reachability {
  return state;
}

export function subscribeReachability(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called for every answer from the API, and with `NO_ANSWER` when there was none. */
export function reportStatus(status: number): void {
  const next = nextReachability(status);
  if (next === state) return;
  state = next;
  for (const listener of listeners) listener();
}

/** For tests: nothing known yet. */
export function resetReachability(): void {
  state = "unknown";
  for (const listener of listeners) listener();
}

/** Asks the server whether it is there, past every cache. Resolves with the answer; the store follows. */
export async function probeServer(): Promise<boolean> {
  try {
    const response = await fetch("/api/health", {
      cache: "no-store",
      // Tells Cloudflare Access to return 401 instead of a 302 login redirect on expired sessions.
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
    });
    reportStatus(response.status);
    return nextReachability(response.status) === "reachable";
  } catch {
    reportStatus(NO_ANSWER);
    return false;
  }
}
