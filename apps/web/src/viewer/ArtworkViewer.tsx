import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight, Heart, ImageOff, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { InfoPanel } from "../artwork/InfoPanel";
import { useAddPages } from "../artwork/PagesSection";
import { ApiError, errorMessage } from "../api/errors";
import {
  applyDetail,
  markWallsStale,
  queryKeys,
  refreshStaleWalls,
  removeFromWalls,
  summaryOf,
  useArtwork,
  useReadOnly,
  useWall,
} from "../api/queries";
import { restoreArtwork, setFavorite, trashArtwork } from "../api/studio";
import type { ArtworkDetail, ArtworkSummary, Page } from "../api/types";
import { CorrectionEditor } from "../correction/CorrectionEditor";
import { cn } from "../lib/cn";
import { ageAt, formatAge, formatPartialDate } from "../lib/dates";
import { PANEL_KEY, readStored, writeStored } from "../lib/storage";
import { t } from "../messages";
import { paths } from "../paths";
import { useProfile } from "../profile/ProfileContext";
import { ReplicaBanner } from "../shell/ReplicaBanner";
import { useWallFilters } from "../studio/filters";
import { useFileDrop } from "../studio/import/useFileDrop";
import { Button, IconButton } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import { showToast } from "../ui/toast";
import { ViewerStage } from "./ViewerStage";
import type { ViewerImage } from "./ViewerStage";

/** Types a browser can draw from the imported bytes; anything else (HEIC, TIFF) stays on the server's preview. */
const DRAWABLE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);

const WIDE = "(min-width: 1024px)";

/**
 * What the stage shows for a page. Its size and preview are of the page as shown (corrected when
 * it has a recipe). The imported bytes are offered for deep zoom only when they are the same
 * picture: a corrected page stays on its 2000 px preview, because the original is the photo
 * before straightening and the server makes no larger corrected rendition.
 */
export function pageImage(page: Page): ViewerImage | null {
  if (!page.width || !page.height || !page.preview_url) return null;
  const file = page.assets.find((candidate) => candidate.role === "original" || candidate.role === "render");
  const sameAsOriginal = page.correction === null && file !== undefined && DRAWABLE.has(file.mime_type);
  return { width: page.width, height: page.height, previewUrl: page.preview_url, originalUrl: sameAsOriginal ? file.original_url : null };
}

/** The same from the wall's summary, until the full record arrives. */
function coverImage(work: ArtworkSummary): ViewerImage | null {
  const cover = work.cover;
  if (!cover?.width || !cover.height) return null;
  return { width: cover.width, height: cover.height, previewUrl: cover.preview_url, originalUrl: null };
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("input, textarea, select, audio, [contenteditable], [data-own-arrows]") !== null;
}

/**
 * One work at its own address (`/works/:id`): the drawing on a dark stage, and beside it (under
 * it on a phone) everything known about it. Sits on top of the wall as a modal dialog, so closing
 * it returns to the same place on the wall. Left and right step through the wall in the order and
 * with the filters it has; the strip of thumbnails steps through the pages of this work.
 */
export function ArtworkViewer() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { filters, search } = useWallFilters();
  // Stepping follows the wall work by work, also when the wall shows them in sections per tag,
  // where one work can stand in several places.
  const stepping = useMemo(() => ({ ...filters, group: false }), [filters]);
  const wall = useWall(stepping);
  const [panelOpen, setPanelOpen] = useState(() => window.matchMedia(WIDE).matches && readStored(PANEL_KEY) !== "closed");

  const works = useMemo(() => wall.data?.pages.flatMap((page) => page.items) ?? [], [wall.data]);
  const index = works.findIndex((candidate) => candidate.id === id);
  const onWall = index >= 0 ? works[index] : undefined;
  const detail = useArtwork(id);
  const work = onWall ?? (detail.data ? summaryOf(detail.data) : undefined);

  const previous = index > 0 ? works[index - 1] : undefined;
  const next = index >= 0 ? works[index + 1] : undefined;

  // Load further pages of the wall on demand: when stepping gets near the end of what is loaded,
  // and when this work was opened by its address and lies further down than the wall has got to.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = wall;
  const exists = detail.data !== undefined && detail.data.trashed_at === null;
  const wanted = (index >= 0 && index >= works.length - 2) || (index < 0 && exists && wall.data !== undefined);
  useEffect(() => {
    if (wanted && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [wanted, hasNextPage, isFetchingNextPage, fetchNextPage, works.length]);
  const moreComing = wanted && hasNextPage;

  const close = useCallback(() => {
    refreshStaleWalls(client);
    void navigate({ pathname: paths.studio, search });
  }, [navigate, client, search]);
  const goTo = useCallback(
    (target: ArtworkSummary | undefined) => {
      // Replace, so Back leaves the viewer instead of replaying every drawing.
      if (target) void navigate(paths.work(target.id, search), { replace: true });
    },
    [navigate, search],
  );

  const togglePanel = () => {
    const open = !panelOpen;
    setPanelOpen(open);
    if (window.matchMedia(WIDE).matches) writeStored(PANEL_KEY, open ? "open" : "closed");
  };

  // Warm the neighbours' previews so stepping feels instant.
  const neighbourPreviews = [previous?.cover?.preview_url, next?.cover?.preview_url].filter((url) => url !== undefined).join("\n");
  useEffect(() => {
    for (const url of neighbourPreviews.split("\n")) {
      if (url) new Image().src = url;
    }
  }, [neighbourPreviews]);

  const moveToTrash = async () => {
    try {
      const trashed = await trashArtwork(id);
      client.setQueryData(queryKeys.artwork(id), trashed);
      removeFromWalls(client, id);
      markWallsStale();
      void client.invalidateQueries({ queryKey: queryKeys.trash });
      const target = next ?? previous;
      if (target) goTo(target);
      else close();
      showToast({
        message: t("trash.moved"),
        duration: 10_000,
        action: {
          label: t("common.undo"),
          run: () => {
            void restoreArtwork(id).then(
              (restored) => {
                applyDetail(client, restored);
                void client.invalidateQueries({ queryKey: queryKeys.walls });
                void client.invalidateQueries({ queryKey: queryKeys.trash });
              },
              (error: unknown) => showToast({ tone: "danger", message: errorMessage(error) }),
            );
          },
        },
      });
    } catch (error) {
      showToast({ tone: "danger", message: errorMessage(error) });
    }
  };

  const missing = detail.error instanceof ApiError && detail.error.status === 404;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            // Escape first closes what is open on top of the drawing: the details sheet on a small screen.
            if (panelOpen && !window.matchMedia(WIDE).matches && !event.defaultPrevented) {
              event.preventDefault();
              setPanelOpen(false);
            }
          }}
          className="animate-fade-in fixed inset-0 z-30 flex flex-col bg-stage text-stage-ink outline-none lg:flex-row"
        >
          {work ? (
            <WorkView
              key={work.id}
              work={work}
              detail={detail.data}
              previous={previous}
              next={next}
              moreComing={moreComing}
              panelOpen={panelOpen}
              onTogglePanel={togglePanel}
              onGoTo={goTo}
              onClose={close}
              onDelete={() => void moveToTrash()}
            />
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
              <Dialog.Title className="sr-only">{t("viewer.label")}</Dialog.Title>
              {detail.isError ? (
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
              <div className="absolute top-3 left-3">
                <IconButton label={t("viewer.back")} variant="stage" onClick={close}>
                  <ArrowLeft size={22} />
                </IconButton>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface WorkViewProps {
  work: ArtworkSummary;
  detail: ArtworkDetail | undefined;
  previous: ArtworkSummary | undefined;
  next: ArtworkSummary | undefined;
  /** The next work is being fetched. */
  moreComing: boolean;
  panelOpen: boolean;
  onTogglePanel: () => void;
  onGoTo: (target: ArtworkSummary | undefined) => void;
  onClose: () => void;
  onDelete: () => void;
}

/** One work inside the viewer. Mounted with a `key` per work, so page and editor start fresh for each. */
function WorkView({ work, detail, previous, next, moreComing, panelOpen, onTogglePanel, onGoTo, onClose, onDelete }: WorkViewProps) {
  const client = useQueryClient();
  const { profiles } = useProfile();
  const [chosenPage, setChosenPage] = useState<string | null>(null);
  const [straightening, setStraightening] = useState<string | null>(null);
  const addPages = useAddPages(work.id);
  const readOnly = useReadOnly();

  const pages = useMemo(() => detail?.pages ?? [], [detail]);
  const coverId = detail?.cover_page_id ?? pages[0]?.id ?? work.cover?.page_id ?? null;
  const page = pages.find((candidate) => candidate.id === chosenPage) ?? pages.find((candidate) => candidate.id === coverId);
  const pageIndex = page ? pages.indexOf(page) : -1;
  const editedPage = straightening ? pages.find((candidate) => candidate.id === straightening) : undefined;
  const trashed = (detail?.trashed_at ?? work.trashed_at) !== null;

  const image = page ? pageImage(page) : detail ? null : coverImage(work);
  const title = (detail?.title ?? work.title) || null;
  const artist = profiles.find((profile) => profile.id === (detail?.artist_id ?? work.artist_id));
  const date = detail?.created_date ?? work.created_date;
  const age = formatAge(ageAt(artist?.birth_date, date));
  const favorite = detail?.is_favorite ?? work.is_favorite;

  const toggleFavorite = () => {
    const wantsFavorite = !favorite;
    const set = (value: boolean) => {
      client.setQueryData<ArtworkDetail>(queryKeys.artwork(work.id), (current) => (current ? { ...current, is_favorite: value } : current));
      const known = client.getQueryData<ArtworkDetail>(queryKeys.artwork(work.id));
      if (known) applyDetail(client, known);
    };
    set(wantsFavorite);
    setFavorite(work.id, wantsFavorite).catch((error: unknown) => {
      set(!wantsFavorite);
      showToast({ tone: "danger", message: errorMessage(error) });
    });
  };

  const stepPage = useCallback(
    (by: -1 | 1) => {
      const target = pages[pageIndex + by];
      if (target) setChosenPage(target.id);
    },
    [pages, pageIndex],
  );

  const busy = straightening !== null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (busy || event.altKey || event.ctrlKey || event.metaKey || isTyping(event.target)) return;
      if (event.key === "ArrowLeft") onGoTo(previous);
      else if (event.key === "ArrowRight") onGoTo(next);
      else if (event.key === "PageUp") stepPage(-1);
      else if (event.key === "PageDown") stepPage(1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onGoTo, previous, next, stepPage]);

  // Pictures dropped on a work become its next pages.
  const { add } = addPages;
  const dropping = useFileDrop(
    useCallback((files: File[]) => void add(files), [add]),
    detail !== undefined && !trashed && !busy && !readOnly,
  );

  const restore = () => {
    void restoreArtwork(work.id).then(
      (restored) => {
        applyDetail(client, restored);
        void client.invalidateQueries({ queryKey: queryKeys.walls });
        void client.invalidateQueries({ queryKey: queryKeys.trash });
      },
      (error: unknown) => showToast({ tone: "danger", message: errorMessage(error) }),
    );
  };

  if (editedPage) {
    return (
      <>
        <Dialog.Title className="sr-only">{title ?? t("viewer.untitled")}</Dialog.Title>
        <CorrectionEditor
          page={editedPage}
          onClose={(saved) => {
            setStraightening(null);
            if (saved) showToast({ tone: "ok", message: t("correction.saved") });
          }}
        />
      </>
    );
  }

  const showPanel = panelOpen && detail !== undefined && !trashed;

  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ReplicaBanner onStage />
        <div className="relative flex min-h-0 flex-1 flex-col">
          {image ? (
            <ViewerStage
              // A new picture (another page, or the same page straightened) opens at fit.
              key={image.previewUrl}
              image={image}
              alt={title ?? t("wall.tile.untitled")}
              onSwipe={(direction) => onGoTo(direction === 1 ? next : previous)}
            />
          ) : (
            <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
              <div className="max-w-md">
                <ImageOff aria-hidden="true" size={40} className="mx-auto mb-4 text-stage-ink-muted" />
                <p className="font-display text-title font-bold">{t("viewer.noImage.title")}</p>
                <p className="mt-2 text-stage-ink-muted">{t("viewer.noImage.body")}</p>
              </div>
            </div>
          )}

          <div className="absolute top-3 left-3">
            <IconButton label={t("viewer.back")} variant="stage" onClick={onClose}>
              <ArrowLeft size={22} />
            </IconButton>
          </div>

          {dropping ? (
            <div className="animate-fade-in pointer-events-none absolute inset-0 z-10 grid place-items-center bg-scrim p-4">
              <p className="rounded-panel border-4 border-dashed border-stage-ink bg-stage-raised px-8 py-6 text-center font-display text-title font-bold">
                {t("pages.dropHint")}
              </p>
            </div>
          ) : null}
        </div>

        {trashed ? (
          <div
            role="status"
            className="mx-3 flex flex-wrap items-center justify-center gap-3 rounded-control bg-stage-raised px-4 py-2 text-center"
          >
            <span>{t("trash.inTrash")}</span>
            {readOnly ? null : (
              <Button variant="stage" size="sm" className="border-2 border-stage-ink-muted" onClick={restore}>
                {t("trash.restore")}
              </Button>
            )}
          </div>
        ) : null}

        {pages.length > 1 ? (
          <nav aria-label={t("pages.strip")} data-own-arrows="" className="flex items-center gap-2 px-3 pt-2">
            <p aria-live="polite" className="shrink-0 font-display text-small font-semibold text-stage-ink-muted">
              {t("pages.position", { number: pageIndex + 1, total: pages.length })}
            </p>
            <ol className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto p-1">
              {pages.map((candidate, at) => (
                <li key={candidate.id} className="shrink-0">
                  <button
                    type="button"
                    aria-label={
                      candidate.label
                        ? t("pages.showLabelled", { number: at + 1, label: candidate.label })
                        : t("pages.show", { name: t("pages.number", { number: at + 1 }) })
                    }
                    aria-current={candidate === page ? "true" : undefined}
                    onClick={() => setChosenPage(candidate.id)}
                    className={cn(
                      "block size-12 overflow-hidden rounded-sheet bg-stage-raised outline-offset-2 focus-visible:outline-stage-ink",
                      candidate === page ? "outline-3 outline-highlight" : "opacity-70 hover:opacity-100",
                    )}
                  >
                    {candidate.thumbnail_url ? (
                      <img src={candidate.thumbnail_url} alt="" draggable={false} className="size-full object-cover" />
                    ) : null}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        ) : null}

        <footer className="flex items-center gap-1.5 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:gap-2 sm:px-4">
          <div className="min-w-0 flex-1">
            <Dialog.Title className="truncate text-lead">
              {title ?? <span className="font-medium text-stage-ink-muted">{t("viewer.untitled")}</span>}
            </Dialog.Title>
            <p className="flex flex-wrap gap-x-3 text-small text-stage-ink-muted">
              <span>{t("viewer.by", { name: artist?.display_name ?? t("viewer.unknownArtist") })}</span>
              <span>{formatPartialDate(date)}</span>
              {age ? <span>{age}</span> : null}
            </p>
          </div>
          {trashed ? null : (
            <>
              <IconButton
                disabled={readOnly}
                label={favorite ? t("favorite.remove") : t("favorite.add")}
                aria-pressed={favorite}
                variant="stage"
                className={cn(favorite && "text-highlight! hover:text-stage!")}
                onClick={toggleFavorite}
              >
                <Heart size={22} fill={favorite ? "currentColor" : "none"} />
              </IconButton>
              <IconButton
                label={panelOpen ? t("viewer.hideDetails") : t("viewer.showDetails")}
                aria-expanded={showPanel}
                variant="stage"
                disabled={detail === undefined}
                onClick={onTogglePanel}
              >
                {panelOpen ? <PanelRightClose size={22} /> : <PanelRightOpen size={22} />}
              </IconButton>
            </>
          )}
          <IconButton label={t("viewer.previous")} variant="stage" disabled={!previous} onClick={() => onGoTo(previous)}>
            <ChevronLeft size={24} />
          </IconButton>
          <IconButton
            label={t("viewer.next")}
            variant="stage"
            disabled={!next}
            aria-busy={!next && moreComing}
            onClick={() => onGoTo(next)}
          >
            <ChevronRight size={24} />
          </IconButton>
        </footer>
      </div>

      {showPanel ? (
        <aside
          aria-label={t("viewer.details")}
          className={cn(
            "z-20 flex flex-col bg-paper-raised text-ink",
            // Under the drawing on a phone or an upright tablet: the stage shrinks and refits, so the picture stays in view.
            "max-lg:animate-sheet-up max-lg:h-[58dvh] max-lg:shrink-0 max-lg:rounded-t-panel max-lg:pb-[env(safe-area-inset-bottom)]",
            "lg:w-[26rem] lg:shrink-0",
          )}
        >
          <div className="flex items-center justify-between py-1 pr-2 pl-4 lg:hidden">
            <span aria-hidden="true" className="mx-auto h-1.5 w-10 translate-x-5 rounded-pill bg-line" />
            <IconButton label={t("viewer.hideDetails")} onClick={onTogglePanel}>
              <X size={22} />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <InfoPanel
              detail={detail}
              currentPageId={page?.id ?? null}
              onSelectPage={setChosenPage}
              onStraighten={setStraightening}
              onDelete={onDelete}
              addPages={addPages}
              readOnly={readOnly}
            />
          </div>
        </aside>
      ) : null}
    </>
  );
}
