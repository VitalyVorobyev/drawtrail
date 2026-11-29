import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PROFILE_HEADER, getActingProfile, setActingProfile } from "./api/client";
import { PROFILE_KEY } from "./lib/storage";
import { t } from "./messages";
import { artist, parent, renderApp, stubLayoutWidth, stubServer, work } from "./test/harness";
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

    await userEvent.click(screen.getByRole("button", { name: new RegExp(artist.display_name) }));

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

  test("has the three spaces and marks the current one", async () => {
    stubServer(server);
    renderApp();

    const [nav] = await screen.findAllByRole("navigation", { name: t("nav.label") });
    if (!nav) throw new Error("no navigation");
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([t("nav.studio"), t("nav.worlds"), t("nav.exhibitions")]);
    expect(links.map((link) => link.getAttribute("aria-current"))).toEqual(["page", null, null]);
  });

  test("Worlds and Exhibitions say what will live there", async () => {
    stubServer(server);
    const worlds = renderApp("/worlds");
    expect(await screen.findByRole("heading", { name: t("worlds.empty.title") })).toBeTruthy();
    expect(screen.getByText(t("space.soon"))).toBeTruthy();
    worlds.unmount();

    renderApp("/exhibitions");
    expect(await screen.findByRole("heading", { name: t("exhibitions.empty.title") })).toBeTruthy();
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
