import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PROFILE_HEADER, getActingProfile, setActingProfile } from "./api/client";
import { PANEL_KEY, PROFILE_KEY } from "./lib/storage";
import { t } from "./messages";
import { artist, parent, renderApp, replicaLibrary, stubLayoutWidth, stubServer, work } from "./test/harness";
import type { FakeServer } from "./test/harness";
import { resetToasts } from "./ui/toast";

let server: FakeServer;
let restoreWidth: () => void;

beforeEach(() => {
  server = { profiles: [parent, artist], works: [] };
  window.localStorage.clear();
  setActingProfile(null);
  restoreWidth = stubLayoutWidth(900);
});

afterEach(() => {
  vi.unstubAllGlobals();
  restoreWidth();
  resetToasts();
});

/** The requests made so far, as plain text: address and JSON body. */
function requests(mock: ReturnType<typeof stubServer>): { url: string; method: string; body: string }[] {
  return mock.mock.calls.map(([input, init]) => ({
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    method: init?.method ?? "GET",
    body: typeof init?.body === "string" ? init.body : "",
  }));
}

function actAs(profileId: string) {
  window.localStorage.setItem(PROFILE_KEY, profileId);
  setActingProfile(profileId);
}

describe("profile picker", () => {
  test("asks who is here before showing the studio, and remembers the answer", async () => {
    stubServer(server);
    renderApp();

    expect(await screen.findByRole("heading", { name: t("profile.picker.title") })).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${artist.display_name}`) }));

    expect(await screen.findByRole("heading", { name: t("wall.empty.title") })).toBeTruthy();
    expect(window.localStorage.getItem(PROFILE_KEY)).toBe(artist.id);
    expect(getActingProfile()).toBe(artist.id);
  });

  test("a remembered profile that no longer exists is asked for again", async () => {
    actAs("profile-gone");
    stubServer(server);
    renderApp();
    expect(await screen.findByRole("heading", { name: t("profile.picker.title") })).toBeTruthy();
  });

  test("adds someone new and continues as them", async () => {
    const fetchMock = stubServer(server);
    renderApp();

    await userEvent.click(await screen.findByRole("button", { name: t("profile.picker.add") }));
    await userEvent.click(screen.getByRole("button", { name: t("profile.new.create") }));
    expect(screen.getByRole("alert").textContent).toBe(t("profile.new.nameRequired"));

    await userEvent.type(screen.getByLabelText(t("profile.new.name")), "Noa");
    await userEvent.click(screen.getByRole("button", { name: t("profile.new.create") }));

    expect(await screen.findByRole("heading", { name: t("wall.empty.title") })).toBeTruthy();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[1]?.body).toBe(JSON.stringify({ display_name: "Noa", kind: "child" }));
    expect(getActingProfile()).toBe(server.profiles.at(-1)?.id);
  });

  test("says so when the server cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    renderApp();
    expect(await screen.findByRole("heading", { name: t("profile.loadFailed") }, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("common.retry") })).toBeTruthy();
  });
});

describe("shell", () => {
  beforeEach(() => actAs(artist.id));

  test("is the Studio with its tags and nothing else: two places, the wall marked as where you are", async () => {
    stubServer(server);
    renderApp();

    await screen.findByRole("heading", { name: t("wall.empty.title") });
    expect(screen.getByRole("link", { name: t("app.name") }).getAttribute("href")).toBe("/");
    const places = within(screen.getByRole("navigation", { name: t("nav.label") })).getAllByRole("link");
    expect(places.map((place) => [place.textContent, place.getAttribute("href"), place.getAttribute("aria-current")])).toEqual([
      [t("nav.studio"), "/", "page"],
      [t("nav.tags"), "/tags", null],
    ]);
  });

  test("an address that is not part of the Studio leads back to the wall", async () => {
    stubServer(server);
    for (const address of ["/worlds", "/exhibitions", "/no/such/place"]) {
      const app = renderApp(address);
      expect(await screen.findByRole("heading", { name: t("wall.empty.title") })).toBeTruthy();
      app.unmount();
    }
  });

  test("the acting profile goes out with API requests", async () => {
    const fetchMock = stubServer(server);
    renderApp();
    await screen.findByRole("heading", { name: t("wall.empty.title") });
    const wallRequest = fetchMock.mock.calls.find(([url]) => typeof url === "string" && url.startsWith("/api/artworks"));
    expect(new Headers(wallRequest?.[1]?.headers).get(PROFILE_HEADER)).toBe(artist.id);
  });

  test("switches the look and remembers it", async () => {
    stubServer(server);
    renderApp();
    await userEvent.click(await screen.findByRole("button", { name: t("theme.toDark") }));
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    await userEvent.click(screen.getByRole("button", { name: t("theme.toLight") }));
    expect(document.documentElement.dataset["theme"]).toBe("light");
  });
});

describe("the wall", () => {
  beforeEach(() => actAs(artist.id));

  test("an empty wall invites the first import", async () => {
    stubServer(server);
    renderApp();
    await screen.findByRole("heading", { name: t("wall.empty.title") });
    await userEvent.click(within(screen.getByRole("main")).getByRole("button", { name: t("wall.empty.action") }));

    const sheet = await screen.findByRole("dialog", { name: t("import.title") });
    const chosen = within(sheet).getByRole("radio", { name: artist.display_name });
    expect((chosen as HTMLInputElement).checked).toBe(true);
    expect(within(sheet).getByRole("button", { name: t("import.choose") })).toBeTruthy();
  });

  test("shows every work as a link to its own address, sized before images load", async () => {
    server.works = [
      work("w3", { title: "Dragon over the harbour", created_date: { precision: "month", value: "2024-07" } }),
      work("w2"),
      work("w1", { cover: null }),
    ];
    stubServer(server);
    renderApp();

    const wall = await screen.findByRole("list", { name: t("wall.label") });
    const links = within(wall).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/works/w3", "/works/w2", "/works/w1"]);
    expect(links[0]?.getAttribute("aria-label")).toBe("Dragon over the harbour, July 2024");
    expect(links[1]?.getAttribute("aria-label")).toBe(`${t("wall.tile.untitled")}, ${t("date.unknown")}`);

    // Laid out from the known pixel sizes: every tile has a place and a size without any image having loaded.
    for (const item of within(wall).getAllByRole("listitem")) {
      expect(parseFloat(item.style.width)).toBeGreaterThan(0);
      expect(parseFloat(item.style.height)).toBeGreaterThan(0);
    }
    expect(Number(wall.style.height.replace("px", ""))).toBeGreaterThan(0);
  });

  test("a work without a usable picture still gets a tile", async () => {
    server.works = [work("w2", { cover: null }), work("w1", { cover: { ...work("x").cover!, width: null, height: null } })];
    stubServer(server);
    renderApp();

    const wall = await screen.findByRole("list", { name: t("wall.label") });
    expect(within(wall).getAllByText(t("wall.tile.noPreview"))).toHaveLength(2);
    expect(within(wall).queryAllByRole("img")).toHaveLength(0);
  });

  test("only the rows near the screen are in the document", async () => {
    server.works = Array.from({ length: 600 }, (_, index) => work(`w${index}`));
    stubServer(server);
    renderApp();

    const wall = await screen.findByRole("list", { name: t("wall.label") });
    const rendered = within(wall).getAllByRole("listitem").length;
    expect(Number(wall.dataset["rows"])).toBeGreaterThan(100);
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(200);
  });
});

describe("the viewer", () => {
  beforeEach(() => actAs(artist.id));

  test("opens at the work's own address with its title, artist and date, and steps to its neighbours", async () => {
    server.works = [
      work("w3"),
      work("w2", { title: "Dragon over the harbour", created_date: { precision: "year", value: "2023" } }),
      work("w1"),
    ];
    stubServer(server);
    renderApp("/works/w2");

    const viewer = await screen.findByRole("dialog", { name: "Dragon over the harbour" });
    expect(within(viewer).getByText(t("viewer.by", { name: artist.display_name }))).toBeTruthy();
    expect(within(viewer).getByText("2023")).toBeTruthy();

    await userEvent.click(within(viewer).getByRole("button", { name: t("viewer.next") }));
    const next = await screen.findByRole("dialog", { name: t("viewer.untitled") });
    expect(within(next).getByText(t("date.unknown"))).toBeTruthy();
    expect(within(next).getByRole<HTMLButtonElement>("button", { name: t("viewer.next") }).disabled).toBe(true);

    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await screen.findByRole("dialog", { name: t("viewer.untitled") });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: t("viewer.previous") }).disabled).toBe(true);
  });

  test("says so when the address points at nothing", async () => {
    server.works = [work("w1")];
    stubServer(server);
    renderApp("/works/missing");
    expect(await screen.findByText(t("viewer.notFound.title"))).toBeTruthy();
  });

  test("a work whose file cannot be drawn gets an explanation, not a blank screen", async () => {
    server.works = [work("w1", { cover: null })];
    stubServer(server);
    renderApp("/works/w1");
    expect(await screen.findByText(t("viewer.noImage.title"))).toBeTruthy();
  });
});

describe("the artwork page", () => {
  beforeEach(() => actAs(artist.id));

  test("opens the details, saves a new title when the field is left, and shows it on the stage", async () => {
    server.works = [work("a")];
    const fetchMock = stubServer(server);
    // Start with the details hidden, as on a phone, whatever width the test window claims.
    window.localStorage.setItem(PANEL_KEY, "closed");
    renderApp("/works/a");

    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: t("viewer.showDetails") }));
    const title = await within(dialog).findByLabelText(t("details.title"));
    await userEvent.type(title, "Night market");
    await userEvent.tab();

    await within(dialog).findByRole("heading", { name: "Night market" });
    const patch = requests(fetchMock).find((request) => request.method === "PATCH");
    expect(patch?.url).toBe("/api/artworks/a");
    expect(patch?.body).toBe('{"title":"Night market"}');
  });

  test("keeps the wall's filters in each work's address, so stepping follows the filtered wall", async () => {
    server.works = [work("a"), work("b")];
    const fetchMock = stubServer(server);
    renderApp("/?sort=made&tag=dragon");

    const wall = await screen.findByRole("list", { name: t("wall.undated.title") });
    expect(within(wall).getAllByRole("link")[0]?.getAttribute("href")).toBe("/works/a?sort=made&tag=dragon");
    expect(screen.getByRole("heading", { name: t("wall.undated.title") })).toBeTruthy();
    const asked = requests(fetchMock)
      .map((request) => request.url)
      .find((url) => url.startsWith("/api/artworks?"));
    expect(asked).toContain("sort=created");
    expect(asked).toContain("tag=dragon");
  });

  test("a filter that matches nothing says so and offers the whole wall", async () => {
    stubServer(server);
    renderApp("/?fav=1");
    expect(await screen.findByRole("heading", { name: t("filters.empty.title") })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("filters.clear") })).toBeTruthy();
  });
});

describe("a read-only copy", () => {
  beforeEach(() => actAs(artist.id));

  test("says so on the wall and offers no way to add drawings", async () => {
    server.works = [work("a")];
    server.library = replicaLibrary;
    stubServer(server);
    renderApp("/");

    expect(await screen.findByText(t("replica.title"))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("replica.syncNow") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("wall.add") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("capture.button") })).toBeNull();
  });

  test("shows a work with every field switched off", async () => {
    server.works = [work("a", { title: "Dragon" })];
    server.library = replicaLibrary;
    stubServer(server);
    window.localStorage.setItem(PANEL_KEY, "closed");
    renderApp("/works/a");

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(t("replica.title"))).toBeTruthy();
    await userEvent.click(await within(dialog).findByRole("button", { name: t("viewer.showDetails") }));
    // The whole panel is one disabled fieldset, which switches off every field inside it.
    const title = await within(dialog).findByLabelText(t("details.title"));
    expect(title.closest("fieldset")?.disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: t("trash.move") })).toBeNull();
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: t("favorite.add") }).disabled).toBe(true);
  });
});

describe("the trash", () => {
  test("a child is told that emptying needs a grown-up", async () => {
    actAs(artist.id);
    server.trash = [work("gone", { title: "Old sketch", trashed_at: "2026-02-05T10:00:00Z" })];
    stubServer(server);
    renderApp("/trash");

    expect(await screen.findByText("Old sketch")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: t("trash.empty") }));
    expect(await screen.findByText(t("trash.empty.adultOnly"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("trash.empty.confirm") })).toBeNull();
  });

  test("a grown-up with a PIN is asked for it, and a wrong PIN deletes nothing", async () => {
    actAs(parent.id);
    server.profiles = [{ ...parent, has_pin: true }, artist];
    server.trash = [work("gone", { trashed_at: "2026-02-05T10:00:00Z" })];
    server.pin = "2468";
    const fetchMock = stubServer(server);
    renderApp("/trash");

    await userEvent.click(await screen.findByRole("button", { name: t("trash.empty") }));
    const pad = await screen.findByLabelText(t("pin.ask.current", { name: parent.display_name }));
    await userEvent.type(pad, "1111{Enter}");
    expect(await screen.findByText(t("pin.problem.incorrect"))).toBeTruthy();
    expect(server.trash).toHaveLength(1);

    await userEvent.type(await screen.findByLabelText(t("pin.ask.current", { name: parent.display_name })), "2468{Enter}");
    expect(await screen.findByText(t("trash.emptied", { count: 1 }))).toBeTruthy();
    expect(server.trash).toHaveLength(0);
    const bodies = requests(fetchMock)
      .filter((request) => request.url === "/api/trash/empty")
      .map((request) => request.body);
    expect(bodies).toEqual(['{"pin":"1111"}', '{"pin":"2468"}']);
  });
});

describe("switching profiles", () => {
  test("a grown-up with a PIN is asked for it before the switch", async () => {
    actAs(artist.id);
    server.profiles = [{ ...parent, has_pin: true }, artist];
    server.pin = "2468";
    stubServer(server);
    renderApp("/");

    await userEvent.click(await screen.findByRole("button", { name: new RegExp(t("profile.change")) }));
    await userEvent.click(await screen.findByRole("button", { name: new RegExp(`^${parent.display_name}`) }));
    await userEvent.type(await screen.findByLabelText(t("pin.ask.switch", { name: parent.display_name })), "0000{Enter}");
    expect(await screen.findByText(t("pin.problem.incorrect"))).toBeTruthy();
    expect(getActingProfile()).toBe(artist.id);

    await userEvent.type(await screen.findByLabelText(t("pin.ask.switch", { name: parent.display_name })), "2468{Enter}");
    await screen.findByRole("button", { name: new RegExp(t("profile.acting", { name: parent.display_name })) });
    expect(getActingProfile()).toBe(parent.id);
  });
});
