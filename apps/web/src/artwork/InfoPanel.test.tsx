/** The details panel: the essentials first, the rest behind one remembered disclosure. */
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ArtworkDetail } from "../api/types";
import { createQueryClient } from "../App";
import { MORE_KEY } from "../lib/storage";
import { t } from "../messages";
import { ProfileContext } from "../profile/ProfileContext";
import { artist, detailOf, parent, work } from "../test/harness";
import { resetToasts } from "../ui/toast";
import { InfoPanel } from "./InfoPanel";
import { moreHints } from "./moreHints";

const ADD_PAGES = { add: () => {}, progress: null };

function panel(detail: ArtworkDetail, props: Partial<Parameters<typeof InfoPanel>[0]> = {}) {
  return (
    <QueryClientProvider client={createQueryClient()}>
      <ProfileContext
        value={{
          profiles: [parent, artist],
          acting: artist,
          choose: () => {},
          openPicker: () => {},
          deviceArtistId: artist.id,
          setDeviceArtist: () => {},
        }}
      >
        <InfoPanel
          detail={detail}
          currentPageId={null}
          onSelectPage={() => {}}
          onStraighten={() => {}}
          onDelete={() => {}}
          addPages={ADD_PAGES}
          favorite={detail.is_favorite}
          onToggleFavorite={() => {}}
          {...props}
        />
      </ProfileContext>
    </QueryClientProvider>
  );
}

const story = {
  id: "story-1",
  artwork_id: "w1",
  author_id: artist.id,
  text: "A dragon.",
  audio: null,
  revision: 1,
  created_at: "2026-02-01T10:00:00Z",
  updated_at: "2026-02-01T10:00:00Z",
};
const comment = {
  id: "c1",
  artwork_id: "w1",
  author_id: parent.id,
  text: "Lovely",
  created_at: "2026-02-01T10:00:00Z",
  updated_at: "2026-02-01T10:00:00Z",
};

const rich: ArtworkDetail = {
  ...detailOf(work("w1", { title: "Dragon" })),
  story,
  comments: [comment, { ...comment, id: "c2" }],
  tags: [],
};

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => Promise.resolve(new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetToasts();
});

describe("the essentials", () => {
  test("title, date, tags and the favourite are always there; the rest is folded away", () => {
    render(panel(rich));

    expect(screen.getByLabelText(t("details.title"))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("favorite.add") })).toBeTruthy();
    expect(screen.getByText(t("date.unknown"))).toBeTruthy();
    expect(screen.getByLabelText(t("tags.label"))).toBeTruthy();

    const more = screen.getByRole("button", { name: new RegExp(t("details.more")) });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    // Nothing from the folded sections is in the page yet.
    expect(screen.queryByLabelText(t("details.medium"))).toBeNull();
    expect(screen.queryByText(t("story.title"))).toBeNull();
  });

  test("the date opens its editor on request and closes it again", async () => {
    render(panel(rich));
    expect(screen.queryByLabelText(t("date.year"))).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: t("details.date.change") }));
    expect(screen.getByLabelText(t("date.year"))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: t("details.date.done") }));
    expect(screen.queryByLabelText(t("date.year"))).toBeNull();
  });

  test("the heart is a toggle that reports its state and calls back", async () => {
    const toggle = vi.fn();
    const { rerender } = render(panel(rich, { onToggleFavorite: toggle }));
    await userEvent.click(screen.getByRole("button", { name: t("favorite.add") }));
    expect(toggle).toHaveBeenCalledOnce();

    rerender(panel({ ...rich, is_favorite: true }, { onToggleFavorite: toggle }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: t("favorite.remove") }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("More about this drawing", () => {
  test("says in a few words what is inside while it is folded: counts, not scores", () => {
    render(panel(rich));
    const more = screen.getByRole("button", { name: new RegExp(t("details.more")) });
    expect(more.textContent).toContain(t("details.more.story"));
    expect(more.textContent).toContain(t("details.more.comments", { count: 2 }));
  });

  test("says nothing extra for a drawing with nothing more to it", () => {
    render(panel({ ...detailOf(work("w2")), tags: [] }));
    const more = screen.getByRole("button", { name: new RegExp(t("details.more")) });
    expect(more.textContent).toBe(t("details.more"));
    expect(moreHints(detailOf(work("w2")))).toEqual([]);
  });

  test("opens to the story, the details, comments, pages and files", async () => {
    const opened = vi.fn();
    render(panel(rich, { onOpenMore: opened }));
    await userEvent.click(screen.getByRole("button", { name: new RegExp(t("details.more")) }));

    expect(screen.getByLabelText(t("details.medium"))).toBeTruthy();
    expect(screen.getByLabelText(t("details.artist"))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("trash.move") })).toBeTruthy();
    expect(opened).toHaveBeenCalledOnce();
  });

  test("remembers being open on this device, and being closed again", async () => {
    const first = render(panel(rich));
    await userEvent.click(screen.getByRole("button", { name: new RegExp(t("details.more")) }));
    expect(window.localStorage.getItem(MORE_KEY)).toBe("open");
    first.unmount();

    const second = render(panel(rich));
    const more = screen.getByRole("button", { name: new RegExp(t("details.more")) });
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText(t("details.medium"))).toBeTruthy();

    await userEvent.click(more);
    expect(window.localStorage.getItem(MORE_KEY)).toBe("closed");
    second.unmount();
    render(panel(rich));
    expect(screen.getByRole("button", { name: new RegExp(t("details.more")) }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a read-only copy", () => {
  test("shows everything and changes nothing", async () => {
    render(panel(rich, { readOnly: true }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: t("favorite.add") }).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: t("details.date.change") })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: new RegExp(t("details.more")) }));
    expect(screen.queryByRole("button", { name: t("trash.move") })).toBeNull();
  });
});

describe("moreHints", () => {
  test("counts pages past the first and attached files, not the drawing itself", () => {
    const base = detailOf(work("w3"));
    const page = base.pages[0];
    expect(page).toBeDefined();
    const hints = moreHints({
      story: null,
      comments: [],
      pages: page ? [page, page, page] : [],
      assets: [{ role: "timelapse" }, { role: "native_source" }, { role: "audio" }, { role: "original" }] as ArtworkDetail["assets"],
    });
    expect(hints).toEqual([t("details.more.pages", { count: 3 }), t("details.more.files", { count: 2 })]);
  });
});
