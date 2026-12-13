import { afterEach, expect, test, vi } from "vitest";

import { PROFILE_HEADER, setActingProfile } from "../api/client";
import { patchWork } from "./OutboxProvider";

afterEach(() => {
  vi.unstubAllGlobals();
  setActingProfile(null);
});

test("a work the outbox created is named as whoever added the picture, not whoever is acting when it lands", async () => {
  setActingProfile("someone-else");
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify({ id: "w1" }), { status: 200 })));
  vi.stubGlobal("fetch", fetchMock);
  await patchWork("w1", { title: "Dragon" }, "who-added-it");
  const [url, init] = fetchMock.mock.calls[0] ?? [];
  expect(url).toBe("/api/artworks/w1");
  expect(new Headers(init?.headers).get(PROFILE_HEADER)).toBe("who-added-it");
  expect(init?.body).toBe(JSON.stringify({ title: "Dragon" }));
});
