import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Outlet, useMatch } from "react-router";

import { errorMessage } from "../api/errors";
import { queryKeys, removeFromWalls, useReadOnly, useWall } from "../api/queries";
import type { WallFilters } from "../api/queries";
import { restoreArtwork, trashArtwork } from "../api/studio";
import type { ArtworkSummary } from "../api/types";
import { eachLimited } from "../lib/eachLimited";
import { t } from "../messages";
import { getReachability, subscribeReachability } from "../pwa/reachability";
import { EmptyWallArt } from "../spaces/art";
import { TagDot } from "../tags/TagDot";
import { tagSections } from "../tags/tagLogic";
import { TagSheet } from "../tags/TagSheet";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";
import { CaptureButton } from "./capture/CaptureButton";
import { NO_FILTERS, isFiltered, useWallFilters } from "./filters";
import { useImport } from "./import/ImportContext";
import { useFileDrop } from "./import/useFileDrop";
import { NOTHING_SELECTED, selectAll, selectRange, selectedIds, toggleSelected } from "./selection";
import type { Selection } from "./selection";
import { SelectionBar } from "./SelectionBar";
import { Wall } from "./Wall";
import type { WallPicking } from "./Wall";
import { WallFilterBar } from "./WallFilterBar";

/** Requests in flight at once when many works go to the trash or come back. */
const TRASH_AT_ONCE = 6;

/**
 * Sorted by when they were made, works without a date come last from the server as their own
 * group (ADR 0009). Splits the loaded works at that boundary.
 */
export function splitByKnownDate(works: readonly ArtworkSummary[]): { dated: ArtworkSummary[]; undated: ArtworkSummary[] } {
  const dated: ArtworkSummary[] = [];
  const undated: ArtworkSummary[] = [];
  for (const work of works) (work.created_date.precision === "unknown" ? undated : dated).push(work);
  return { dated, undated };
}

/** A stretch of the wall with, perhaps, a heading over it. */
export interface WallBlock {
  key: string;
  heading: { title: string; hint?: string; tag?: ArtworkSummary["group_tag"] } | null;
  works: ArtworkSummary[];
  /** Where the block's first work stands among everything the page shows. */
  offset: number;
}

/**
 * How the loaded works are laid out: one section per tag when grouped; else, sorted by date
 * made, the dated works and then the undated ones under their own heading; else one wall.
 * The blocks, read in order, are the works in the order the server sent them.
 */
export function wallBlocks(works: readonly ArtworkSummary[], filters: Pick<WallFilters, "sort" | "group">): WallBlock[] {
  const blocks: WallBlock[] = [];
  let offset = 0;
  const push = (key: string, heading: WallBlock["heading"], part: ArtworkSummary[]) => {
    if (part.length > 0) blocks.push({ key, heading, works: part, offset });
    offset += part.length;
  };
  if (filters.group) {
    for (const section of tagSections(works)) {
      push(`tag:${section.key}`, { title: section.tag?.label ?? t("wall.untagged.title"), tag: section.tag }, section.works);
    }
  } else if (filters.sort === "created") {
    const { dated, undated } = splitByKnownDate(works);
    push("dated", null, dated);
    push("undated", { title: t("wall.undated.title"), hint: t("wall.undated.hint") }, undated);
  } else {
    push("all", null, [...works]);
  }
  return blocks;
}

/** Studio home: the wall, the way in for new drawings, and (as a child route) the artwork page on top. */
export function StudioPage() {
  const client = useQueryClient();
  const { filters, search, setFilters } = useWallFilters();
  const wall = useWall(filters);
  const unreachable = useSyncExternalStore(subscribeReachability, getReachability, getReachability) === "unreachable";
  const { addFiles, openSheet } = useImport();
  const viewerOpen = useMatch("/works/:id") !== null;
  const readOnly = useReadOnly();

  const works = useMemo(() => wall.data?.pages.flatMap((page) => page.items) ?? [], [wall.data]);
  const blocks = useMemo(() => wallBlocks(works, filters), [works, filters]);
  const order = useMemo(() => works.map((work) => work.id), [works]);

  // Select mode belongs to the view it was started in: another filter or order ends it.
  const [picked, setPicked] = useState<{ search: string; selection: Selection } | null>(null);
  const [tagging, setTagging] = useState(false);
  const [busy, setBusy] = useState(false);
  const selecting = picked !== null && picked.search === search && !readOnly;
  const selection = selecting ? picked.selection : NOTHING_SELECTED;
  const chosenIds = useMemo(() => selectedIds(selection, order), [selection, order]);
  const chosenWorks = useMemo(() => {
    const byId = new Map(works.map((work) => [work.id, work]));
    return chosenIds.map((id) => byId.get(id)).filter((work) => work !== undefined);
  }, [chosenIds, works]);

  const picking = useMemo<WallPicking>(
    () => ({
      active: selecting,
      ids: selection.ids,
      onPick: (index, range) => setPicked({ search, selection: (range ? selectRange : toggleSelected)(selection, order, index) }),
      onLongPress: readOnly ? undefined : (index) => setPicked({ search, selection: toggleSelected(NOTHING_SELECTED, order, index) }),
    }),
    [selecting, selection, order, search, readOnly],
  );

  // Escape leaves select mode, unless a sheet on top has its own use for the key.
  const escapable = selecting && !tagging && !viewerOpen;
  useEffect(() => {
    if (!escapable) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setPicked(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [escapable]);

  const trashSelected = async () => {
    const ids = chosenIds;
    setBusy(true);
    const moved = await eachLimited(ids, TRASH_AT_ONCE, trashArtwork);
    for (const id of moved.done) removeFromWalls(client, id);
    const refresh = () => {
      void client.invalidateQueries({ queryKey: queryKeys.walls });
      void client.invalidateQueries({ queryKey: queryKeys.trash });
      void client.invalidateQueries({ queryKey: queryKeys.tags });
    };
    refresh();
    setBusy(false);
    setPicked(null);
    if (moved.failed.length > 0) showToast({ tone: "danger", message: errorMessage(moved.error) });
    if (moved.done.length === 0) return;
    showToast({
      message: t("select.trashed", { count: moved.done.length }),
      duration: 10_000,
      action: {
        label: t("common.undo"),
        run: () => {
          void eachLimited(moved.done, TRASH_AT_ONCE, restoreArtwork).then((back) => {
            refresh();
            if (back.failed.length > 0) showToast({ tone: "danger", message: errorMessage(back.error) });
            else showToast({ tone: "ok", message: t("select.restored", { count: back.done.length }) });
          });
        },
      },
    });
  };

  const onDrop = useCallback(
    (files: File[]) => {
      addFiles(files);
      if (files.length > 0) openSheet();
    },
    [addFiles, openSheet],
  );
  const dragging = useFileDrop(onDrop, !viewerOpen && !readOnly);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = wall;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const filtered = isFiltered(filters);
  const showBar = works.length > 0 || filtered || filters.sort !== "imported" || filters.group;

  return (
    <>
      <div className={selecting ? "px-2 pt-1 pb-28 sm:px-3" : "px-2 pt-1 pb-6 sm:px-3"}>
        {works.length > 0 || showBar ? <h1 className="sr-only">{t("nav.studio")}</h1> : null}
        {showBar ? (
          <WallFilterBar
            filters={filters}
            onChange={setFilters}
            selecting={selecting}
            onSelect={
              readOnly || works.length === 0 ? undefined : () => setPicked(selecting ? null : { search, selection: NOTHING_SELECTED })
            }
          />
        ) : null}
        {wall.isPending && unreachable ? (
          // Opened from the device while the studio sleeps: say what still works, not a spinner for ever.
          <EmptyState art={<EmptyWallArt />} title={t("wall.offline.title")} body={readOnly ? undefined : t("wall.offline.body")} />
        ) : wall.isPending ? (
          <div className="grid min-h-[50dvh] place-items-center">
            <Spinner label={t("common.loading")} className="text-ink-muted" />
          </div>
        ) : wall.isError && works.length === 0 ? (
          <EmptyState
            title={t("wall.loadFailed")}
            body={errorMessage(wall.error)}
            action={
              <Button variant="primary" onClick={() => void wall.refetch()}>
                {t("common.retry")}
              </Button>
            }
          />
        ) : works.length === 0 && filtered ? (
          <EmptyState
            title={t("filters.empty.title")}
            body={t("filters.empty.body")}
            action={
              <Button variant="primary" onClick={() => setFilters(NO_FILTERS)}>
                {t("filters.clear")}
              </Button>
            }
          />
        ) : works.length === 0 ? (
          <EmptyState
            art={<EmptyWallArt />}
            title={t("wall.empty.title")}
            body={readOnly ? undefined : t("wall.empty.body")}
            action={
              readOnly ? undefined : (
                <Button variant="primary" icon={<Plus size={20} />} onClick={openSheet}>
                  {t("wall.empty.action")}
                </Button>
              )
            }
          />
        ) : (
          <>
            {blocks.map((block, index) => {
              // Only the last block can run out: the ones before it are complete.
              const last = index === blocks.length - 1;
              const walled = (
                <Wall
                  works={block.works}
                  search={search}
                  {...(block.heading ? { label: block.heading.title } : {})}
                  hasMore={hasNextPage && last}
                  onNearEnd={loadMore}
                  picking={picking}
                  indexOffset={block.offset}
                />
              );
              if (!block.heading) return <div key={block.key}>{walled}</div>;
              const headingId = `wall-${block.key}`;
              if (block.heading.tag === undefined) {
                return (
                  <section key={block.key} aria-labelledby={headingId} className={index > 0 ? "mt-8" : undefined}>
                    <h2 id={headingId} className="px-1 pb-1 text-title">
                      {block.heading.title}
                    </h2>
                    {block.heading.hint ? <p className="px-1 pb-3 text-ink-muted">{block.heading.hint}</p> : null}
                    {walled}
                  </section>
                );
              }
              return (
                <section key={block.key} aria-labelledby={headingId} className={index > 0 ? "mt-5" : undefined}>
                  {/* Stays under the top bar (which is taller under a notch) while its drawings scroll past. */}
                  <h2
                    id={headingId}
                    className="sticky top-[calc(var(--bar-height)+env(safe-area-inset-top))] z-10 -mx-2 flex items-center gap-2 bg-paper/92 px-3 py-2 text-lead backdrop-blur-md sm:-mx-3 sm:px-4"
                  >
                    <TagDot color={block.heading.tag?.color} className="size-3" />
                    <span className="min-w-0 truncate">{block.heading.title}</span>
                  </h2>
                  {walled}
                </section>
              );
            })}
            {isFetchingNextPage ? (
              <div className="flex justify-center py-6">
                <Spinner label={t("wall.loadingMore")} className="text-ink-muted" />
              </div>
            ) : null}
          </>
        )}
      </div>

      {viewerOpen || readOnly || selecting ? null : <CaptureButton />}

      {selecting && !viewerOpen ? (
        <SelectionBar
          count={chosenIds.length}
          busy={busy}
          onSelectAll={() => setPicked({ search, selection: selectAll(order) })}
          onTag={() => setTagging(true)}
          onTrash={() => void trashSelected()}
          onDone={() => setPicked(null)}
        />
      ) : null}
      <TagSheet open={tagging && selecting} onOpenChange={setTagging} works={chosenWorks} />

      {dragging ? (
        <div className="animate-fade-in pointer-events-none fixed inset-0 z-30 grid place-items-center bg-scrim p-4">
          <p className="rounded-panel border-4 border-dashed border-accent bg-paper-raised px-8 py-6 text-center font-display text-title font-bold text-ink shadow-lift">
            {t("wall.dropHint")}
          </p>
        </div>
      ) : null}

      <Outlet />
    </>
  );
}
