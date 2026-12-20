import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createQueryClient } from "../../App";
import { t } from "../../messages";
import { artist, renderApp, stubLayoutWidth, stubServer } from "../../test/harness";
import type { FakeServer } from "../../test/harness";
import { GooglePhotosImport } from "./GooglePhotosImport";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GooglePhotosImport", () => {
  test("hides Google Photos section inside ImportSheet when disabled", async () => {
    const restoreWidth = stubLayoutWidth(1000);
    try {
      const server: FakeServer = { profiles: [artist], works: [], tags: [] };
      stubServer(server);
      window.localStorage.setItem("drawtrail.profile", artist.id);
      renderApp("/");
      const addButtons = await screen.findAllByRole("button", { name: t("wall.add") });
      await userEvent.click(addButtons[0]!);
      expect(await screen.findByRole("dialog", { name: t("import.title") })).toBeTruthy();
      expect(screen.queryByText(t("import.google.title"))).toBeNull();
    } finally {
      restoreWidth();
    }
  });

  test("connects, picks photos, polls until done, and disconnects", async () => {
    const user = userEvent.setup();
    let connected = false;
    let pollCount = 0;
    const openSpy = vi.fn();
    vi.stubGlobal("open", openSpy);

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://drawtrail.test");
        const method = init?.method ?? "GET";
        const json = (status: number, body: unknown) =>
          Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

        if (url.pathname === "/api/google-photos/status" && method === "GET") {
          return json(200, { configured: true, connected });
        }
        if (url.pathname === "/api/google-photos/auth/start" && method === "POST") {
          return json(200, { auth_url: "https://accounts.google.com/o/oauth2/v2/auth?state=abc" });
        }
        if (url.pathname === "/api/google-photos/sessions" && method === "POST") {
          return json(201, {
            session_id: "sess-1",
            picker_uri: "https://photospicker.google.com/sess-1",
            poll_interval_ms: 2000,
          });
        }
        if (url.pathname === "/api/google-photos/sessions/sess-1" && method === "GET") {
          pollCount += 1;
          return json(200, {
            session_id: "sess-1",
            state: pollCount >= 1 ? "done" : "waiting",
            total: 2,
            added: 1,
            existed: 1,
            skipped: 0,
            failed: 0,
            error_code: null,
          });
        }
        if (url.pathname === "/api/google-photos/disconnect" && method === "POST") {
          connected = false;
          return json(200, { configured: true, connected: false });
        }
        return json(404, { code: "not_found" });
      }),
    );

    const client = createQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <GooglePhotosImport artistId={artist.id} />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: t("import.google.connect") }));
    expect(await screen.findByRole("link", { name: t("import.google.openAuth") })).toBeTruthy();
    expect(openSpy).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?state=abc", "_blank", "noopener,noreferrer");

    // Simulate user finishing sign-in in the other tab and returning.
    connected = true;
    await client.invalidateQueries({ queryKey: ["google-photos", "status"] });
    rerender(
      <QueryClientProvider client={client}>
        <GooglePhotosImport artistId={artist.id} />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: t("import.google.pick") }));
    expect(await screen.findByRole("link", { name: t("import.google.openPicker") })).toBeTruthy();
    expect(await screen.findByText(t("import.google.done", { added: 1, existed: 1 }), undefined, { timeout: 4000 })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: t("import.google.disconnect") }));
    expect(await screen.findByRole("button", { name: t("import.google.connect") })).toBeTruthy();
  });
});
