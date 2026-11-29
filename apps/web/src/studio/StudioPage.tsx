import { Plus } from "lucide-react";
import { useCallback, useMemo } from "react";
import { Outlet, useMatch } from "react-router";

import { errorMessage } from "../api/errors";
import { useWall } from "../api/queries";
import { t } from "../messages";
import { EmptyWallArt } from "../spaces/art";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Spinner } from "../ui/Spinner";
import { useImport } from "./import/ImportContext";
import { useFileDrop } from "./import/useFileDrop";
import { Wall } from "./Wall";

/** Studio home: the wall, the way in for new drawings, and (as a child route) the viewer on top. */
export function StudioPage() {
  const wall = useWall();
  const { addFiles, openSheet } = useImport();
  const viewerOpen = useMatch("/works/:id") !== null;

  const works = useMemo(() => wall.data?.pages.flatMap((page) => page.items) ?? [], [wall.data]);

  const onDrop = useCallback(
    (files: File[]) => {
      addFiles(files);
      if (files.length > 0) openSheet();
    },
    [addFiles, openSheet],
  );
  const dragging = useFileDrop(onDrop, !viewerOpen);

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = wall;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <>
      <div className="px-2 pt-1 pb-6 sm:px-3">
        {works.length > 0 ? <h1 className="sr-only">{t("nav.studio")}</h1> : null}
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
        ) : works.length === 0 ? (
          <EmptyState
            art={<EmptyWallArt />}
            title={t("wall.empty.title")}
            body={t("wall.empty.body")}
            action={
              <Button variant="primary" icon={<Plus size={20} />} onClick={openSheet}>
                {t("wall.empty.action")}
              </Button>
            }
          />
        ) : (
          <>
            <Wall works={works} hasMore={hasNextPage} onNearEnd={loadMore} />
            {isFetchingNextPage ? (
              <div className="flex justify-center py-6">
                <Spinner label={t("wall.loadingMore")} className="text-ink-muted" />
              </div>
            ) : null}
          </>
        )}
      </div>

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
