/** The app on a device whose studio is asleep: it opens from what it kept, takes photos into the outbox, and sends them when the studio answers. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { setActingProfile } from "../api/client";
import { DEVICE_ARTIST_KEY, PROFILE_KEY } from "../lib/storage";
import { t } from "../messages";
import { writeCachedProfiles } from "../profile/deviceProfiles";
import { resetReachability } from "../pwa/reachability";
import { artist, detailOf, parent, renderApp, replicaLibrary, stubLayoutWidth, stubServer, stubUploads, work } from "../test/harness";
import type { FakeServer } from "../test/harness";
import { resetToasts } from "../ui/toast";
import { MemoryOutboxStore } from "./outboxStore";

const sibling = { ...artist, id: "profile-sibling", display_name: "Generated Sibling" };

let server: FakeServer;
let restoreWidth: () => void;

beforeEach(() => {
  server = { profiles: [parent, artist, sibling], works: [] };
  window.localStorage.clear();
  setActingProfile(null);
  resetReachability();
  restoreWidth = stubLayoutWidth(900);
});

afterEach(() => {
  happyDom().setURL("http://localhost:3000/");
  vi.unstubAllGlobals();
  restoreWidth();
  resetToasts();
});

function actAs(id: string) {
  window.localStorage.setItem(PROFILE_KEY, id);
  setActingProfile(id);
}

function studioAsleep() {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

/** happy-dom's own controls: the page's address. */
function happyDom(): { setURL: (url: string) => void } {
  return (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;
}

const photo = (name: string) => new File([name], name, { type: "image/jpeg" });

describe("a device that has been set up once", () => {
  test("opens from its own copy of the profiles while the studio is asleep, and a photo waits in the outbox until it answers", async () => {
    actAs(parent.id);
    writeCachedProfiles(server.profiles);
    studioAsleep();
    const uploads = stubUploads();
    const outbox = new MemoryOutboxStore(true);
    renderApp("/", outbox);

    // The app, not the "can't reach" screen: the shell with whoever is acting.
    expect(await screen.findByText(t("offline.banner"), {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText(t("offline.banner.hint"), { exact: false })).toBeTruthy();
    // The wall cannot show; it says what still works instead of a spinner.
    expect(screen.getByRole("heading", { name: t("wall.offline.title") })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: t("profile.loadFailed") })).toBeNull();

    await userEvent.upload(screen.getByLabelText(t("capture.button"), { selector: "input" }), photo("drawing.jpg"));
    const review = await screen.findByRole("dialog", { name: t("capture.title") });
    expect(await within(review).findByText(t("capture.status.held"))).toBeTruthy();
    await waitFor(() => expect(outbox.records.size).toBe(1));
    expect(uploads).toHaveLength(0);
    await userEvent.click(within(review).getByRole("button", { name: t("capture.done") }));

    // The quiet line in the shell, and its list.
    await userEvent.click(await screen.findByRole("button", { name: t("outbox.indicator", { count: 1 }) }));
    const list = await screen.findByRole("dialog", { name: t("outbox.title") });
    expect(within(list).getByText("drawing.jpg")).toBeTruthy();
    expect(within(list).getByText(t("outbox.status.unreachable"))).toBeTruthy();
    await userEvent.click(
      within(list)
        .getAllByRole("button", { name: t("common.close") })
        .at(-1) as HTMLElement,
    );

    // The studio wakes up.
    stubServer(server);
    await userEvent.click(screen.getByRole("button", { name: t("common.retry") }));
    await waitFor(() => expect(uploads).toHaveLength(1));
    // Whose drawing: this device's artist, by default the first child, not the grown-up who took it.
    expect(uploads[0]?.fields).toEqual({ artist_id: artist.id, on_duplicate: "skip" });
    expect(uploads[0]?.headers["X-Drawtrail-Profile"]).toBe(parent.id);
    uploads[0]?.respond(201, detailOf(work("w-new")));
    await waitFor(() => expect(outbox.records.size).toBe(0));
    await waitFor(() => expect(screen.queryByRole("button", { name: t("outbox.indicator", { count: 1 }) })).toBeNull());
  });

  test("a refused picture stays in the list until it is removed, and removing asks first", async () => {
    actAs(parent.id);
    stubServer(server);
    const uploads = stubUploads();
    renderApp();
    await screen.findByRole("heading", { name: t("wall.empty.title") });
    await userEvent.upload(screen.getByLabelText(t("capture.button"), { selector: "input" }), photo("notes.jpg"));
    await waitFor(() => expect(uploads).toHaveLength(1));
    uploads[0]?.respond(415, { code: "unsupported_media_type" });
    const review = await screen.findByRole("dialog", { name: t("capture.title") });
    expect(await within(review).findByText(new RegExp(t("capture.status.failed")))).toBeTruthy();
    // Done closes it for good: the refused photo waits in the list, not in a review that keeps coming back.
    await userEvent.click(within(review).getByRole("button", { name: t("capture.done") }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: t("capture.title") })).toBeNull());

    await userEvent.click(await screen.findByRole("button", { name: new RegExp(t("outbox.indicator", { count: 1 })) }));
    const list = await screen.findByRole("dialog", { name: t("outbox.title") });
    await userEvent.click(within(list).getByRole("button", { name: `${t("outbox.remove")}: notes.jpg` }));
    expect(within(list).getByText(t("outbox.remove.confirm", { name: "notes.jpg" }))).toBeTruthy();
    await userEvent.click(within(list).getByRole("button", { name: t("outbox.remove") }));
    await waitFor(() => expect(within(list).queryByText("notes.jpg")).toBeNull());
  });
});

describe("a device that has never reached the studio", () => {
  test("says it cannot reach the studio, and on a desktop offers the copy on this Mac", async () => {
    // Opened at the studio's address (not this machine's loopback, where the copy itself is).
    happyDom().setURL("https://drawtrail.example.dev/");
    studioAsleep();
    renderApp();
    expect(await screen.findByRole("heading", { name: t("profile.loadFailed") }, { timeout: 4000 })).toBeTruthy();
    const link = screen.getByRole("link", { name: t("offline.localCopy") });
    expect(link.getAttribute("href")).toBe("http://127.0.0.1:4780");
  });

  test("offers no copy on a phone", async () => {
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (Linux; Android 16; Pixel) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36",
      maxTouchPoints: 5,
    });
    studioAsleep();
    renderApp();
    expect(await screen.findByRole("heading", { name: t("profile.loadFailed") }, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByRole("link", { name: t("offline.localCopy") })).toBeNull();
  });
});

describe("whose drawing", () => {
  test("capture and import both start from this device's artist; the chips change it once", async () => {
    actAs(parent.id);
    window.localStorage.setItem(DEVICE_ARTIST_KEY, sibling.id);
    stubServer(server);
    const uploads = stubUploads();
    renderApp();
    await screen.findByRole("heading", { name: t("wall.empty.title") });

    await userEvent.upload(screen.getByLabelText(t("capture.button"), { selector: "input" }), photo("one.jpg"));
    const review = await screen.findByRole("dialog", { name: t("capture.title") });
    expect(within(review).getByRole<HTMLInputElement>("radio", { name: sibling.display_name }).checked).toBe(true);
    await waitFor(() => expect(uploads.map((upload) => upload.fields["artist_id"])).toEqual([sibling.id]));
    await userEvent.click(within(review).getByRole("button", { name: t("capture.done") }));

    await userEvent.click(within(screen.getByRole("banner")).getAllByRole("button", { name: t("wall.add") })[0] as HTMLElement);
    const sheet = await screen.findByRole("dialog", { name: t("import.title") });
    expect(within(sheet).getByRole<HTMLInputElement>("radio", { name: sibling.display_name }).checked).toBe(true);
  });
});

describe("the setup page", () => {
  test("sets this device's artist and gives the Shortcut the upload address and that artist's id", async () => {
    actAs(parent.id);
    stubServer(server);
    vi.stubGlobal("navigator", {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1",
      maxTouchPoints: 5,
    });
    renderApp("/setup");
    expect(await screen.findByRole("heading", { name: t("setup.title") })).toBeTruthy();

    const url = screen.getByLabelText<HTMLInputElement>(t("setup.shortcut.url"));
    expect(url.value).toBe(`${window.location.origin}/api/artworks`);
    expect(screen.getByLabelText<HTMLInputElement>(t("setup.shortcut.artist", { name: artist.display_name })).value).toBe(artist.id);
    // Who added the photos: the header the Shortcut sends, with a copy button of its own.
    expect(screen.getByLabelText<HTMLInputElement>(t("setup.shortcut.profile", { name: parent.display_name })).value).toBe(parent.id);
    expect(
      screen.getByRole("button", { name: t("setup.copy", { what: t("setup.shortcut.profile", { name: parent.display_name }) }) }),
    ).toBeTruthy();
    expect(screen.getByText(t("setup.shortcut.noQueue"))).toBeTruthy();
    expect(within(screen.getByRole("region", { name: t("setup.install.title") })).getByText(t("install.ios.add"))).toBeTruthy();

    await userEvent.click(screen.getByRole("radio", { name: sibling.display_name }));
    expect(window.localStorage.getItem(DEVICE_ARTIST_KEY)).toBe(sibling.id);
    expect(screen.getByLabelText<HTMLInputElement>(t("setup.shortcut.artist", { name: sibling.display_name })).value).toBe(sibling.id);
  });

  test("is linked from the profile menu", async () => {
    actAs(parent.id);
    stubServer(server);
    renderApp();
    await screen.findByRole("heading", { name: t("wall.empty.title") });
    await userEvent.click(screen.getByRole("button", { name: new RegExp(t("profile.change")) }));
    await userEvent.click(await screen.findByRole("link", { name: t("setup.open") }));
    expect(await screen.findByRole("heading", { name: t("setup.title") })).toBeTruthy();
  });
});

test("a read-only copy links to the live studio", async () => {
  actAs(parent.id);
  stubServer({ ...server, library: replicaLibrary });
  renderApp();
  const link = await screen.findByRole("link", { name: t("replica.openLive") });
  expect(link.getAttribute("href")).toBe(replicaLibrary.replica?.primary_url);
});

test("when the studio failed to say what it is, sending starts once it does: asked again as the device comes back", async () => {
  actAs(parent.id);
  const inner = stubServer(server);
  let libraryBroken = true;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin);
      if (libraryBroken && url.pathname === "/api/library") {
        return Promise.resolve(
          new Response(JSON.stringify({ code: "internal" }), { status: 500, headers: { "Content-Type": "application/json" } }),
        );
      }
      return inner(input, init);
    }),
  );
  const uploads = stubUploads();
  renderApp();
  await screen.findByRole("heading", { name: t("wall.empty.title") });
  await userEvent.upload(screen.getByLabelText(t("capture.button"), { selector: "input" }), photo("held.jpg"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(uploads).toHaveLength(0);

  libraryBroken = false;
  window.dispatchEvent(new Event("online"));
  await waitFor(() => expect(uploads).toHaveLength(1));
});
