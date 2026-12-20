/** The tag flows through the whole app, against the in-memory server: select, tag in bulk, filter, group, manage. */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { setActingProfile } from "../api/client";
import type { BulkTags } from "../api/types";
import { PROFILE_KEY } from "../lib/storage";
import { t } from "../messages";
import { artist, parent, renderApp, replicaLibrary, stubLayoutWidth, stubServer, tag, work } from "../test/harness";
import { LONG_PRESS_MS } from "../studio/useLongPress";
import type { FakeServer } from "../test/harness";
import { resetToasts } from "../ui/toast";

let server: FakeServer;
let restoreWidth: () => void;

beforeEach(() => {
  server = {
    profiles: [parent, artist],
    works: [
      work("a", { title: "Ada", tag_ids: ["t-dragon", "t-sea"] }),
      work("b", { title: "Bo", tag_ids: ["t-dragon"] }),
      work("c", { title: "Cy" }),
      work("d", { title: "Di" }),
    ],
    tags: [tag("t-dragon", "Dragon", { color: "teal" }), tag("t-sea", "sea"), tag("t-old", "old")],
  };
  window.localStorage.setItem(PROFILE_KEY, artist.id);
  setActingProfile(artist.id);
  restoreWidth = stubLayoutWidth(900);
});

afterEach(() => {
  vi.unstubAllGlobals();
  restoreWidth();
  resetToasts();
  window.localStorage.clear();
});

function urlOf(input: Parameters<typeof fetch>[0]): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function sent(mock: ReturnType<typeof stubServer>, method: string, path: string): unknown[] {
  return mock.mock.calls
    .filter(([input, init]) => (init?.method ?? "GET") === method && urlOf(input).startsWith(path))
    .map(([, init]) => (typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null));
}

const tile = (title: string) => new RegExp(`^${title},`);
/** A tag's card on the Tags page, by what it says: the label and how many drawings. */
const card = (label: string, count: number) => new RegExp(`^${label}\\s*${t("tagspage.count", { count })}$`);

describe("select mode on the wall", () => {
  test("Select turns drawings into toggles; Shift picks a range; the bar counts", async () => {
    stubServer(server);
    renderApp();
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: t("select.start") }));
    const bar = screen.getByRole("toolbar", { name: t("select.bar") });
    expect(within(bar).getByText(t("select.hint"))).toBeTruthy();
    // No drawing is a link now: a tap must not open it.
    expect(within(screen.getByRole("list", { name: t("wall.label") })).queryAllByRole("link")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: tile("Ada") }));
    expect(screen.getByRole("button", { name: tile("Ada") }).getAttribute("aria-pressed")).toBe("true");
    expect(within(bar).getByText(t("select.count", { count: 1 }))).toBeTruthy();

    await user.keyboard("{Shift>}");
    await user.click(screen.getByRole("button", { name: tile("Cy") }));
    await user.keyboard("{/Shift}");
    expect(within(bar).getByText(t("select.count", { count: 3 }))).toBeTruthy();
    expect(screen.getByRole("button", { name: tile("Bo") }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: tile("Di") }).getAttribute("aria-pressed")).toBe("false");

    await user.click(within(bar).getAllByRole("button", { name: t("select.all") })[0] as HTMLElement);
    expect(within(bar).getByText(t("select.count", { count: 4 }))).toBeTruthy();

    // Escape leaves select mode, and the drawings are links again.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("toolbar", { name: t("select.bar") })).toBeNull();
    expect(screen.getAllByRole("link", { name: tile("Ada") })).toHaveLength(1);
  });

  test("the keyboard picks too: Space on a drawing, Shift+Space for the range", async () => {
    stubServer(server);
    renderApp();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("select.start") }));

    screen.getByRole("button", { name: tile("Bo") }).focus();
    await user.keyboard(" ");
    screen.getByRole("button", { name: tile("Di") }).focus();
    await user.keyboard("{Shift>} {/Shift}");
    expect(within(screen.getByRole("toolbar")).getByText(t("select.count", { count: 3 }))).toBeTruthy();
  });

  test("Tag… shows each tag as on all, on some or on none, and sends only what changed", async () => {
    const fetchMock = stubServer(server);
    renderApp();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("select.start") }));
    await user.click(screen.getByRole("button", { name: tile("Ada") }));
    await user.click(screen.getByRole("button", { name: tile("Bo") }));
    await user.click(screen.getByRole("button", { name: t("select.tag") }));

    const sheet = await screen.findByRole("dialog", { name: t("tagsheet.title") });
    const box = (name: string) => within(sheet).getByRole("checkbox", { name: new RegExp(`^${name}`) });
    expect(box("Dragon").getAttribute("aria-checked")).toBe("true");
    expect(box("sea").getAttribute("aria-checked")).toBe("mixed");
    expect(box("old").getAttribute("aria-checked")).toBe("false");
    // Nothing changed yet, so there is nothing to apply.
    expect(
      within(sheet)
        .getByRole("button", { name: t("tagsheet.apply") })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.click(box("Dragon")); // on all -> off
    await user.click(box("sea")); // on some -> on all
    await user.click(box("old")); // off -> on all
    await user.click(box("old")); // and off again: no change after all
    expect(box("Dragon").getAttribute("aria-checked")).toBe("false");
    expect(box("sea").getAttribute("aria-checked")).toBe("true");

    // A new tag, typed and made with Enter.
    await user.type(within(sheet).getByLabelText(t("tagsheet.search")), "  Night   city{Enter}");
    expect(box("Night city").getAttribute("aria-checked")).toBe("true");

    await user.click(within(sheet).getByRole("button", { name: t("tagsheet.apply") }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: t("tagsheet.title") })).toBeNull());

    const [body] = sent(fetchMock, "POST", "/api/tags/bulk") as BulkTags[];
    expect(body).toEqual({ artwork_ids: ["a", "b"], add: ["Night city", "sea"], remove: ["Dragon"] });
    expect(await screen.findByText(t("tagsheet.applied", { count: 2 }))).toBeTruthy();
    expect(server.works.find((item) => item.id === "b")?.tag_ids).toEqual(["tag-4", "t-sea"]);
    // Still selecting, with the same drawings picked, for the next thing to do with them.
    expect(within(screen.getByRole("toolbar")).getByText(t("select.count", { count: 2 }))).toBeTruthy();
  });

  test("a tag left on 'some' is not touched, and going round returns to it", async () => {
    const fetchMock = stubServer(server);
    renderApp();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("select.start") }));
    await user.click(screen.getByRole("button", { name: tile("Ada") }));
    await user.click(screen.getByRole("button", { name: tile("Cy") }));
    await user.click(screen.getByRole("button", { name: t("select.tag") }));
    const sheet = await screen.findByRole("dialog", { name: t("tagsheet.title") });
    const sea = within(sheet).getByRole("checkbox", { name: /^sea/ });
    expect(sea.getAttribute("aria-checked")).toBe("mixed");
    await user.click(sea);
    await user.click(sea);
    await user.click(sea);
    expect(sea.getAttribute("aria-checked")).toBe("mixed");
    await user.click(within(sheet).getByRole("checkbox", { name: /^old/ }));
    await user.click(within(sheet).getByRole("button", { name: t("tagsheet.apply") }));
    await waitFor(() => expect(sent(fetchMock, "POST", "/api/tags/bulk")).toHaveLength(1));
    expect(sent(fetchMock, "POST", "/api/tags/bulk")[0]).toEqual({ artwork_ids: ["a", "c"], add: ["old"], remove: [] });
  });

  test("a long press with a finger starts select mode with that drawing picked, and the lifting finger does not undo it", async () => {
    stubServer(server);
    renderApp();
    const link = await screen.findByRole("link", { name: tile("Bo") });
    const finger = { pointerType: "touch", isPrimary: true, clientX: 50, clientY: 50, bubbles: true };

    // A short touch that moves is a scroll: nothing happens.
    fireEvent.pointerDown(link, finger);
    fireEvent.pointerMove(link, { ...finger, clientY: 90 });
    await new Promise((resolve) => setTimeout(resolve, LONG_PRESS_MS + 100));
    expect(screen.queryByRole("toolbar")).toBeNull();

    fireEvent.pointerDown(link, finger);
    const bar = await screen.findByRole("toolbar", { name: t("select.bar") }, { timeout: LONG_PRESS_MS + 1000 });
    expect(within(bar).getByText(t("select.count", { count: 1 }))).toBeTruthy();
    // The finger lifts over the button that took the link's place; the browser reports a tap.
    const button = screen.getByRole("button", { name: tile("Bo") });
    fireEvent.pointerUp(button, finger);
    fireEvent.click(button);
    expect(within(bar).getByText(t("select.count", { count: 1 }))).toBeTruthy();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    // The next tap is a real one again.
    fireEvent.pointerDown(button, finger);
    fireEvent.pointerUp(button, finger);
    fireEvent.click(button);
    expect(within(bar).getByText(t("select.hint"))).toBeTruthy();
  });

  test("a mouse held down on a drawing does not start select mode", async () => {
    stubServer(server);
    renderApp();
    const link = await screen.findByRole("link", { name: tile("Bo") });
    fireEvent.pointerDown(link, { pointerType: "mouse", isPrimary: true, clientX: 50, clientY: 50, bubbles: true });
    await new Promise((resolve) => setTimeout(resolve, LONG_PRESS_MS + 100));
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  test("the picked drawings go to the trash together, and Undo brings them back", async () => {
    const fetchMock = stubServer(server);
    renderApp();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("select.start") }));
    await user.click(screen.getByRole("button", { name: tile("Bo") }));
    await user.click(screen.getByRole("button", { name: tile("Di") }));
    await user.click(screen.getByRole("button", { name: t("select.trash") }));

    expect(await screen.findByText(t("select.trashed", { count: 2 }))).toBeTruthy();
    expect(server.works.map((item) => item.id)).toEqual(["a", "c"]);
    expect(screen.queryByRole("toolbar", { name: t("select.bar") })).toBeNull();
    await waitFor(() => expect(screen.queryByRole("link", { name: tile("Bo") })).toBeNull());

    await user.click(screen.getByRole("button", { name: t("common.undo") }));
    expect(await screen.findByText(t("select.restored", { count: 2 }))).toBeTruthy();
    expect(sent(fetchMock, "POST", "/api/artworks/")).toHaveLength(2);
    expect(await screen.findByRole("link", { name: tile("Bo") })).toBeTruthy();
  });
});

describe("the filter bar", () => {
  test("several tags narrow the wall together, each with its own way out, all in the address", async () => {
    const fetchMock = stubServer(server);
    renderApp("/?tag=dragon");
    const user = userEvent.setup();

    const wall = await screen.findByRole("list", { name: t("wall.label") });
    await waitFor(() => expect(within(wall).getAllByRole("link")).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: t("filters.activeCount", { count: 1 }) }));
    const sheet = await screen.findByRole("dialog", { name: t("filters.sheet.title") });
    await user.click(within(sheet).getByRole("button", { name: t("filters.tag.option", { tag: "sea", count: 1 }) }));
    await user.click(within(sheet).getByRole("button", { name: t("filters.sheet.done") }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: t("wall.label") })).getAllByRole("link")).toHaveLength(1));
    const asked = fetchMock.mock.calls.map(([input]) => urlOf(input)).filter((url) => url.startsWith("/api/artworks?"));
    expect(asked.at(-1)).toContain("tag=dragon&tag=sea");
    // The work's address carries both tags, so stepping follows the narrowed wall.
    expect(screen.getByRole("link", { name: tile("Ada") }).getAttribute("href")).toBe("/works/a?tag=dragon&tag=sea");

    const chips = screen.getByRole("list", { name: t("filters.tags.current") });
    expect(within(chips).getAllByRole("listitem")).toHaveLength(2);
    await user.click(within(chips).getByRole("button", { name: t("filters.tag.clear", { tag: "dragon" }) }));
    await waitFor(() =>
      expect(within(screen.getByRole("list", { name: t("filters.tags.current") })).getAllByRole("listitem")).toHaveLength(1),
    );

    // "Without tags" replaces the tag filters.
    await user.click(screen.getByRole("button", { name: t("filters.activeCount", { count: 1 }) }));
    const sheet2 = await screen.findByRole("dialog", { name: t("filters.sheet.title") });
    await user.click(within(sheet2).getByRole("button", { name: t("filters.untagged") }));
    await user.click(within(sheet2).getByRole("button", { name: t("filters.sheet.done") }));
    await waitFor(() => expect(screen.queryByRole("list", { name: t("filters.tags.current") })).toBeNull());
    await waitFor(() => expect(screen.getAllByRole("link", { name: /^(Cy|Di),/ })).toHaveLength(2));
    expect(screen.queryByRole("link", { name: tile("Ada") })).toBeNull();
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input)).at(-1)).toContain("untagged=true");
    // Removing the untagged chip clears it in one tap.
    await user.click(screen.getByRole("button", { name: t("filters.untagged.clear") }));
    await waitFor(() => expect(screen.queryByRole("button", { name: t("filters.untagged.clear") })).toBeNull());
  });

  test("bar has no horizontal scroll and supports one-tap sort toggle and artist chip clearing", async () => {
    stubServer(server);
    renderApp();
    const user = userEvent.setup();

    const group = await screen.findByRole("group", { name: t("filters.label") });
    expect(group.querySelector(".overflow-x-auto")).toBeNull();

    // One-tap sort toggle switches between imported and created.
    const sortBtn = screen.getByRole("button", { name: t("filters.sort.toggle", { current: t("filters.sort.imported") }) });
    await user.click(sortBtn);
    expect(screen.getByRole("button", { name: t("filters.sort.toggle", { current: t("filters.sort.created") }) })).toBeTruthy();

    // Pick an artist in the sheet and clear from the chip underneath.
    await user.click(screen.getByRole("button", { name: t("filters.open") }));
    const sheet = await screen.findByRole("dialog", { name: t("filters.sheet.title") });
    await user.click(within(sheet).getByRole("button", { name: parent.display_name }));
    await user.click(within(sheet).getByRole("button", { name: t("filters.sheet.done") }));
    expect(screen.getByRole("button", { name: t("filters.activeCount", { count: 1 }) })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: t("filters.artist.clear", { name: parent.display_name }) }));
    await waitFor(() => expect(screen.getByRole("button", { name: t("filters.open") })).toBeTruthy());
  });

  test("group by tag: a section per tag with its heading, a drawing under each of its tags, the untagged last", async () => {
    stubServer(server);
    renderApp();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("filters.group") }));

    const dragon = await screen.findByRole("region", { name: "Dragon" });
    expect(within(dragon).getAllByRole("link")).toHaveLength(2);
    expect(within(screen.getByRole("region", { name: "sea" })).getAllByRole("link")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: t("wall.untagged.title") })).getAllByRole("link")).toHaveLength(2);
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(["Dragon", "sea", t("wall.untagged.title")]);
    expect(dragon.querySelector("[data-tag-color]")?.getAttribute("data-tag-color")).toBe("teal");
    // The same drawing, shown twice, is picked in both places at once.
    await user.click(screen.getByRole("button", { name: t("select.start") }));
    await user.click(within(screen.getByRole("region", { name: "sea" })).getByRole("button", { name: tile("Ada") }));
    expect(
      within(screen.getByRole("region", { name: "Dragon" }))
        .getByRole("button", { name: tile("Ada") })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(screen.getByRole("toolbar")).getByText(t("select.count", { count: 1 }))).toBeTruthy();
  });
});

describe("the Tags page", () => {
  test("shows every tag as a card that opens the wall narrowed to it, also a tag nothing carries", async () => {
    stubServer(server);
    renderApp("/tags");
    const list = await screen.findByRole("list", { name: t("tagspage.list") });
    const cards = within(list).getAllByRole("link");
    expect(cards.map((card) => card.getAttribute("href"))).toEqual(["/?tag=Dragon", "/?tag=old", "/?tag=sea"]);
    expect(within(list).getByRole("link", { name: card("Dragon", 2) })).toBeTruthy();
    expect(within(list).getByRole("link", { name: card("old", 0) })).toBeTruthy();
    expect(screen.getByRole("link", { name: t("nav.tags") }).getAttribute("aria-current")).toBe("page");

    await userEvent.click(screen.getByRole("radio", { name: t("tagspage.sort.size") }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list", { name: t("tagspage.list") }))
          .getAllByRole("link")
          .map((card) => card.getAttribute("href")),
      ).toEqual(["/?tag=Dragon", "/?tag=sea", "/?tag=old"]),
    );
  });

  test("renames a tag, refuses a name another tag has, and sets a colour", async () => {
    const fetchMock = stubServer(server);
    renderApp("/tags");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("tagspage.manage", { tag: "sea" }) }));
    const sheet = await screen.findByRole("dialog", { name: t("tagmanage.title", { tag: "sea" }) });

    const name = within(sheet).getByLabelText(t("tagmanage.name"));
    await user.clear(name);
    await user.type(name, " DRAGON ");
    await user.click(within(sheet).getByRole("button", { name: t("tagmanage.rename") }));
    expect(within(sheet).getByRole("alert").textContent).toBe(t("error.tag_exists"));
    expect(sent(fetchMock, "PATCH", "/api/tags/")).toHaveLength(0);

    await user.clear(name);
    await user.type(name, "Ocean{Enter}");
    await screen.findByRole("dialog", { name: t("tagmanage.title", { tag: "Ocean" }) });
    expect(sent(fetchMock, "PATCH", "/api/tags/t-sea")).toEqual([{ label: "Ocean" }]);

    await user.click(screen.getByRole("radio", { name: t("tagmanage.color.pink") }));
    await waitFor(() => expect(server.tags?.find((item) => item.id === "t-sea")?.color).toBe("pink"));
    await waitFor(() => expect(screen.getByRole("radio", { name: t("tagmanage.color.pink") })).toHaveProperty("checked", true));
  });

  test("merging asks first, says what happens, and moves the drawings", async () => {
    const fetchMock = stubServer(server);
    renderApp("/tags");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("tagspage.manage", { tag: "sea" }) }));
    const sheet = await screen.findByRole("dialog");
    await user.selectOptions(within(sheet).getByLabelText(t("tagmanage.merge")), "t-dragon");
    await user.click(within(sheet).getByRole("button", { name: t("tagmanage.merge.start") }));

    const confirm = await screen.findByRole("dialog", { name: t("tagmanage.merge.title", { from: "sea", into: "Dragon" }) });
    expect(within(confirm).getByText(t("tagmanage.merge.warning", { from: "sea", into: "Dragon" }))).toBeTruthy();
    expect(sent(fetchMock, "POST", "/api/tags/t-sea/merge")).toHaveLength(0);
    await user.click(within(confirm).getByRole("button", { name: t("tagmanage.merge.confirm") }));

    expect(await screen.findByText(t("tagmanage.merged", { from: "sea", into: "Dragon" }))).toBeTruthy();
    expect(sent(fetchMock, "POST", "/api/tags/t-sea/merge")).toEqual([{ into: "t-dragon" }]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(server.works.find((item) => item.id === "a")?.tag_ids).toEqual(["t-dragon"]);
  });

  test("deleting a tag asks first and says the drawings are kept", async () => {
    const fetchMock = stubServer(server);
    renderApp("/tags");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: t("tagspage.manage", { tag: "Dragon" }) }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: t("tagmanage.delete") }));

    const confirm = await screen.findByRole("dialog", { name: t("tagmanage.delete.title", { tag: "Dragon" }) });
    expect(within(confirm).getByText(t("tagmanage.delete.warning", { count: 2 }))).toBeTruthy();
    expect(t("tagmanage.delete.warning", { count: 2 })).toMatch(/kept/);
    // Cancel goes back without deleting anything.
    await user.click(within(confirm).getByRole("button", { name: t("common.cancel") }));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: t("tagmanage.delete") }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: t("tagmanage.delete.confirm") }));
    expect(await screen.findByText(t("tagmanage.deleted", { tag: "Dragon" }))).toBeTruthy();
    expect(server.works).toHaveLength(4);
    await waitFor(() => expect(screen.queryByRole("link", { name: card("Dragon", 2) })).toBeNull());
  });
});

describe("on a read-only copy", () => {
  beforeEach(() => {
    server.library = replicaLibrary;
  });

  test("the wall can be filtered and grouped, but nothing can be selected", async () => {
    stubServer(server);
    renderApp();
    expect(await screen.findByRole("button", { name: t("filters.group") })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("filters.open") })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: t("select.start") })).toBeNull());
  });

  test("the Tags page shows the tags without any way to change them", async () => {
    stubServer(server);
    renderApp("/tags");
    expect(await screen.findByRole("link", { name: card("Dragon", 2) })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: t("tagspage.manage", { tag: "Dragon" }) })).toBeNull());
  });
});
