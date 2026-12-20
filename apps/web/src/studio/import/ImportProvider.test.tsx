import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { ApiError } from "../../api/errors";
import { ALL_WORKS, queryKeys } from "../../api/queries";
import type { ArtworkDetail } from "../../api/types";
import { createQueryClient } from "../../App";
import { t } from "../../messages";
import { OutboxProvider } from "../../outbox/OutboxProvider";
import { MemoryOutboxStore } from "../../outbox/outboxStore";
import type { SendFn, SendRequest } from "../../outbox/uploadQueue";
import { ProfileContext } from "../../profile/ProfileContext";
import { artist, detailOf, parent, work } from "../../test/harness";
import { Toaster } from "../../ui/Toaster";
import { resetToasts } from "../../ui/toast";
import { useImport } from "./ImportContext";
import { ImportProvider } from "./ImportProvider";

/** The old shape of a test upload: one file for one artist, answered with the new work. */
type UploadFn = (file: File, artistId: string) => Promise<ArtworkDetail>;
const sendWith =
  (upload: UploadFn): SendFn =>
  async ({ file, target }: SendRequest) => ({
    status: 201,
    detail: await upload(file, target.kind === "work" ? target.artistId : ""),
  });

afterEach(resetToasts);

function OpenButton() {
  const { openSheet } = useImport();
  return (
    <button type="button" onClick={openSheet}>
      open
    </button>
  );
}

function renderImport(upload: UploadFn, deviceArtistId = artist.id) {
  const client = createQueryClient();
  client.setQueryData(queryKeys.library, { id: "library-1", name: "DrawTrail", role: "primary", can_write: true, replica: null });
  client.setQueryData(queryKeys.wall(ALL_WORKS), { pages: [{ items: [work("old")], next_cursor: null }], pageParams: [null] });
  render(
    <QueryClientProvider client={client}>
      <ProfileContext
        value={{
          profiles: [parent, artist],
          acting: parent,
          choose: () => {},
          openPicker: () => {},
          deviceArtistId,
          setDeviceArtist: () => {},
        }}
      >
        <OutboxProvider store={new MemoryOutboxStore(true)} send={sendWith(upload)}>
          <ImportProvider>
            <OpenButton />
          </ImportProvider>
        </OutboxProvider>
        <Toaster />
      </ProfileContext>
    </QueryClientProvider>,
  );
  return client;
}

const picture = (name: string) => new File(["synthetic"], name, { type: "image/png" });

test("uploads the chosen files for the chosen artist and puts them on the wall", async () => {
  const upload = vi.fn<UploadFn>((file) => Promise.resolve(detailOf(work(`new-${file.name}`))));
  const client = renderImport(upload);

  await userEvent.click(screen.getByRole("button", { name: "open" }));
  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  await userEvent.click(within(sheet).getByRole("radio", { name: parent.display_name }));
  await userEvent.upload(within(sheet).getByLabelText(t("import.choose"), { selector: "input" }), [picture("one.png"), picture("two.png")]);

  await within(sheet).findByText(t("import.summary.done", { done: 2 }));
  expect(upload.mock.calls.map(([file, artistId]) => [file.name, artistId])).toEqual([
    ["one.png", parent.id],
    ["two.png", parent.id],
  ]);

  const wall = client.getQueryData<{ pages: { items: { id: string }[] }[] }>(queryKeys.wall(ALL_WORKS));
  expect(wall?.pages[0]?.items.map((item) => item.id)).toEqual(["new-two.png", "new-one.png", "old"]);
});

test("a file that fails is reported with its reason and can be retried; the rest go through", async () => {
  let attempts = 0;
  const upload = vi.fn<UploadFn>((file) => {
    if (file.name === "notes.txt") {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new ApiError(415, "unsupported_media_type", "file"));
    }
    return Promise.resolve(detailOf(work(`new-${file.name}`)));
  });
  renderImport(upload);

  await userEvent.click(screen.getByRole("button", { name: "open" }));
  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  await userEvent.upload(
    within(sheet).getByLabelText(t("import.choose"), { selector: "input" }),
    [picture("notes.txt"), picture("ok.png")],
    {
      applyAccept: false,
    },
  );

  await within(sheet).findByText(t("import.summary.failed", { done: 1, failed: 1 }));
  expect(within(sheet).getByText(new RegExp(t("error.unsupported_media_type").slice(0, 30)))).toBeTruthy();

  await userEvent.click(within(sheet).getByRole("button", { name: `${t("common.retry")}: notes.txt` }));
  await within(sheet).findByText(t("import.summary.done", { done: 2 }));
});

test("when the list is closed, a toast says how the batch went", async () => {
  let release: (detail: ArtworkDetail) => void = () => {};
  const upload: UploadFn = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  renderImport(upload);

  await userEvent.click(screen.getByRole("button", { name: "open" }));
  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  await userEvent.upload(within(sheet).getByLabelText(t("import.choose"), { selector: "input" }), [picture("one.png")]);
  await userEvent.click(within(sheet).getByRole("button", { name: t("import.done") }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  release(detailOf(work("new-one")));
  expect(await screen.findByText(t("import.toast.done", { done: 1 }))).toBeTruthy();
});

test("starts as this device's artist, whoever is acting, and goes back to it after a one-off choice", async () => {
  const upload = vi.fn<UploadFn>((file) => Promise.resolve(detailOf(work(`new-${file.name}`))));
  renderImport(upload, artist.id);

  await userEvent.click(screen.getByRole("button", { name: "open" }));
  let sheet = await screen.findByRole("dialog", { name: t("import.title") });
  expect(within(sheet).getByRole<HTMLInputElement>("radio", { name: artist.display_name }).checked).toBe(true);
  await userEvent.click(within(sheet).getByRole("radio", { name: parent.display_name }));
  await userEvent.click(within(sheet).getByRole("button", { name: t("import.done") }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  await userEvent.click(screen.getByRole("button", { name: "open" }));
  sheet = await screen.findByRole("dialog", { name: t("import.title") });
  expect(within(sheet).getByRole<HTMLInputElement>("radio", { name: artist.display_name }).checked).toBe(true);
  await userEvent.upload(within(sheet).getByLabelText(t("import.choose"), { selector: "input" }), [picture("one.png")]);
  await within(sheet).findByText(t("import.summary.done", { done: 1 }));
  expect(upload.mock.calls.map(([, artistId]) => artistId)).toEqual([artist.id]);
});

test("a picture the studio already had is said so, and nothing is offered to remove", async () => {
  const send: SendFn = ({ file }) => Promise.resolve({ status: 200, detail: detailOf(work(`old-${file.name}`)) });
  const client = createQueryClient();
  client.setQueryData(queryKeys.library, { id: "library-1", name: "DrawTrail", role: "primary", can_write: true, replica: null });
  render(
    <QueryClientProvider client={client}>
      <ProfileContext
        value={{
          profiles: [parent, artist],
          acting: parent,
          choose: () => {},
          openPicker: () => {},
          deviceArtistId: artist.id,
          setDeviceArtist: () => {},
        }}
      >
        <OutboxProvider store={new MemoryOutboxStore(true)} send={send}>
          <ImportProvider>
            <OpenButton />
          </ImportProvider>
        </OutboxProvider>
      </ProfileContext>
    </QueryClientProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: "open" }));
  const sheet = await screen.findByRole("dialog", { name: t("import.title") });
  await userEvent.upload(within(sheet).getByLabelText(t("import.choose"), { selector: "input" }), [picture("again.png")]);
  expect(await within(sheet).findByText(t("import.status.existed"))).toBeTruthy();
  expect(within(sheet).queryByRole("button", { name: t("import.duplicates.removeAll") })).toBeNull();
});
