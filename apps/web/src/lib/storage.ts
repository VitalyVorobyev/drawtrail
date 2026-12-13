/**
 * Small preferences kept in this browser: who is acting, whose drawings this device adds, the
 * chosen look, whether the install hint was closed, and the last list of profiles (so the app
 * opens while the studio is asleep). Storage can be unavailable (private mode, blocked site
 * data); the app works without it.
 */

export const PROFILE_KEY = "drawtrail.profile";
export const THEME_KEY = "drawtrail.theme";
export const PANEL_KEY = "drawtrail.panel";
/** Whether "More about this drawing" is open in the details panel on this device. */
export const MORE_KEY = "drawtrail.detailsMore";
/** Before the device setting: whoever the last photo was taken for. Read once as the setting's first value. */
export const LEGACY_CAPTURE_ARTIST_KEY = "drawtrail.captureArtist";
export const DEVICE_ARTIST_KEY = "drawtrail.deviceArtist";
export const PROFILES_CACHE_KEY = "drawtrail.profiles";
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
