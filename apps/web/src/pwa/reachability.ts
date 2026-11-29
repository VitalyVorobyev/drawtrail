/**
 * Whether the home server answers. The app's own files open from the device (the service worker),
 * so the app can be on screen while the server is not there: the computer is off, the phone is
 * away from home without Tailscale, or the service is restarting. Every API call reports here how
 * it went, and the shell shows one calm notice instead of an error per request. No React here.
 */

export type Reachability = "unknown" | "reachable" | "unreachable";

/** What `fetch` gives when there is no answer at all. */
export const NO_ANSWER = 0;

/**
 * No answer, or the answer of a proxy whose server is not there: Tailscale Serve keeps answering
 * (502) while the DrawTrail service behind it is down. An error from the server itself (404, 409,
 * 500) is an answer: the server is there.
 */
export function isUnreachableStatus(status: number): boolean {
  return status === NO_ANSWER || status === 502 || status === 503 || status === 504;
}

export function nextReachability(status: number): Reachability {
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
    const response = await fetch("/api/health", { cache: "no-store", headers: { Accept: "application/json" } });
    reportStatus(response.status);
    return !isUnreachableStatus(response.status);
  } catch {
    reportStatus(NO_ANSWER);
    return false;
  }
}
