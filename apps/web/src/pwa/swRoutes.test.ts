import { expect, test } from "vitest";

import { routeRequest, staleShellCaches } from "./swRoutes";

const ORIGIN = "https://drawtrail.example.dev";
const PRECACHED = new Set(["/index.html", "/assets/index-abc123.js", "/manifest.webmanifest", "/icon-192.png"]);

function route(path: string, { method = "GET", mode = "cors", origin = ORIGIN } = {}) {
  return routeRequest({ method, mode, url: new URL(path, origin) }, ORIGIN, PRECACHED);
}

test("opening the app at any of its addresses is answered with the stored shell", () => {
  for (const path of ["/", "/works/0190a000", "/trash", "/?do=capture", "/?shared=2", "/tags"]) {
    expect(route(path, { mode: "navigate" }), path).toBe("shell");
  }
});

test("the build's own files come from the store, whatever asks for them", () => {
  expect(route("/assets/index-abc123.js", { mode: "no-cors" })).toBe("precache");
  expect(route("/icon-192.png?v=2")).toBe("precache");
  expect(route("/index.html", { mode: "navigate" })).toBe("precache");
});

test("the API and the media are never answered by the worker", () => {
  for (const path of ["/api/health", "/api/artworks?limit=200", "/api/media/abc/original", "/api/media/abc/thumb", "/api"]) {
    expect(route(path), path).toBe("network");
  }
  // A link that downloads from the API is a navigation too; it must reach the server.
  expect(route("/api/export?profile=p1", { mode: "navigate" })).toBe("network");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    expect(route("/api/artworks", { method }), method).toBe("network");
  }
});

test("Cloudflare Access paths are never answered by the worker", () => {
  for (const path of ["/cdn-cgi", "/cdn-cgi/access/login", "/cdn-cgi/access/authorized", "/cdn-cgi/access/logout"]) {
    expect(route(path, { mode: "navigate" }), path).toBe("network");
    expect(route(path), path).toBe("network");
  }
});

test("a file that is not part of this build goes to the server", () => {
  expect(route("/assets/index-newer999.js", { mode: "no-cors" })).toBe("network");
  expect(route("/sw.js")).toBe("network");
});

test("a share from another app is taken by the worker, and only that POST", () => {
  expect(route("/share-target", { method: "POST", mode: "navigate" })).toBe("share");
  expect(route("/share-target", { method: "GET", mode: "navigate" })).toBe("shell");
  expect(route("/elsewhere", { method: "POST", mode: "navigate" })).toBe("network");
});

test("other sites are none of the worker's business", () => {
  expect(routeRequest({ method: "GET", mode: "navigate", url: new URL("https://example.com/") }, ORIGIN, PRECACHED)).toBe("network");
});

test("an update removes the shells of other versions and nothing else", () => {
  const names = ["drawtrail-shell-old1", "drawtrail-shell-new2", "drawtrail-shared-v1", "someone-else"];
  expect(staleShellCaches(names, "drawtrail-shell-", "drawtrail-shell-new2")).toEqual(["drawtrail-shell-old1"]);
});
