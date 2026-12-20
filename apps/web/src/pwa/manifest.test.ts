// @vitest-environment node
import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

import indexHtml from "../../index.html?raw";
import manifestText from "../../public/manifest.webmanifest?raw";
import { SHARE_FIELD, SHARE_TARGET_PATH } from "./shareStash";
import { routeRequest } from "./swRoutes";

interface Manifest {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
  shortcuts: { name: string; url: string; icons: { src: string }[] }[];
  share_target: { action: string; method: string; enctype: string; params: { files: { name: string; accept: string[] }[] } };
}

// Read from disk: the test runner does not hand out stylesheets as text.
const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
const manifest = JSON.parse(manifestText) as Manifest;

/** Both values of a `light-dark()` token in tokens.css. */
function token(name: string): { light: string; dark: string } {
  const match = new RegExp(`--${name}:\\s*light-dark\\((#[0-9a-f]{6}),\\s*(#[0-9a-f]{6})\\)`).exec(tokens);
  if (!match?.[1] || !match[2]) throw new Error(`Token --${name} not found`);
  return { light: match[1], dark: match[2] };
}

test("the manifest describes an installable, standalone app at the root", () => {
  expect(manifest.name).toBe("DrawTrail");
  expect(manifest.short_name.length).toBeLessThanOrEqual(12);
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  expect(manifest.scope).toBe("/");
  // What Chromium asks of an installable app: a 192 and a 512 PNG; Android also wants maskable ones.
  for (const purpose of ["any", "maskable"]) {
    for (const size of ["192x192", "512x512"]) {
      expect(
        manifest.icons.some((icon) => icon.purpose === purpose && icon.sizes === size && icon.type === "image/png"),
        `${purpose} ${size}`,
      ).toBe(true);
    }
  }
});

test("the colours outside tokens.css repeat the paper token", () => {
  const paper = token("paper");
  expect(manifest.background_color).toBe(paper.light);
  expect(manifest.theme_color).toBe(paper.light);
  expect(indexHtml).toContain(`<meta name="theme-color" content="${paper.light}" media="(prefers-color-scheme: light)" />`);
  expect(indexHtml).toContain(`<meta name="theme-color" content="${paper.dark}" media="(prefers-color-scheme: dark)" />`);
});

test("the page links what a phone needs to install it", () => {
  expect(indexHtml).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />');
  expect(indexHtml).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
  expect(indexHtml).toContain("viewport-fit=cover");
  expect(indexHtml).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
});

test("the share target is the request the service worker takes", () => {
  const share = manifest.share_target;
  expect(share.method).toBe("POST");
  expect(share.enctype).toBe("multipart/form-data");
  expect(share.action).toBe(SHARE_TARGET_PATH);
  expect(share.params.files.map((entry) => entry.name)).toEqual([SHARE_FIELD]);
  expect(share.params.files[0]?.accept).toContain("image/*");
  const origin = "https://drawtrail.example.dev";
  expect(routeRequest({ method: share.method, mode: "navigate", url: new URL(share.action, origin) }, origin, new Set())).toBe("share");
});

test("the shortcuts open the app itself: the camera's way in, and the Studio", () => {
  expect(manifest.shortcuts.map((shortcut) => shortcut.url)).toEqual(["/?do=capture", "/"]);
  for (const shortcut of manifest.shortcuts) expect(shortcut.icons.length).toBeGreaterThan(0);
});
