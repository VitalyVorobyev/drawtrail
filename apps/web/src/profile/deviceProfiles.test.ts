import { beforeEach, expect, test } from "vitest";

import { DEVICE_ARTIST_KEY, LEGACY_CAPTURE_ARTIST_KEY, PROFILES_CACHE_KEY } from "../lib/storage";
import { artist, parent } from "../test/harness";
import { deviceArtist, readCachedProfiles, readDeviceArtist, writeCachedProfiles, writeDeviceArtist } from "./deviceProfiles";

beforeEach(() => window.localStorage.clear());

const mika = { id: "mika", kind: "child" } as const;
const noa = { id: "noa", kind: "child" } as const;
const sam = { id: "sam", kind: "adult" } as const;

test("whose drawings a device adds: its chosen artist, else the first child, else whoever is acting", () => {
  expect(deviceArtist([sam, mika, noa], "sam", "noa")).toBe("noa");
  expect(deviceArtist([sam, mika, noa], "sam", null)).toBe("mika");
  expect(deviceArtist([sam, mika, noa], "noa", null)).toBe("mika");
  expect(deviceArtist([sam, mika], "sam", "gone")).toBe("mika");
  expect(deviceArtist([sam], "sam", null)).toBe("sam");
});

test("the setting is kept on the device, and starts from whoever the camera last took photos for", () => {
  expect(readDeviceArtist()).toBeNull();
  window.localStorage.setItem(LEGACY_CAPTURE_ARTIST_KEY, "noa");
  expect(readDeviceArtist()).toBe("noa");
  writeDeviceArtist("mika");
  expect(window.localStorage.getItem(DEVICE_ARTIST_KEY)).toBe("mika");
  expect(readDeviceArtist()).toBe("mika");
});

test("the profiles are kept as the server listed them; a broken copy counts as none", () => {
  expect(readCachedProfiles()).toBeNull();
  writeCachedProfiles([parent, artist]);
  expect(readCachedProfiles()).toEqual([parent, artist]);
  for (const broken of ["not json", "[]", '[{"id":1}]', '{"id":"x"}']) {
    window.localStorage.setItem(PROFILES_CACHE_KEY, broken);
    expect(readCachedProfiles(), broken).toBeNull();
  }
});
