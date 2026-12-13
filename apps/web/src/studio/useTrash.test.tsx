/** The shared trash and undo logic, used by the wall's select mode and by the viewer. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ApiError } from "../api/errors";
import { queryKeys, refreshStaleWalls } from "../api/queries";
import * as studio from "../api/studio";
import { t } from "../messages";
import { detailOf, work } from "../test/harness";
import { getToasts, resetToasts } from "../ui/toast";
import { useTrash } from "./useTrash";

vi.mock("../api/studio", () => ({ trashArtwork: vi.fn(), restoreArtwork: vi.fn() }));

const trashArtwork = vi.mocked(studio.trashArtwork);
const restoreArtwork = vi.mocked(studio.restoreArtwork);

function setup() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, invalidate, ...renderHook(() => useTrash(), { wrapper }) };
}

const trashed = (id: string) => ({ ...detailOf(work(id)), trashed_at: "2026-03-01T10:00:00Z" });

beforeEach(() => {
  trashArtwork.mockReset();
  restoreArtwork.mockReset();
  trashArtwork.mockImplementation((id) => Promise.resolve(trashed(id)));
  restoreArtwork.mockImplementation((id) => Promise.resolve(detailOf(work(id))));
});

afterEach(() => {
  resetToasts();
  // The "walls are stale" flag is module state; leave it as found.
  refreshStaleWalls(new QueryClient());
});

describe("trash", () => {
  test("moves every work, shows each as trashed, and offers one Undo for all of them", async () => {
    const { result, client, invalidate } = setup();
    let moved: string[] = [];
    await act(async () => {
      moved = await result.current.trash(["a", "b", "c"], { message: (count) => `Moved ${count}` });
    });

    expect(moved).toEqual(["a", "b", "c"]);
    expect(trashArtwork).toHaveBeenCalledTimes(3);
    expect(client.getQueryData<{ trashed_at: string | null }>(queryKeys.artwork("b"))?.trashed_at).toBe("2026-03-01T10:00:00Z");
    // The wall is fetched again, and so are the trash and the tags.
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(queryKeys.walls);
    expect(keys).toContainEqual(queryKeys.trash);
    expect(keys).toContainEqual(queryKeys.tags);

    const toast = getToasts().at(-1);
    expect(toast?.message).toBe("Moved 3");
    expect(toast?.action?.label).toBe(t("common.undo"));
  });

  test("Undo brings back what went, and says how many", async () => {
    const { result, client } = setup();
    await act(async () => {
      await result.current.trash(["a", "b"], { message: () => "Moved", restoredMessage: (count) => `Back ${count}` });
    });
    const undo = getToasts().at(-1)?.action;
    await act(async () => {
      undo?.run();
      await vi.waitFor(() => expect(restoreArtwork).toHaveBeenCalledTimes(2));
    });

    await vi.waitFor(() => expect(getToasts().at(-1)?.message).toBe("Back 2"));
    expect(client.getQueryData<{ trashed_at: string | null }>(queryKeys.artwork("a"))?.trashed_at).toBeNull();
  });

  test("a failure is a toast, not a throw, and the rest still go", async () => {
    trashArtwork.mockImplementation((id) => (id === "b" ? Promise.reject(new ApiError(500, "internal")) : Promise.resolve(trashed(id))));
    const { result } = setup();
    let moved: string[] = [];
    await act(async () => {
      moved = await result.current.trash(["a", "b", "c"], { message: (count) => `Moved ${count}` });
    });

    expect(moved).toEqual(["a", "c"]);
    const messages = getToasts().map((toast) => [toast.tone, toast.message]);
    expect(messages).toContainEqual(["danger", expect.any(String)]);
    expect(messages).toContainEqual(["info", "Moved 2"]);
  });

  test("when nothing went, there is nothing to undo", async () => {
    trashArtwork.mockRejectedValue(new ApiError(500, "internal"));
    const { result } = setup();
    let moved: string[] = ["x"];
    await act(async () => {
      moved = await result.current.trash(["a"], { message: () => "Moved" });
    });
    expect(moved).toEqual([]);
    expect(getToasts().every((toast) => toast.action === null)).toBe(true);
  });

  test("in the viewer the walls wait: they are marked stale, not fetched under the open drawing", async () => {
    const { result, invalidate } = setup();
    await act(async () => {
      await result.current.trash(["a"], { message: () => "Moved", deferWalls: true });
    });

    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).not.toContainEqual(queryKeys.walls);
    expect(keys).toContainEqual(queryKeys.trash);

    // Closing the viewer refreshes them once.
    const closing = new QueryClient();
    const closed = vi.spyOn(closing, "invalidateQueries");
    refreshStaleWalls(closing);
    expect(closed).toHaveBeenCalled();
  });
});

describe("restore", () => {
  test("puts works back and fetches the wall, trash and tags again", async () => {
    const { result, invalidate } = setup();
    await act(async () => {
      expect(await result.current.restore(["a"])).toEqual(["a"]);
    });
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(queryKeys.walls);
    expect(keys).toContainEqual(queryKeys.trash);
    expect(getToasts()).toHaveLength(0);
  });

  test("says so when it fails", async () => {
    restoreArtwork.mockRejectedValue(new ApiError(500, "internal"));
    const { result } = setup();
    await act(async () => {
      expect(await result.current.restore(["a"])).toEqual([]);
    });
    expect(getToasts().at(-1)?.tone).toBe("danger");
  });
});
