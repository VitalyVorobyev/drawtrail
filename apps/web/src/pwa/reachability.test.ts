import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { apiGet } from "../api/client";
import { ApiError } from "../api/errors";
import {
  NO_ANSWER,
  getReachability,
  isUnreachableStatus,
  nextReachability,
  probeServer,
  reportStatus,
  resetReachability,
  retryDelaySeconds,
  subscribeReachability,
} from "./reachability";
import { UPDATE_CHECK_INTERVAL_MS, shouldCheckForUpdate } from "./serviceWorker";

beforeEach(resetReachability);
afterEach(() => vi.unstubAllGlobals());

test("no answer, or a proxy's answer for a server that is not there, means out of reach", () => {
  for (const status of [NO_ANSWER, 502, 503, 504]) expect(isUnreachableStatus(status), String(status)).toBe(true);
  // The server answered, even if with an error: it is there.
  for (const status of [200, 201, 204, 304, 400, 403, 404, 409, 413, 500]) expect(isUnreachableStatus(status), String(status)).toBe(false);
  expect(nextReachability(NO_ANSWER)).toBe("unreachable");
  expect(nextReachability(404)).toBe("reachable");
});

test("retries come quickly at first and settle at a quarter of a minute", () => {
  expect([0, 1, 2, 3, 4, 10].map(retryDelaySeconds)).toEqual([2, 4, 8, 15, 15, 15]);
  expect(retryDelaySeconds(-1)).toBe(2);
});

test("the store follows the reports and tells listeners only about changes", () => {
  const seen: string[] = [];
  const stop = subscribeReachability(() => seen.push(getReachability()));
  expect(getReachability()).toBe("unknown");
  reportStatus(200);
  reportStatus(404);
  reportStatus(NO_ANSWER);
  reportStatus(502);
  reportStatus(200);
  stop();
  reportStatus(NO_ANSWER);
  expect(seen).toEqual(["reachable", "unreachable", "reachable"]);
});

test("every API call reports how it went", async () => {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));
  vi.stubGlobal("fetch", fetchMock);
  await expect(apiGet("/api/profiles")).rejects.toBeInstanceOf(ApiError);
  expect(getReachability()).toBe("unreachable");

  // Tailscale Serve is up, the service behind it is not.
  fetchMock.mockImplementation(() => Promise.resolve(new Response("Bad Gateway", { status: 502 })));
  reportStatus(200);
  await expect(apiGet("/api/profiles")).rejects.toBeInstanceOf(ApiError);
  expect(getReachability()).toBe("unreachable");

  fetchMock.mockImplementation(() => Promise.resolve(new Response("[]", { status: 200 })));
  await apiGet("/api/profiles");
  expect(getReachability()).toBe("reachable");

  // A request the app itself gave up on says nothing about the server.
  fetchMock.mockImplementation(() => Promise.reject(new DOMException("Aborted", "AbortError")));
  await expect(apiGet("/api/profiles")).rejects.toBeInstanceOf(DOMException);
  expect(getReachability()).toBe("reachable");
});

test("asking again goes past every cache and updates the store", async () => {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));
  vi.stubGlobal("fetch", fetchMock);
  expect(await probeServer()).toBe(false);
  expect(getReachability()).toBe("unreachable");
  expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/health");
  expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe("no-store");

  fetchMock.mockImplementation(() => Promise.resolve(new Response('{"status":"ok"}', { status: 200 })));
  expect(await probeServer()).toBe(true);
  expect(getReachability()).toBe("reachable");
});

test("a long-open app looks for a new version when it returns, but not more than every half hour", () => {
  const start = 1_000_000;
  expect(shouldCheckForUpdate(start, start + 60_000)).toBe(false);
  expect(shouldCheckForUpdate(start, start + UPDATE_CHECK_INTERVAL_MS - 1)).toBe(false);
  expect(shouldCheckForUpdate(start, start + UPDATE_CHECK_INTERVAL_MS)).toBe(true);
});
