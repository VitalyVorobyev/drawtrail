import { afterEach, describe, expect, test, vi } from "vitest";

import { isMessageKey, t } from "../messages";
import { PROFILE_HEADER, apiGet, apiPost, setActingProfile } from "./client";
import { ApiError, errorFromBody, errorMessage, errorMessageKey } from "./errors";

function respond(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() =>
    Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  setActingProfile(null);
});

describe("error catalogue", () => {
  test("maps a server code to its message", () => {
    expect(errorMessageKey(new ApiError(404, "not_found"))).toBe("error.not_found");
    expect(errorMessage(new ApiError(415, "unsupported_media_type", "file"))).toBe(t("error.unsupported_media_type"));
  });

  test("prefers a message for the code and field together", () => {
    expect(errorMessageKey(new ApiError(400, "invalid_request", "display_name"))).toBe("error.invalid_request.display_name");
    expect(errorMessageKey(new ApiError(400, "invalid_request", "cursor"))).toBe("error.invalid_request");
  });

  test("falls back for unknown codes and for things that are not API errors", () => {
    expect(errorMessageKey(new ApiError(418, "teapot"))).toBe("error.unknown");
    expect(errorMessageKey(new TypeError("nope"))).toBe("error.unknown");
    expect(errorMessageKey(undefined)).toBe("error.unknown");
  });

  test("every code the server sends has a message", () => {
    const serverCodes = [
      "not_found",
      "invalid_request",
      "unknown_profile",
      "payload_too_large",
      "unsupported_media_type",
      "undecodable_image",
      "heic_decoder_unavailable",
      "internal",
    ];
    for (const code of [...serverCodes, "network", "cancelled", "auth_required", "read_only_access"])
      expect(isMessageKey(`error.${code}`)).toBe(true);
  });

  test("reads an error body, and survives a body that is not one", () => {
    expect(errorFromBody(400, { code: "invalid_request", field: "limit" })).toMatchObject({
      status: 400,
      code: "invalid_request",
      field: "limit",
    });
    expect(errorFromBody(404, { code: "not_found" }).field).toBeNull();
    expect(errorFromBody(502, "<html>Bad gateway</html>").code).toBe("unknown");
    expect(errorFromBody(413, null).code).toBe("payload_too_large");
    expect(errorFromBody(401, null).code).toBe("auth_required");
  });
});

describe("api client", () => {
  test("sends the acting profile with every request", async () => {
    const fetchMock = respond(200, []);
    vi.stubGlobal("fetch", fetchMock);
    setActingProfile("profile-1");

    await apiGet("/api/profiles");
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/profiles");
    expect(new Headers(init?.headers).get(PROFILE_HEADER)).toBe("profile-1");
    expect(new Headers(init?.headers).get("X-Requested-With")).toBe("XMLHttpRequest");
  });

  test("leaves the header out when nobody is chosen yet", async () => {
    const fetchMock = respond(200, []);
    vi.stubGlobal("fetch", fetchMock);

    await apiGet("/api/profiles");
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).has(PROFILE_HEADER)).toBe(false);
  });

  test("fills path parameters and the query string", async () => {
    const fetchMock = respond(200, { items: [], next_cursor: null });
    vi.stubGlobal("fetch", fetchMock);

    await apiGet("/api/artworks", { query: { limit: 200, cursor: "a b" } });
    await apiGet("/api/artworks/{id}", { path: { id: "x/y" } });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/artworks?limit=200&cursor=a+b", "/api/artworks/x%2Fy"]);
  });

  test("posts JSON", async () => {
    const fetchMock = respond(201, { id: "p", display_name: "Mika", kind: "child", birth_date: null, created_at: "2026-01-01T00:00:00Z" });
    vi.stubGlobal("fetch", fetchMock);

    const created = await apiPost("/api/profiles", { display_name: "Mika", kind: "child" });
    expect(created.display_name).toBe("Mika");
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ display_name: "Mika", kind: "child" }));
  });

  test("turns an error response into an ApiError with the server's code", async () => {
    vi.stubGlobal("fetch", respond(400, { code: "unknown_profile", field: "artist_id" }));
    await expect(apiGet("/api/profiles")).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      code: "unknown_profile",
      field: "artist_id",
    });
  });

  test("turns a network failure into the `network` code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const error: unknown = await apiGet("/api/profiles").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(errorMessage(error)).toBe(t("error.network"));
  });
});
