import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { setActingProfile } from "../api/client";
import { INSTALL_HINT_KEY, PROFILE_KEY } from "../lib/storage";
import { t } from "../messages";
import { artist, parent, renderApp, replicaLibrary, stubLayoutWidth, stubServer } from "../test/harness";
import type { FakeServer } from "../test/harness";
import { resetToasts } from "../ui/toast";
import { FakeCache, fakeCacheStorage } from "./fakeCache";
import { listenForInstallPrompt } from "./installHint";
import { reportStatus, resetReachability } from "./reachability";
import { SHARE_CACHE, stashFiles } from "./shareStash";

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

/** Puts pictures where the service worker leaves a share, and returns the cache to look into. */
async function shareWaiting(names: string[]): Promise<FakeCache> {
  const cache = new FakeCache();
  await stashFiles(
    cache,
    names.map((name, index) => new File([new Uint8Array([index + 1])], name, { type: "image/jpeg", lastModified: 1_700_000_000_000 })),
    "batch",
  );
  vi.stubGlobal("caches", fakeCacheStorage({ [SHARE_CACHE]: cache }));
  return cache;
}

test("shared pictures land in the import list under whoever is here", async () => {
  actAs(artist.id);
  stubServer(server);
  const cache = await shareWaiting(["IMG_1.jpg", "IMG_2.jpg"]);
  renderApp("/?shared=2");

  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  const rows = within(within(sheet).getByRole("list", { name: t("import.list") })).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining("IMG_1.jpg"), expect.stringContaining("IMG_2.jpg")]);
  // Whose drawings: the acting profile, as for any import.
  expect(within(sheet).getByRole<HTMLInputElement>("radio", { name: artist.display_name }).checked).toBe(true);
  expect(cache.entries.size).toBe(0);
});

test('with nobody chosen on this device, the share waits for the answer to "who\'s here?"', async () => {
  stubServer(server);
  const cache = await shareWaiting(["from-gallery.jpg"]);
  renderApp("/?shared=1");

  expect(await screen.findByRole("heading", { name: t("profile.picker.title") })).toBeTruthy();
  // Nothing was taken or sent while nobody is acting.
  expect(cache.entries.size).toBe(1);
  expect(screen.queryByRole("dialog", { name: t("import.title") })).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${artist.display_name}`) }));
  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  expect(within(sheet).getByText("from-gallery.jpg")).toBeTruthy();
  expect(within(sheet).getByRole<HTMLInputElement>("radio", { name: artist.display_name }).checked).toBe(true);
  expect(cache.entries.size).toBe(0);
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
  await shareWaiting(["IMG_1.jpg"]);
  renderApp("/?shared=1");
  expect(await screen.findByText(t("share.readOnly"))).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: t("import.title") })).toBeNull();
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
