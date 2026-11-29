/**
 * The "put DrawTrail on your home screen" hint: when to show it and in which form. No React here.
 *
 * Chromium (the artist's Android phone, desktop Chrome and Edge) announces that the app can be
 * installed with a `beforeinstallprompt` event, which can be kept and used for a real Install
 * button. Safari on the iPhone and iPad has no such thing: there the hint explains the two steps
 * in the Share menu. Once dismissed or installed, the hint never comes back on this device.
 */
import { INSTALL_HINT_KEY, readStored, writeStored } from "../lib/storage";

export type Platform = "ios" | "android" | "other";

export interface NavigatorFacts {
  userAgent: string;
  maxTouchPoints?: number;
}

export function detectPlatform(nav: NavigatorFacts): Platform {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return "ios";
  // iPadOS calls itself a Mac; a Mac has no touch screen.
  if (/Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1) return "ios";
  if (/Android/.test(nav.userAgent)) return "android";
  return "other";
}

/** Whether the app runs from the home screen already. `navigator.standalone` is how older iOS says so. */
export function isStandalone(win: Pick<Window, "matchMedia" | "navigator"> = window): boolean {
  const modes = ["standalone", "fullscreen", "minimal-ui"];
  if (modes.some((mode) => win.matchMedia(`(display-mode: ${mode})`).matches)) return true;
  return "standalone" in win.navigator && win.navigator.standalone === true;
}

export type InstallHintMode = "hidden" | "prompt" | "ios";

export interface InstallFacts {
  platform: Platform;
  standalone: boolean;
  /** The hint was closed on this device, or the app was installed from it. */
  dismissed: boolean;
  /** The browser has offered an install prompt that has not been used yet. */
  canPrompt: boolean;
}

export function installHintMode({ platform, standalone, dismissed, canPrompt }: InstallFacts): InstallHintMode {
  if (standalone || dismissed) return "hidden";
  if (canPrompt) return "prompt";
  // Nothing to press on iOS: the hint can only explain.
  return platform === "ios" ? "ios" : "hidden";
}

/** Chromium's install event; not in the standard DOM types. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export interface InstallState {
  canPrompt: boolean;
  dismissed: boolean;
}

let deferred: BeforeInstallPromptEvent | null = null;
let snapshot: InstallState = { canPrompt: false, dismissed: false };
const listeners = new Set<() => void>();

function refresh(): void {
  snapshot = { canPrompt: deferred !== null, dismissed: readStored(INSTALL_HINT_KEY) !== null };
  for (const listener of listeners) listener();
}

export function getInstallState(): InstallState {
  return snapshot;
}

export function subscribeInstallState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Never show the hint on this device again. */
export function dismissInstallHint(): void {
  writeStored(INSTALL_HINT_KEY, "dismissed");
  refresh();
}

/**
 * Starts listening for the browser's install offer. Called once, before the app renders: the
 * event can come early and comes only once per page.
 */
export function listenForInstallPrompt(): void {
  refresh();
  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep the browser's own banner away; the hint offers the button instead.
    event.preventDefault();
    deferred = event as BeforeInstallPromptEvent;
    refresh();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    dismissInstallHint();
  });
}

/** Shows the browser's install dialog. An offer can be used once; declining it closes the hint for good too. */
export async function promptInstall(): Promise<void> {
  const event = deferred;
  if (!event) return;
  deferred = null;
  try {
    await event.prompt();
    await event.userChoice;
  } catch {
    // The browser refused to show it; nothing more to offer.
  }
  dismissInstallHint();
}
