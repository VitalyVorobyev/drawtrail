/** Component tests for the pieces of the artwork page, each on its own. */
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { ArtworkDetail, Library, PartialDate, Profile } from "../api/types";
import { queryKeys } from "../api/queries";
import { createQueryClient } from "../App";
import { t } from "../messages";
import { PinPad } from "../profile/PinPad";
import { ProfileContext } from "../profile/ProfileContext";
import { artist, detailOf, parent, work } from "../test/harness";
import { resetToasts } from "../ui/toast";
import { pageImage } from "../viewer/pageImage";
import { Attachments } from "./Attachments";
import { Comments } from "./Comments";
import { DateEditor } from "./DateEditor";
import { StoryPanel } from "./StoryPanel";
import { TagInput } from "./TagInput";

afterEach(() => {
  vi.unstubAllGlobals();
  resetToasts();
});

function as(acting: Profile, children: ReactNode) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ProfileContext
        value={{
          profiles: [parent, artist],
          acting,
          choose: () => {},
          openPicker: () => {},
          deviceArtistId: artist.id,
          setDeviceArtist: () => {},
        }}
      >
        {children}
      </ProfileContext>
    </QueryClientProvider>,
  );
}

function stubFetch() {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input, init) => {
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
      });
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } }));
    }),
  );
  return calls;
}

const NO_RECORDING = { isSecureContext: false, hasMicrophoneApi: false, hasMediaRecorder: false };
const CAN_RECORD = { isSecureContext: true, hasMicrophoneApi: true, hasMediaRecorder: true };

function withStory(text: string | null, authorId = artist.id): ArtworkDetail {
  return {
    ...detailOf(work("w1")),
    story: {
      id: "story-1",
      artwork_id: "w1",
      author_id: authorId,
      text,
      audio: null,
      revision: 2,
      created_at: "2026-02-01T10:00:00Z",
      updated_at: "2026-02-02T10:00:00Z",
    },
  };
}

describe("DateEditor", () => {
  const unknown: PartialDate = { precision: "unknown", value: null };

  test("an unknown date shows as a chosen answer, with nothing to fill in first", () => {
    render(<DateEditor date={unknown} birthDate={null} onChange={() => {}} />);
    expect(screen.getByRole("button", { name: t("date.dontKnow") }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText<HTMLSelectElement>(t("date.month")).disabled).toBe(true);
    expect(screen.getByText(t("date.unknownHint"))).toBeTruthy();
  });

  test("a typed year is saved as a year; a month then sharpens it", async () => {
    const onChange = vi.fn<(date: PartialDate) => void>();
    const { rerender } = render(<DateEditor date={unknown} birthDate={null} onChange={onChange} />);
    await userEvent.type(screen.getByLabelText(t("date.year")), "2023");
    expect(onChange).toHaveBeenLastCalledWith({ precision: "year", value: "2023" });
    expect(onChange).toHaveBeenCalledTimes(1);

    rerender(<DateEditor date={{ precision: "year", value: "2023" }} birthDate={null} onChange={onChange} />);
    await userEvent.selectOptions(screen.getByLabelText(t("date.month")), "7");
    expect(onChange).toHaveBeenLastCalledWith({ precision: "month", value: "2023-07" });
  });

  test("“I don't know” clears a date", async () => {
    const onChange = vi.fn<(date: PartialDate) => void>();
    render(<DateEditor date={{ precision: "day", value: "2024-03-14" }} birthDate={null} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: t("date.dontKnow") }));
    expect(onChange).toHaveBeenCalledWith({ precision: "unknown", value: null });
  });

  test("shows the saved date with the artist's age, only as finely as the date allows", () => {
    const { rerender } = render(<DateEditor date={{ precision: "day", value: "2024-03-14" }} birthDate="2015-06-10" onChange={() => {}} />);
    expect(screen.getByText(/14 March 2024 · Age 8$/)).toBeTruthy();
    rerender(<DateEditor date={{ precision: "year", value: "2024" }} birthDate="2015-06-10" onChange={() => {}} />);
    expect(screen.getByText(/2024 · Age 8 or 9$/)).toBeTruthy();
  });

  test("a year that cannot be right is said so and not saved", async () => {
    const onChange = vi.fn<(date: PartialDate) => void>();
    render(<DateEditor date={unknown} birthDate={null} onChange={onChange} />);
    await userEvent.type(screen.getByLabelText(t("date.year")), "1066");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByLabelText(t("date.year")).getAttribute("aria-invalid")).toBe("true");
  });
});

describe("TagInput", () => {
  const known = [
    { label: "dragon", artwork_count: 3 },
    { label: "comic", artwork_count: 1 },
  ];

  test("Enter and a comma add a tag; the cross removes one", async () => {
    const onChange = vi.fn<(labels: string[]) => void>();
    render(<TagInput labels={["robot"]} known={known} onChange={onChange} />);
    const input = screen.getByLabelText(t("tags.label"));
    await userEvent.type(input, "sea monster{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(["robot", "sea monster"]);
    await userEvent.type(input, "ink,");
    expect(onChange).toHaveBeenLastCalledWith(["robot", "ink"]);
    await userEvent.click(screen.getByRole("button", { name: t("tags.remove", { tag: "robot" }) }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  test("offers tags used before and adds one on a tap", async () => {
    const onChange = vi.fn<(labels: string[]) => void>();
    render(<TagInput labels={["comic"]} known={known} onChange={onChange} />);
    const offered = within(screen.getByRole("list", { name: t("tags.suggestions") })).getAllByRole("button");
    expect(offered).toHaveLength(1);
    await userEvent.click(offered[0] as HTMLElement);
    expect(onChange).toHaveBeenCalledWith(["comic", "dragon"]);
  });

  test("a tag already there is not added twice", async () => {
    const onChange = vi.fn<(labels: string[]) => void>();
    render(<TagInput labels={["robot"]} known={[]} onChange={onChange} />);
    await userEvent.type(screen.getByLabelText(t("tags.label")), "Robot{Enter}");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("PinPad", () => {
  test("takes digits from the keys and the keyboard, and submits from four digits on", async () => {
    const onSubmit = vi.fn<(pin: string) => void>();
    render(<PinPad label="PIN" onSubmit={onSubmit} />);
    const ok = screen.getByRole("button", { name: t("pin.submit") });
    await userEvent.click(screen.getByRole("button", { name: "1" }));
    await userEvent.click(screen.getByRole("button", { name: "2" }));
    await userEvent.click(screen.getByRole("button", { name: "9" }));
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: t("pin.erase") }));
    await userEvent.type(screen.getByLabelText("PIN"), "3x4");
    expect((ok as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(ok);
    expect(onSubmit).toHaveBeenCalledWith("1234");
  });

  test("never takes more than eight digits, and says what went wrong", async () => {
    const onSubmit = vi.fn<(pin: string) => void>();
    render(<PinPad label="PIN" problem={t("pin.problem.incorrect")} onSubmit={onSubmit} />);
    expect(screen.getByText(t("pin.problem.incorrect"))).toBeTruthy();
    await userEvent.type(screen.getByLabelText("PIN"), "1234567890{Enter}");
    expect(onSubmit).toHaveBeenCalledWith("12345678");
  });
});

describe("StoryPanel", () => {
  test("the artist writes the story and it is saved as theirs", async () => {
    const calls = stubFetch();
    as(artist, <StoryPanel detail={detailOf(work("w1"))} support={NO_RECORDING} />);
    await userEvent.click(screen.getByRole("button", { name: t("story.write") }));
    await userEvent.type(screen.getByLabelText(t("story.text")), "The dragon guards the harbour.");
    await userEvent.click(screen.getByRole("button", { name: t("common.save") }));
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.url).toBe("/api/artworks/w1/story");
    expect(put?.body).toEqual({ text: "The dragon guards the harbour.", audio_asset_id: null });
  });

  test("a grown-up writing it down is told so, and a story they wrote down says so", async () => {
    as(parent, <StoryPanel detail={withStory("Once upon a time", parent.id)} support={NO_RECORDING} />);
    expect(screen.getByText(t("story.writtenDownBy", { artist: artist.display_name, name: parent.display_name }))).toBeTruthy();
    expect(screen.getByText(t("story.revisions", { count: 1 }))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: t("story.edit") }));
    expect(screen.getByText(t("story.scribeNote", { artist: artist.display_name, name: parent.display_name }))).toBeTruthy();
  });

  test("another child reads the story and cannot change it", () => {
    const sibling: Profile = { ...artist, id: "profile-sibling", display_name: "Noa" };
    as(sibling, <StoryPanel detail={withStory("Once upon a time")} support={CAN_RECORD} />);
    expect(screen.getByText("Once upon a time")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("story.edit") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("story.audio.record") })).toBeNull();
  });

  test("records in the page where the browser allows it, and falls back to a file with an explanation where it does not", () => {
    const { unmount } = as(artist, <StoryPanel detail={detailOf(work("w1"))} support={CAN_RECORD} />);
    expect(screen.getByRole("button", { name: t("story.audio.record") })).toBeTruthy();
    expect(screen.queryByText(t("story.audio.fallbackHint"))).toBeNull();
    unmount();

    as(artist, <StoryPanel detail={detailOf(work("w1"))} support={NO_RECORDING} />);
    expect(screen.queryByRole("button", { name: t("story.audio.record") })).toBeNull();
    const picker = screen.getByLabelText<HTMLInputElement>(t("story.audio.addFile"), { selector: "input" });
    expect(picker.type).toBe("file");
    expect(picker.accept).toBe("audio/*");
    expect(picker.hasAttribute("capture")).toBe(true);
    expect(screen.getByText(t("story.audio.fallbackHint"))).toBeTruthy();
  });

  test("on a read-only copy the story is shown without ways to change it", () => {
    as(artist, <StoryPanel detail={withStory("Once upon a time")} support={CAN_RECORD} readOnly />);
    expect(screen.getByText("Once upon a time")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("story.edit") })).toBeNull();
  });
});

describe("Comments", () => {
  const commented: ArtworkDetail = {
    ...detailOf(work("w1")),
    comments: [
      {
        id: "c1",
        artwork_id: "w1",
        author_id: parent.id,
        text: "Love the colours",
        created_at: "2026-02-03T10:00:00Z",
        updated_at: "2026-02-03T10:00:00Z",
      },
      {
        id: "c2",
        artwork_id: "w1",
        author_id: artist.id,
        text: "Thanks",
        created_at: "2026-02-04T10:00:00Z",
        updated_at: "2026-02-04T10:00:00Z",
      },
    ],
  };

  test("shows who said what, and lets you delete only your own", async () => {
    const calls = stubFetch();
    as(parent, <Comments detail={commented} />);
    expect(screen.getByText("Love the colours")).toBeTruthy();
    const remove = screen.getAllByRole("button", { name: t("comments.delete") });
    expect(remove).toHaveLength(1);
    await userEvent.click(remove[0] as HTMLElement);
    expect(calls.some((call) => call.method === "DELETE" && call.url === "/api/comments/c1")).toBe(true);
  });

  test("sends a new comment as the acting profile's words", async () => {
    const calls = stubFetch();
    as(parent, <Comments detail={commented} />);
    await userEvent.type(screen.getByLabelText(t("comments.add", { name: parent.display_name })), "  So much detail  ");
    await userEvent.click(screen.getByRole("button", { name: t("comments.send") }));
    expect(calls.find((call) => call.method === "POST")).toEqual({
      url: "/api/artworks/w1/comments",
      method: "POST",
      body: { text: "So much detail" },
    });
  });
});

describe("Attachments and pageImage read-only privacy", () => {
  const baseDetail = detailOf(work("w1"));
  const withFiles: ArtworkDetail = {
    ...baseDetail,
    assets: [
      {
        id: "asset-project",
        role: "native_source",
        sha256: "a".repeat(64),
        mime_type: "application/octet-stream",
        size_bytes: 1200,
        original_filename: "sketch.procreate",
        width: null,
        height: null,
        imported_by: artist.id,
        imported_at: "2026-02-01T10:00:00Z",
        original_url: `/api/media/${"a".repeat(64)}/original`,
        thumbnail_url: null,
        preview_url: null,
        duplicate_of: [],
      },
      {
        id: "asset-timelapse",
        role: "timelapse",
        sha256: "b".repeat(64),
        mime_type: "video/mp4",
        size_bytes: 4000,
        original_filename: "making.mp4",
        width: null,
        height: null,
        imported_by: artist.id,
        imported_at: "2026-02-01T10:00:00Z",
        original_url: `/api/media/${"b".repeat(64)}/original`,
        thumbnail_url: null,
        preview_url: null,
        duplicate_of: [],
      },
    ],
  };

  test("hides remove buttons when readOnly and hides project files for read-only visitors", () => {
    const client = createQueryClient();
    const guestLibrary: Library = {
      id: "lib-1",
      name: "DrawTrail",
      role: "primary",
      can_write: false,
      google_photos_enabled: false,
      replica: null,
    };
    client.setQueryData(queryKeys.library, guestLibrary);
    render(
      <QueryClientProvider client={client}>
        <Attachments detail={withFiles} readOnly />
      </QueryClientProvider>,
    );
    expect(screen.queryByText("sketch.procreate")).toBeNull();
    expect(screen.getByText("making.mp4")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("files.remove", { name: "making.mp4" }) })).toBeNull();
    expect(screen.queryByRole("button", { name: t("files.remove", { name: "sketch.procreate" }) })).toBeNull();
  });

  test("pageImage omits raw originalUrl when allowOriginal is false", () => {
    const page = baseDetail.pages[0]!;
    expect(pageImage(page)?.originalUrl).toBeTruthy();
    expect(pageImage(page, { allowOriginal: false })?.originalUrl).toBeNull();
  });
});
