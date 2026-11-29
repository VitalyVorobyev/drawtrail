/**
 * The page's side of the service worker (`src/sw/sw.ts`): registers it, and notices when a newer
 * version of the app has been fetched and is waiting. No React here.
 *
 * The update flow is deliberately the plain one. A new version is downloaded in the background
 * and waits; the shell then shows "a new version is ready" with a Reload button
 * (`applyUpdate`). Nobody has to press it: once the app has been closed, the next launch runs
 * the new version. A running app is never switched under the person's hands, because that could
 * lose a photo that is on its way.
 */

/** A long-open app looks for a new version when it comes back to the front, at most this often. */
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export function shouldCheckForUpdate(lastCheck: number, now: number, interval = UPDATE_CHECK_INTERVAL_MS): boolean {
  return now - lastCheck >= interval;
}

let waiting: ServiceWorker | null = null;
let updateReady = false;
let applying = false;
const listeners = new Set<() => void>();

export function isUpdateReady(): boolean {
  return updateReady;
}

export function subscribeUpdateReady(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function offer(worker: ServiceWorker): void {
  // Without a worker in charge this is the first installation, not an update.
  if (!navigator.serviceWorker.controller) return;
  waiting = worker;
  updateReady = true;
  for (const listener of listeners) listener();
}

function watch(registration: ServiceWorkerRegistration): void {
  if (registration.waiting) offer(registration.waiting);
  registration.addEventListener("updatefound", () => {
    const worker = registration.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed") offer(worker);
    });
  });
}

/** Switches to the waiting version: it takes over, and the page loads again from it. */
export function applyUpdate(): void {
  if (waiting?.state === "installed") {
    applying = true;
    waiting.postMessage({ type: "skip-waiting" });
  } else {
    // Another window already switched; this one only needs to load again.
    window.location.reload();
  }
}

async function start(): Promise<void> {
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // Also fires on the very first visit, when the worker takes the page over: nothing to reload then.
    if (applying) window.location.reload();
  });
  try {
    // `updateViaCache: "none"`: the worker script is never taken from the HTTP cache (the server sends `no-cache` too).
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    watch(registration);
    let lastCheck = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !shouldCheckForUpdate(lastCheck, Date.now())) return;
      lastCheck = Date.now();
      // Fails when the server is out of reach; the next return to the app tries again.
      registration.update().catch(() => {});
    });
  } catch {
    // No worker (plain http on the home network, private mode): the app works as a web page.
  }
}

/**
 * Registers the worker in a built app. Not in development: there is no `sw.js` there, and hot
 * reload must never sit behind a cache.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  if (document.readyState === "complete") void start();
  else window.addEventListener("load", () => void start(), { once: true });
}
