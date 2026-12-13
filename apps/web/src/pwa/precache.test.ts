import { expect, test } from "vitest";

import { isPrecached } from "./precache";

test("the app's own files are stored up front", () => {
  for (const url of [
    "/index.html",
    "/assets/index-abc123.js",
    "/assets/ArtworkViewer-9f8e7d.js",
    "/assets/index-abc.css",
    "/icon-192.png",
    "/manifest.webmanifest",
  ]) {
    expect(isPrecached(url), url).toBe(true);
  }
});

test("of the fonts only the Latin range is", () => {
  expect(isPrecached("/assets/onest-latin-wght-normal-Dun_Rd-l.woff2")).toBe(true);
  expect(isPrecached("/assets/bricolage-grotesque-latin-wght-normal-DLoelf7F.woff2")).toBe(true);
});

test("other ranges still load from the server when a page needs them", () => {
  for (const name of [
    "onest-latin-ext-wght-normal-QAhDxQuo",
    "onest-cyrillic-wght-normal-DayYxulF",
    "onest-cyrillic-ext-wght-normal-DOFToQv1",
    "onest-vietnamese-wght-normal-BBxOatbv",
    "onest-symbols-wght-normal-DxQzqQfC",
    "onest-math-wght-normal-Bl4ZGkZl",
    "bricolage-grotesque-latin-ext-wght-normal-CcLUaPy7",
    "bricolage-grotesque-vietnamese-wght-normal-BUzh504Q",
  ]) {
    expect(isPrecached(`/assets/${name}.woff2`), name).toBe(false);
  }
});
