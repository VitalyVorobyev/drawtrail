import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Heart,
  ImageOff,
  PanelRightClose,
  PanelRightOpen,
  SlidersHorizontal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent, ReactNode } from "react";

import { InfoPanel } from "../artwork/InfoPanel";
import { CorrectionEditor } from "../correction/LazyCorrectionEditor";
import { useAddPages } from "../artwork/PagesSection";
import { useReadOnly, useReadOnlyVisitor } from "../api/queries";
import type { ArtworkDetail, ArtworkSummary } from "../api/types";
import { cn } from "../lib/cn";
import { ageAt, formatAge, formatPartialDate } from "../lib/dates";
import { WIDE, useMedia } from "../lib/media";
import { t } from "../messages";
import { useProfile } from "../profile/ProfileContext";
import { ReplicaBanner } from "../shell/ReplicaBanner";
import { useFileDrop } from "../studio/import/useFileDrop";
import { useTrash } from "../studio/useTrash";
import { Button, IconButton } from "../ui/Button";
import { DropOverlay } from "../ui/DropOverlay";
import { RestingSheet } from "../ui/RestingSheet";
import { showToast } from "../ui/toast";
import { shouldCommitVerticalSwipe } from "./gestures";
import { PageStrip } from "./PageStrip";
import { coverImage, pageImage } from "./pageImage";
import { useFavorite } from "./useFavorite";
import { ViewerStage } from "./ViewerStage";

/** `closed`; else the details are showing: on a phone at one of the sheet's two rests, on a wide screen beside the drawing. */
export type PanelState = "closed" | "peek" | "expanded";

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("input, textarea, select, audio, [contenteditable], [data-own-arrows]") !== null;
}

export interface WorkViewProps {
  work: ArtworkSummary;
  detail: ArtworkDetail | undefined;
  previous: ArtworkSummary | undefined;
  next: ArtworkSummary | undefined;
  /** The next work is being fetched. */
  moreComing: boolean;
  panel: PanelState;
  onPanel: (panel: PanelState) => void;
  onGoTo: (target: ArtworkSummary | undefined) => void;
  onClose: () => void;
}

/** One work inside the viewer. Mounted with a `key` per work, so page and editor start fresh for each. */
export function WorkView({ work, detail, previous, next, moreComing, panel, onPanel, onGoTo, onClose }: WorkViewProps) {
  const { profiles } = useProfile();
  const { trash, restore } = useTrash();
  const [chosenPage, setChosenPage] = useState<string | null>(null);
  const [straightening, setStraightening] = useState<string | null>(null);
  const footerPress = useRef<{ y: number; at: number } | null>(null);
  const addPages = useAddPages(work.id);
  const readOnly = useReadOnly();
  const readOnlyVisitor = useReadOnlyVisitor();
  const wide = useMedia(WIDE);

  const pages = useMemo(() => detail?.pages ?? [], [detail]);
  const coverId = detail?.cover_page_id ?? pages[0]?.id ?? work.cover?.page_id ?? null;
  const page = pages.find((candidate) => candidate.id === chosenPage) ?? pages.find((candidate) => candidate.id === coverId);
  const pageIndex = page ? pages.indexOf(page) : -1;
  const editedPage = straightening ? pages.find((candidate) => candidate.id === straightening) : undefined;
  const trashed = (detail?.trashed_at ?? work.trashed_at) !== null;

  const image = page ? pageImage(page, { allowOriginal: !readOnlyVisitor }) : detail ? null : coverImage(work);
  const title = (detail?.title ?? work.title) || null;
  const artist = profiles.find((profile) => profile.id === (detail?.artist_id ?? work.artist_id));
  const date = detail?.created_date ?? work.created_date;
  const age = formatAge(ageAt(artist?.birth_date, date));
  const favorite = detail?.is_favorite ?? work.is_favorite;
  const toggleFavorite = useFavorite(work.id, favorite);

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
    useCallback((files: File[]) => add(files), [add]),
    detail !== undefined && !trashed && !busy && !readOnly,
  );

  const moveToTrash = async () => {
    const moved = await trash([work.id], { message: () => t("trash.moved"), deferWalls: true });
    if (moved.length === 0) return;
    const target = next ?? previous;
    if (target) onGoTo(target);
    else onClose();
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

  const showPanel = panel !== "closed" && detail !== undefined && !trashed;
  // Under the sheet on a phone the panel already says title and date: the bar keeps just its buttons.
  const textInPanel = showPanel && !wide;
  const canTogglePhonePanel = !wide && detail !== undefined && !trashed;

  const onVerticalSwipe = (dir: -1 | 1) => {
    if (dir === -1) onPanel(panel === "closed" ? "peek" : "expanded");
    else if (panel === "expanded") onPanel("peek");
    else if (panel === "peek") onPanel("closed");
  };

  const onFooterPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!canTogglePhonePanel || event.pointerType === "mouse") return;
    footerPress.current = { y: event.clientY, at: event.timeStamp };
  };

  const onFooterPointerUp = (event: PointerEvent<HTMLElement>) => {
    const start = footerPress.current;
    footerPress.current = null;
    if (!start || !canTogglePhonePanel) return;
    const dir = shouldCommitVerticalSwipe(event.clientY - start.y, event.timeStamp - start.at);
    if (dir !== 0) onVerticalSwipe(dir);
  };

  const titleContent = (
    <>
      <Dialog.Title className={cn("truncate text-lead", textInPanel && "sr-only")}>
        {title ?? <span className="font-medium text-stage-ink-muted">{t("viewer.untitled")}</span>}
      </Dialog.Title>
      <p className={cn("flex flex-wrap gap-x-3 text-small text-stage-ink-muted", textInPanel && "hidden")}>
        <span>{t("viewer.by", { name: artist?.display_name ?? t("viewer.unknownArtist") })}</span>
        <span>{formatPartialDate(date)}</span>
        {age ? <span>{age}</span> : null}
      </p>
    </>
  );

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
              hasPrevious={Boolean(previous)}
              hasNext={Boolean(next)}
              previousPreviewUrl={previous?.cover?.preview_url ?? null}
              nextPreviewUrl={next?.cover?.preview_url ?? null}
              onSwipe={(direction) => onGoTo(direction === 1 ? next : previous)}
              onSingleTap={canTogglePhonePanel ? () => onPanel(panel === "closed" ? "peek" : "closed") : undefined}
              onVerticalSwipe={canTogglePhonePanel ? onVerticalSwipe : undefined}
              canSwipeUp={panel !== "expanded"}
              canSwipeDown={panel !== "closed"}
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

          {dropping ? <DropOverlay surface="stage" message={t("pages.dropHint")} /> : null}
        </div>

        {trashed ? (
          <div
            role="status"
            className="mx-3 flex flex-wrap items-center justify-center gap-3 rounded-control bg-stage-raised px-4 py-2 text-center"
          >
            <span>{t("trash.inTrash")}</span>
            {readOnly ? null : (
              <Button variant="stage" size="sm" className="border-2 border-stage-ink-muted" onClick={() => void restore([work.id])}>
                {t("trash.restore")}
              </Button>
            )}
          </div>
        ) : null}

        <PageStrip pages={pages} current={page} onChoose={setChosenPage} />

        <footer
          onPointerDown={onFooterPointerDown}
          onPointerUp={onFooterPointerUp}
          onPointerCancel={() => {
            footerPress.current = null;
          }}
          className={cn(
            "flex items-center gap-1 px-3 pt-2 sm:gap-2 sm:px-4",
            // Below the bar sits the sheet, which minds the home indicator itself.
            textInPanel ? "pb-1" : "pb-[max(0.75rem,env(safe-area-inset-bottom))]",
          )}
        >
          {canTogglePhonePanel && panel === "closed" ? (
            <div className="relative -mx-1.5 flex min-w-0 flex-1 items-center gap-1.5 rounded-control px-1.5 py-1 hover:bg-stage-raised">
              <div className="min-w-0 flex-1">{titleContent}</div>
              <ChevronUp size={18} aria-hidden="true" className="shrink-0 text-stage-ink-muted" />
              <button
                type="button"
                aria-label={t("viewer.openDetailsBar")}
                onClick={() => onPanel("peek")}
                className="absolute inset-0 rounded-control focus-visible:outline-stage-ink"
              />
            </div>
          ) : (
            <div className="min-w-0 flex-1">{titleContent}</div>
          )}
          {trashed ? null : (
            <>
              {!readOnly && page ? (
                <IconButton label={t("correction.open")} variant="stage" onClick={() => setStraightening(page.id)}>
                  <SlidersHorizontal size={20} />
                </IconButton>
              ) : null}
              {showPanel || readOnlyVisitor ? null : (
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
              )}
              <IconButton
                label={panel !== "closed" ? t("viewer.hideDetails") : t("viewer.showDetails")}
                aria-expanded={showPanel}
                variant="stage"
                disabled={detail === undefined}
                onClick={() => onPanel(panel === "closed" ? "peek" : "closed")}
              >
                {panel !== "closed" ? <PanelRightClose size={22} /> : <PanelRightOpen size={22} />}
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
        <InfoPanelFrame wide={wide} panel={panel} onPanel={onPanel}>
          <InfoPanel
            detail={detail}
            currentPageId={page?.id ?? null}
            onSelectPage={setChosenPage}
            onStraighten={setStraightening}
            onDelete={() => void moveToTrash()}
            addPages={addPages}
            favorite={favorite}
            onToggleFavorite={toggleFavorite}
            onOpenMore={() => onPanel("expanded")}
            readOnly={readOnly}
            hideFavorite={readOnlyVisitor}
          />
        </InfoPanelFrame>
      ) : null}
    </>
  );
}

interface InfoPanelFrameProps {
  wide: boolean;
  panel: PanelState;
  onPanel: (panel: PanelState) => void;
  children: ReactNode;
}

/** Beside the drawing on a wide screen; a bottom sheet with a peek and an expanded rest under it on a phone. */
function InfoPanelFrame({ wide, panel, onPanel, children }: InfoPanelFrameProps) {
  if (wide) {
    return (
      <aside aria-label={t("viewer.details")} className="z-20 flex w-[26rem] shrink-0 flex-col bg-paper-raised text-ink">
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-4 sm:pt-5">{children}</div>
      </aside>
    );
  }
  return (
    <RestingSheet label={t("viewer.details")} rest={panel === "expanded" ? "expanded" : "peek"} onRest={onPanel}>
      {children}
    </RestingSheet>
  );
}
