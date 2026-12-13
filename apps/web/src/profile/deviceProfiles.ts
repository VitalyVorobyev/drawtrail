/**
 * What this device remembers about the people of the library: the last list of profiles, so the
 * app opens and the camera works while the studio is out of reach, and whose drawings pictures
 * added on this device are. No React here.
 */
import type { Profile } from "../api/types";
import { DEVICE_ARTIST_KEY, LEGACY_CAPTURE_ARTIST_KEY, PROFILES_CACHE_KEY, readStored, writeStored } from "../lib/storage";

function isProfile(value: unknown): value is Profile {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "display_name" in value &&
    typeof value.display_name === "string" &&
    "kind" in value &&
    (value.kind === "child" || value.kind === "adult")
  );
}

/** The profiles as the server last listed them on this device, or `null` if it never did (or the copy is unreadable). */
export function readCachedProfiles(): Profile[] | null {
  const text = readStored(PROFILES_CACHE_KEY);
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.length === 0 || !value.every(isProfile)) return null;
    return value;
  } catch {
    return null;
  }
}

export function writeCachedProfiles(profiles: readonly Profile[]): void {
  writeStored(PROFILES_CACHE_KEY, JSON.stringify(profiles));
}

/** The artist chosen for this device, as stored (it may no longer exist). */
export function readDeviceArtist(): string | null {
  return readStored(DEVICE_ARTIST_KEY) ?? readStored(LEGACY_CAPTURE_ARTIST_KEY);
}

export function writeDeviceArtist(id: string): void {
  writeStored(DEVICE_ARTIST_KEY, id);
}

/**
 * Whose drawings pictures added on this device are, by default: the one chosen for the device
 * if they still exist, else the first child, else whoever is acting. The same for the camera,
 * for picked files and for shares.
 */
export function deviceArtist(profiles: readonly Pick<Profile, "id" | "kind">[], actingId: string, stored: string | null): string {
  if (stored && profiles.some((profile) => profile.id === stored)) return stored;
  return profiles.find((profile) => profile.kind === "child")?.id ?? actingId;
}
