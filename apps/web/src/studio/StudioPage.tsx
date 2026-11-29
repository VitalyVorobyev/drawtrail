import { Plus } from "lucide-react";
import { useCallback, useMemo } from "react";
import { Outlet, useMatch } from "react-router";

import { errorMessage } from "../api/errors";
import { useReadOnly, useWall } from "../api/queries";
import type { ArtworkSummary } from "../api/types";
import { t } from "../messages";
import { EmptyWallArt } from "../spaces/art";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Spinner } from "../ui/Spinner";
import { CaptureButton } from "./capture/CaptureButton";
import { isFiltered, useWallFilters } from "./filters";
import { useImport } from "./import/ImportContext";
import { useFileDrop } from "./import/useFileDrop";
import { Wall } from "./Wall";
import { WallFilterBar } from "./WallFilterBar";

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

/** Studio home: the wall, the way in for new drawings, and (as a child route) the artwork page on top. */
export function StudioPage() {
  const { filters, search, setFilters } = useWallFilters();
  const wall = useWall(filters);
  const { addFiles, openSheet } = useImport();
  const viewerOpen = useMatch("/works/:id") !== null;
  const readOnly = useReadOnly();

  const works = useMemo(() => wall.data?.pages.flatMap((page) => page.items) ?? [], [wall.data]);
  const groups = useMemo(() => (filters.sort === "created" ? splitByKnownDate(works) : null), [filters.sort, works]);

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
  const showBar = works.length > 0 || filtered || filters.sort !== "imported";

  return (
    <>
      <div className="px-2 pt-1 pb-6 sm:px-3">
        {works.length > 0 || showBar ? <h1 className="sr-only">{t("nav.studio")}</h1> : null}
        {showBar ? <WallFilterBar filters={filters} onChange={setFilters} /> : null}
        {wall.isPending ? (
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
              <Button variant="primary" onClick={() => setFilters({ favorite: false, artist: null, tag: null })}>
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
            {groups ? (
              <>
                {groups.dated.length > 0 ? (
                  <Wall works={groups.dated} search={search} hasMore={hasNextPage && groups.undated.length === 0} onNearEnd={loadMore} />
                ) : null}
                {groups.undated.length > 0 ? (
                  <section aria-labelledby="wall-undated" className={groups.dated.length > 0 ? "mt-8" : undefined}>
                    <h2 id="wall-undated" className="px-1 pb-1 text-title">
                      {t("wall.undated.title")}
                    </h2>
                    <p className="px-1 pb-3 text-ink-muted">{t("wall.undated.hint")}</p>
                    <Wall
                      works={groups.undated}
                      search={search}
                      label={t("wall.undated.title")}
                      hasMore={hasNextPage}
                      onNearEnd={loadMore}
                    />
                  </section>
                ) : null}
              </>
            ) : (
              <Wall works={works} search={search} hasMore={hasNextPage} onNearEnd={loadMore} />
            )}
            {isFetchingNextPage ? (
              <div className="flex justify-center py-6">
                <Spinner label={t("wall.loadingMore")} className="text-ink-muted" />
              </div>
            ) : null}
          </>
        )}
      </div>

      {viewerOpen || readOnly ? null : <CaptureButton />}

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
