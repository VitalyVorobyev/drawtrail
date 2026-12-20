import { expect, test } from "vitest";

import { isLoopbackHost, offerLocalCopy } from "./localCopy";

const mac = {
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15",
  maxTouchPoints: 0,
};
const ipad = { ...mac, maxTouchPoints: 5 };
const android = { userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel) Chrome/140.0 Mobile Safari/537.36", maxTouchPoints: 5 };

test("the copy on this Mac is offered on a desktop opened at the studio's address, and only there", () => {
  expect(offerLocalCopy({ hostname: "drawtrail.example.dev", navigator: mac, coarsePointer: false })).toBe(true);
  // Already looking at this machine's own server.
  expect(offerLocalCopy({ hostname: "127.0.0.1", navigator: mac, coarsePointer: false })).toBe(false);
  expect(offerLocalCopy({ hostname: "localhost", navigator: mac, coarsePointer: false })).toBe(false);
  // Phones and tablets have no copy of their own.
  expect(offerLocalCopy({ hostname: "drawtrail.example.dev", navigator: ipad, coarsePointer: true })).toBe(false);
  expect(offerLocalCopy({ hostname: "drawtrail.example.dev", navigator: android, coarsePointer: true })).toBe(false);
  expect(offerLocalCopy({ hostname: "drawtrail.example.dev", navigator: mac, coarsePointer: true })).toBe(false);
});

test("loopback addresses", () => {
  for (const host of ["localhost", "127.0.0.1", "127.1.2.3", "[::1]", "::1"]) expect(isLoopbackHost(host), host).toBe(true);
  for (const host of ["192.168.1.20", "drawtrail.example.dev", "127.example.com"]) expect(isLoopbackHost(host), host).toBe(false);
});
