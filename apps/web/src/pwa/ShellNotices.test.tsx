import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { setActingProfile } from "../api/client";
import { INSTALL_HINT_KEY, PROFILE_KEY } from "../lib/storage";
import { t } from "../messages";
import { MemoryOutboxStore } from "../outbox/outboxStore";
import { artist, detailOf, parent, renderApp, replicaLibrary, stubLayoutWidth, stubServer, stubUploads, work } from "../test/harness";
import type { FakeServer } from "../test/harness";
import { resetToasts } from "../ui/toast";
import { FakeCache, fakeCacheStorage } from "./fakeCache";
import { listenForInstallPrompt } from "./installHint";
import { reportStatus, resetReachability } from "./reachability";
import { LEGACY_SHARE_CACHE, shareItems, stashFilesLegacy } from "./shareStash";

let server: FakeServer;
let restoreWidth: () => void;

beforeEach(() => {
  server = { profiles: [parent, artist], works: [] };
  window.localStorage.clear();
  setActingProfile(null);
  resetReachability();
  restoreWidth = stubLayoutWidth(900);
  // Uploads leave through XMLHttpRequest; here they simply never finish.
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = { addEventListener: () => {} };
      open = () => {};
      setRequestHeader = () => {};
      addEventListener = () => {};
      send = () => {};
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  restoreWidth();
  resetToasts();
});

function actAs(id: string) {
  window.localStorage.setItem(PROFILE_KEY, id);
  setActingProfile(id);
}

function sharedPicture(name: string, index = 0): File {
  return new File([new Uint8Array([index + 1])], name, { type: "image/jpeg", lastModified: 1_700_000_000_000 });
}

/** Puts pictures into the outbox the way the service worker does after a share. */
async function shareWaiting(names: string[]): Promise<MemoryOutboxStore> {
  const store = new MemoryOutboxStore(true);
  await store.add(shareItems(names.map((name, index) => sharedPicture(name, index))));
  return store;
}

test("shared pictures wait in the outbox, show in the import list and go out as this device's artist", async () => {
  actAs(parent.id);
  stubServer(server);
  const uploads = stubUploads();
  const outbox = await shareWaiting(["IMG_1.jpg", "IMG_2.jpg"]);
  renderApp("/?shared=2", outbox);

  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  const rows = within(within(sheet).getByRole("list", { name: t("import.list") })).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("IMG_1.jpg"), expect.stringContaining("IMG_2.jpg")]);

  // Whose drawings: this device's artist (by default the first child), not the grown-up acting.
  await waitFor(() => expect(uploads).toHaveLength(2));
  expect(uploads.map((upload) => [upload.url, upload.fields, upload.file?.name])).toEqual([
    ["/api/artworks", { artist_id: artist.id, on_duplicate: "skip" }, "IMG_1.jpg"],
    ["/api/artworks", { artist_id: artist.id, on_duplicate: "skip" }, "IMG_2.jpg"],
  ]);
  for (const upload of uploads) upload.respond(201, detailOf(work(`new-${upload.file?.name ?? ""}`)));
  await within(sheet).findByText(t("import.summary.done", { done: 2 }));
  await waitFor(() => expect(outbox.records.size).toBe(0));
});

test('with nobody chosen on this device, the share waits for the answer to "who\'s here?"', async () => {
  stubServer(server);
  const uploads = stubUploads();
  const outbox = await shareWaiting(["from-gallery.jpg"]);
  renderApp("/?shared=1", outbox);

  expect(await screen.findByRole("heading", { name: t("profile.picker.title") })).toBeTruthy();
  // Nothing was sent while nobody is acting.
  expect(uploads).toHaveLength(0);
  expect(outbox.records.size).toBe(1);
  expect(screen.queryByRole("dialog", { name: t("import.title") })).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${artist.display_name}`) }));
  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  expect(within(sheet).getByText("from-gallery.jpg")).toBeTruthy();
  await waitFor(() => expect(uploads.map((upload) => upload.fields["artist_id"])).toEqual([artist.id]));
});

test("pictures an older version left in Cache Storage move into the outbox and go out", async () => {
  actAs(artist.id);
  stubServer(server);
  const uploads = stubUploads();
  const cache = new FakeCache();
  await stashFilesLegacy(cache, [sharedPicture("old-share.jpg")], "batch");
  const storage = fakeCacheStorage({ [LEGACY_SHARE_CACHE]: cache });
  vi.stubGlobal("caches", storage);
  renderApp();
  await waitFor(() => expect(uploads.map((upload) => upload.file?.name)).toEqual(["old-share.jpg"]));
  expect(await storage.has(LEGACY_SHARE_CACHE)).toBe(false);
});

test("old shares stay where they are while this device cannot keep them in the outbox", async () => {
  actAs(artist.id);
  stubServer(server);
  stubUploads();
  const cache = new FakeCache();
  await stashFilesLegacy(cache, [sharedPicture("old-share.jpg")], "batch");
  const storage = fakeCacheStorage({ [LEGACY_SHARE_CACHE]: cache });
  vi.stubGlobal("caches", storage);
  renderApp("/", new MemoryOutboxStore(false));
  await screen.findByRole("heading", { name: t("wall.empty.title") });
  await waitFor(() => expect(screen.getByText(t("outbox.notKept"))).toBeTruthy());
  expect(await storage.has(LEGACY_SHARE_CACHE)).toBe(true);
});

test("a share that did not arrive is said once, and nothing opens", async () => {
  actAs(artist.id);
  stubServer(server);
  renderApp("/?shared=failed");
  expect(await screen.findByText(t("share.failed"))).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: t("import.title") })).toBeNull();
});

test("a read-only copy does not take shared pictures", async () => {
  actAs(artist.id);
  stubServer({ ...server, library: replicaLibrary });
  const uploads = stubUploads();
  const outbox = await shareWaiting(["IMG_1.jpg"]);
  renderApp("/?shared=1", outbox);
  expect(await screen.findByText(t("share.readOnly"))).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: t("import.title") })).toBeNull();
  await waitFor(() => expect(outbox.records.size).toBe(0));
  expect(uploads).toHaveLength(0);
});

test("when the server stops answering, the shell says so and catches up when it is back", async () => {
  actAs(artist.id);
  const fetchMock = stubServer(server);
  renderApp();
  await screen.findByRole("heading", { name: t("wall.empty.title") });
  expect(screen.queryByText(t("offline.banner"))).toBeNull();

  reportStatus(0);
  expect(await screen.findByText(t("offline.banner"))).toBeTruthy();

  const before = fetchMock.mock.calls.length;
  await userEvent.click(screen.getByRole("button", { name: t("common.retry") }));
  await waitFor(() => expect(screen.queryByText(t("offline.banner"))).toBeNull());
  expect(await screen.findByText(t("offline.back"))).toBeTruthy();
  // Everything on screen is fetched again.
  await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before + 1));
});

test("on an iPhone the hint explains the two steps, and stays away once closed", async () => {
  actAs(artist.id);
  stubServer(server);
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1",
    maxTouchPoints: 5,
  });
  listenForInstallPrompt();
  const first = renderApp();
  const hint = await screen.findByRole("complementary", { name: t("install.title") });
  expect(within(hint).getByText(t("install.ios.share"))).toBeTruthy();
  expect(within(hint).getByText(t("install.ios.add"))).toBeTruthy();
  expect(within(hint).queryByRole("button", { name: t("install.action") })).toBeNull();

  await userEvent.click(within(hint).getByRole("button", { name: t("install.dismiss") }));
  expect(screen.queryByRole("complementary", { name: t("install.title") })).toBeNull();
  expect(window.localStorage.getItem(INSTALL_HINT_KEY)).not.toBeNull();

  // The next visit.
  first.unmount();
  listenForInstallPrompt();
  renderApp();
  await screen.findByRole("heading", { name: t("wall.empty.title") });
  expect(screen.queryByRole("complementary", { name: t("install.title") })).toBeNull();
});

test("a desktop browser that offers nothing shows no hint", async () => {
  actAs(artist.id);
  stubServer(server);
  listenForInstallPrompt();
  renderApp();
  await screen.findByRole("heading", { name: t("wall.empty.title") });
  expect(screen.queryByRole("complementary", { name: t("install.title") })).toBeNull();
});

test("the Photograph shortcut lands on one big button for the camera", async () => {
  actAs(artist.id);
  stubServer(server);
  renderApp("/?do=capture");
  const launcher = await screen.findByRole("dialog", { name: t("capture.launch.title") });
  expect(within(launcher).getByRole("button", { name: t("capture.launch.button") })).toBeTruthy();
  await userEvent.click(within(launcher).getByRole("button", { name: t("capture.launch.close") }));
  expect(screen.queryByRole("dialog", { name: t("capture.launch.title") })).toBeNull();
  expect(await screen.findByRole("heading", { name: t("wall.empty.title") })).toBeTruthy();
});

test("when sign-in expires, the shell offers a link to sign back in", async () => {
  actAs(artist.id);
  stubServer(server);
  renderApp();
  await screen.findByRole("heading", { name: t("wall.empty.title") });
  expect(screen.queryByText(t("auth.banner"))).toBeNull();

  reportStatus(401);
  expect(await screen.findByText(t("auth.banner"))).toBeTruthy();
  const link = screen.getByRole("link", { name: t("auth.signIn") });
  expect(link.getAttribute("href")).toBe("/cdn-cgi/access/login");
});
