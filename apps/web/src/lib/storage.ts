/**
 * Small preferences kept in this browser: who is acting, the chosen look, and whether the
 * install hint was closed. Storage can be
 * unavailable (private mode, blocked site data); the app works without it.
 */

export const PROFILE_KEY = "drawtrail.profile";
export const THEME_KEY = "drawtrail.theme";
export const PANEL_KEY = "drawtrail.panel";
export const CAPTURE_ARTIST_KEY = "drawtrail.captureArtist";
export const INSTALL_HINT_KEY = "drawtrail.installHint";

export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Not remembered; nothing else depends on it.
  }
}
