import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { ArtworkDetail, Page } from "../api/types";
import { createQueryClient } from "../App";
import { t } from "../messages";
import { CorrectionEditor } from "./CorrectionEditor";

const SHA = "b".repeat(64);

function samplePage(overrides: Partial<Page> = {}): Page {
  return {
    id: "page-1",
    position: 0,
    label: null,
    correction: null,
    width: 100,
    height: 80,
    thumbnail_url: `/api/media/${SHA}/thumb`,
    preview_url: `/api/media/${SHA}/preview`,
    assets: [
      {
        id: "asset-1",
        role: "original",
        sha256: SHA,
        mime_type: "image/png",
        size_bytes: 1234,
        original_filename: "drawing.png",
        width: 100,
        height: 80,
        imported_by: "profile-artist",
        imported_at: "2026-01-01T00:00:00Z",
        original_url: `/api/media/${SHA}/original`,
        thumbnail_url: `/api/media/${SHA}/thumb`,
        preview_url: `/api/media/${SHA}/preview`,
        duplicate_of: [],
      },
    ],
    ...overrides,
  };
}

function detailResponse(page: Page): ArtworkDetail {
  return {
    id: "work-1",
    title: "Sketch",
    artist_id: "profile-artist",
    origin: "paper",
    state: "finished",
    created_date: { precision: "unknown", value: null },
    medium: null,
    cover_page_id: page.id,
    physical_location: null,
    physical_width_mm: null,
    physical_height_mm: null,
    trashed_at: null,
    created_by: "profile-artist",
    created_at: "2026-01-01T00:00:00Z",
    updated_by: null,
    updated_at: "2026-01-01T00:00:00Z",
    is_favorite: false,
    tags: [],
    story: null,
    comments: [],
    pages: [page],
    assets: [],
    duplicate_of: [],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CorrectionEditor", () => {
  test("switches between Straighten & crop and Tone & curves, preserving drafts across tabs and saving combined recipe", async () => {
    const user = userEvent.setup();
    const sent: Array<{ method: string; url: string; body: string }> = [];
    const page = samplePage();

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
        sent.push({ method: init?.method ?? "GET", url, body: typeof init?.body === "string" ? init.body : "" });
        return Promise.resolve(
          new Response(JSON.stringify(detailResponse(page)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );

    const onClose = vi.fn();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <CorrectionEditor page={page} onClose={onClose} />
      </QueryClientProvider>,
    );

    // Rotate once in Crop tab.
    await user.click(screen.getByRole("button", { name: t("correction.rotate") }));

    // Switch to Tone & curves tab and adjust the first RGB curve point with ArrowUp.
    await user.click(screen.getByRole("tab", { name: t("correction.tab.tone") }));
    const graph = await screen.findByRole("img", { name: t("correction.curves.graph", { channel: t("correction.channel.rgb") }) });
    expect(graph).toBeTruthy();
    const firstPoint = screen.getByRole("slider", { name: t("correction.curves.point", { index: 1, total: 2 }) });
    firstPoint.focus();
    fireEvent.keyDown(firstPoint, { key: "ArrowUp", shiftKey: true });

    // Switch back to Crop tab and save: both quarter_turns: 1 and curves are preserved.
    await user.click(screen.getByRole("tab", { name: t("correction.tab.crop") }));
    await user.click(screen.getByRole("button", { name: t("correction.save") }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("PUT");
    expect(sent[0]?.url).toBe("/api/pages/page-1/correction");
    const payload = JSON.parse(sent[0]!.body) as { quarter_turns: number; curves?: { rgb?: number[][] } };
    expect(payload.quarter_turns).toBe(1);
    expect(payload.curves?.rgb?.[0]?.[1]).toBeCloseTo(0.05, 4);
  });

  test("resetting a page with a saved recipe calls DELETE /api/pages/{id}/correction", async () => {
    const user = userEvent.setup();
    const sent: Array<{ method: string; url: string }> = [];
    const page = samplePage({
      correction: {
        corners: [
          [0, 0],
          [100, 0],
          [100, 80],
          [0, 80],
        ],
        quarter_turns: 0,
        curves: {
          rgb: [
            [0, 0.1],
            [1, 1],
          ],
        },
        version: 1,
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
        sent.push({ method: init?.method ?? "GET", url });
        return Promise.resolve(
          new Response(JSON.stringify(detailResponse(samplePage())), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );

    const onClose = vi.fn();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <CorrectionEditor page={page} onClose={onClose} />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole("button", { name: t("correction.reset") }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([{ method: "DELETE", url: "/api/pages/page-1/correction" }]);
  });
});
