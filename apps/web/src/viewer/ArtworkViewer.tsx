import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, ChevronLeft, ChevronRight, ImageOff } from "lucide-react";
import { useCallback, useEffect, useMemo } from "react";
import { useNavigate, useParams } from "react-router";

import { ApiError, errorMessage } from "../api/errors";
import { summaryOf, useArtwork, useWall } from "../api/queries";
import type { ArtworkDetail, ArtworkSummary } from "../api/types";
import { formatPartialDate } from "../lib/dates";
import { t } from "../messages";
import { originalUrl, paths } from "../paths";
import { useProfile } from "../profile/ProfileContext";
import { Button, IconButton } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { ViewerStage } from "./ViewerStage";
import type { ViewerImage } from "./ViewerStage";

/**
 * What the stage shows. The cover's size and preview are of the page as shown (corrected when it
 * has a recipe), while the original file is the photo as imported, so the original is offered
 * for deep zoom only once the full record says the page has no correction.
 */
function viewerImage(work: ArtworkSummary, detail: ArtworkDetail | undefined): ViewerImage | null {
  const cover = work.cover;
  if (!cover?.width || !cover.height) return null;
  const page = detail?.pages.find((candidate) => candidate.id === cover.page_id);
  const untouched = page !== undefined && page.correction === null;
  return {
    width: cover.width,
    height: cover.height,
    previewUrl: cover.preview_url,
    originalUrl: untouched ? originalUrl(cover.sha256) : null,
  };
}

/**
 * One work, full screen, at its own address (`/works/:id`). Sits on top of the wall as a modal
 * dialog, so closing it returns to the same place on the wall. Left and right step through
 * the wall's order; read-only for now (editing is M1-5).
 */
export function ArtworkViewer() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { profiles } = useProfile();
  const wall = useWall();

  const works = useMemo(() => wall.data?.pages.flatMap((page) => page.items) ?? [], [wall.data]);
  const index = works.findIndex((candidate) => candidate.id === id);
  const onWall = index >= 0 ? works[index] : undefined;
  // The full record: says whether the original may be shown, and is all there is for a deep
  // link to a work further down than the wall has loaded.
  const detail = useArtwork(id);
  const work = onWall ?? (detail.data ? summaryOf(detail.data) : undefined);

  const previous = index > 0 ? works[index - 1] : undefined;
  const next = index >= 0 ? works[index + 1] : undefined;

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = wall;
  const nearEnd = index >= 0 && index >= works.length - 2;
  useEffect(() => {
    if (nearEnd && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [nearEnd, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const close = useCallback(() => void navigate(paths.studio), [navigate]);
  const goTo = useCallback(
    (target: ArtworkSummary | undefined) => {
      // Replace, so Back leaves the viewer instead of replaying every drawing.
      if (target) void navigate(paths.work(target.id), { replace: true });
    },
    [navigate],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft") goTo(previous);
      else if (event.key === "ArrowRight") goTo(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goTo, previous, next]);

  // Warm the neighbours' previews so stepping feels instant.
  const neighbourPreviews = [previous?.cover?.preview_url, next?.cover?.preview_url].filter((url) => url !== undefined).join("\n");
  useEffect(() => {
    for (const url of neighbourPreviews.split("\n")) {
      if (url) new Image().src = url;
    }
  }, [neighbourPreviews]);

  const image = work ? viewerImage(work, detail.data) : null;
  const title = work?.title ?? null;
  const artist = work ? (profiles.find((profile) => profile.id === work.artist_id)?.display_name ?? t("viewer.unknownArtist")) : null;
  const missing = detail.error instanceof ApiError && detail.error.status === 404;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          className="animate-fade-in fixed inset-0 z-30 flex flex-col bg-stage text-stage-ink outline-none"
        >
          {work && image ? (
            <ViewerStage
              key={work.id}
              image={image}
              alt={title ?? t("wall.tile.untitled")}
              onSwipe={(direction) => goTo(direction === 1 ? next : previous)}
            />
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
              {work ? (
                <div className="max-w-md">
                  <ImageOff aria-hidden="true" size={40} className="mx-auto mb-4 text-stage-ink-muted" />
                  <p className="font-display text-title font-bold">{t("viewer.noImage.title")}</p>
                  <p className="mt-2 text-stage-ink-muted">{t("viewer.noImage.body")}</p>
                </div>
              ) : detail.isError ? (
                <div className="max-w-md">
                  <p className="font-display text-title font-bold">{missing ? t("viewer.notFound.title") : t("viewer.loadFailed")}</p>
                  <p className="mt-2 mb-6 text-stage-ink-muted">{missing ? t("viewer.notFound.body") : errorMessage(detail.error)}</p>
                  <Button variant="stage" onClick={close}>
                    {t("viewer.back")}
                  </Button>
                </div>
              ) : (
                <Spinner label={t("common.loading")} className="text-stage-ink-muted" />
              )}
            </div>
          )}

          <div className="absolute top-3 left-3">
            <IconButton label={t("viewer.back")} variant="stage" onClick={close}>
              <ArrowLeft size={22} />
            </IconButton>
          </div>

          <footer className="flex items-center gap-2 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="truncate text-lead">
                {title ?? <span className="font-medium text-stage-ink-muted">{work ? t("viewer.untitled") : t("viewer.label")}</span>}
              </Dialog.Title>
              {work && artist ? (
                <p className="flex flex-wrap gap-x-4 text-small text-stage-ink-muted">
                  <span>{t("viewer.by", { name: artist })}</span>
                  <span>{formatPartialDate(work.created_date)}</span>
                </p>
              ) : null}
            </div>
            <IconButton label={t("viewer.previous")} variant="stage" disabled={!previous} onClick={() => goTo(previous)}>
              <ChevronLeft size={24} />
            </IconButton>
            <IconButton label={t("viewer.next")} variant="stage" disabled={!next} onClick={() => goTo(next)}>
              <ChevronRight size={24} />
            </IconButton>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
