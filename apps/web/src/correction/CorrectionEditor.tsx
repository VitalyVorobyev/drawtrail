import { ImageLayer, ImageStage, useStage, useStageDrag } from "@vitavision/stage2d";
import type { Box, StageView } from "@vitavision/stage2d";
import { Crop, RotateCw, SlidersHorizontal, Undo2 } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";

import { errorMessage } from "../api/errors";
import { useArtworkWrite } from "../api/queries";
import { deleteCorrection, putCorrection } from "../api/studio";
import type { ArtworkDetail, Page } from "../api/types";
import { cn } from "../lib/cn";
import { t } from "../messages";
import { Button } from "../ui/Button";
import { HistogramCurves } from "./HistogramCurves";
import { CORNER_NAMES, cornersForApi, defaultQuad, isValidQuad, moveCorner, quadFromCorners, topSide } from "./quad";
import type { Corner, Quad, Size } from "./quad";
import { draftFromCurves, emptyCurvesDraft, isFullFrameQuad, normalizeCurves } from "./toneCurve";
import type { HistogramData, ToneCurvesDraft } from "./toneCurve";
import { TonePreviewCanvas } from "./TonePreviewCanvas";

/** Long edge of the server's preview derivative. */
const PREVIEW_EDGE = 2000;
/** The loupe: its size on screen and how much more it magnifies than the stage. */
const LOUPE = 132;
const LOUPE_ZOOM = 3;
/** Arrow keys move a corner this many screen pixels; with Shift, ten times as far. */
const NUDGE = 1;

export type EditorTab = "crop" | "tone";

/** The photo as imported for a page: the editor always works on the uncorrected picture. */
export function sourceOf(page: Page): { size: Size; previewUrl: string } | null {
  const asset = page.assets.find((candidate) => candidate.role === "original" || candidate.role === "render");
  if (!asset?.width || !asset.height || !asset.preview_url) return null;
  return { size: { width: asset.width, height: asset.height }, previewUrl: asset.preview_url };
}

interface QuadLayerProps {
  shape: Quad;
  size: Size;
  quarterTurns: number;
  onChange: (shape: Quad) => void;
  onGrab: (index: number | null) => void;
  valid: boolean;
}

/** The outline and its four handles, drawn in the stage's image coordinates so they move with the photo. */
function QuadLayer({ shape, size, quarterTurns, onChange, onGrab, valid }: QuadLayerProps) {
  const { view, toImage, imageLength } = useStage();
  const startDrag = useStageDrag();
  const scale = view.scale;
  const points = shape.map(([x, y]) => `${x},${y}`).join(" ");
  const top = topSide(quarterTurns);
  const topFrom = shape[top];
  const topTo = shape[(top + 1) % 4];

  const nudge = (index: number, event: KeyboardEvent) => {
    const step = imageLength(event.shiftKey ? NUDGE * 10 : NUDGE);
    const moves: Record<string, Corner> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const by = moves[event.key];
    const from = shape[index];
    if (!by || !from) return;
    // The arrows belong to the corner while it has focus, not to the page behind.
    event.preventDefault();
    event.stopPropagation();
    onChange(moveCorner(shape, index, [from[0] + by[0], from[1] + by[1]], size));
  };

  return (
    <>
      <svg
        viewBox={`0 0 ${size.width} ${size.height}`}
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
        aria-hidden="true"
      >
        <path d={`M0 0H${size.width}V${size.height}H0Z M${points.replaceAll(" ", "L")}Z`} fillRule="evenodd" className="fill-scrim" />
        <polygon
          points={points}
          vectorEffect="non-scaling-stroke"
          strokeWidth={2}
          className={cn("fill-none", valid ? "stroke-stage-ink" : "stroke-danger")}
          strokeDasharray={valid ? undefined : "6 4"}
        />
        {topFrom && topTo && valid ? (
          <line
            x1={topFrom[0]}
            y1={topFrom[1]}
            x2={topTo[0]}
            y2={topTo[1]}
            vectorEffect="non-scaling-stroke"
            strokeWidth={5}
            strokeLinecap="round"
            className="stroke-highlight"
          />
        ) : null}
      </svg>
      {topFrom && topTo && valid ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-pill bg-stage-ink px-2 font-display text-small font-bold text-stage"
          style={{ left: ((topFrom[0] + topTo[0]) / 2) * scale, top: ((topFrom[1] + topTo[1]) / 2) * scale }}
        >
          {t("correction.top")}
        </span>
      ) : null}
      {shape.map(([x, y], index) => (
        <button
          key={CORNER_NAMES[index]}
          type="button"
          aria-label={t(`correction.corner.${CORNER_NAMES[index] ?? "topLeft"}`)}
          data-corner={index}
          className="group absolute grid size-14 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none place-items-center rounded-pill outline-none active:cursor-grabbing"
          style={{ left: x * scale, top: y * scale }}
          onKeyDown={(event) => nudge(index, event)}
          onPointerDown={(event) => {
            // Keep the corner where it was grabbed rather than jumping its centre under the finger.
            const grabbed = toImage({ x: event.clientX, y: event.clientY });
            const offset: Corner = [x - grabbed.x, y - grabbed.y];
            let current = shape;
            onGrab(index);
            event.currentTarget.focus({ preventScroll: true });
            startDrag(event, {
              claimsTouch: true,
              onMove: (point) => {
                current = moveCorner(current, index, [point.x + offset[0], point.y + offset[1]], size);
                onChange(current);
              },
              onEnd: () => onGrab(null),
              onCancel: () => onGrab(null),
            });
          }}
        >
          <span
            className={cn(
              "block size-6 rounded-pill border-[3px] border-stage-ink bg-accent shadow-lift transition-transform",
              "group-focus-visible:scale-125 group-focus-visible:outline-3 group-focus-visible:outline-offset-2 group-focus-visible:outline-stage-ink group-active:scale-125",
            )}
          />
        </button>
      ))}
    </>
  );
}

/** A magnified view of what is under the corner being dragged, since the finger covers it. */
function Loupe({ at, source, view, onLeft }: { at: Corner; source: { size: Size; previewUrl: string }; view: StageView; onLeft: boolean }) {
  const zoom = view.scale * LOUPE_ZOOM;
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-3 z-10 overflow-hidden rounded-pill border-4 border-stage-ink bg-stage shadow-lift",
        onLeft ? "left-3" : "right-3",
      )}
      style={{
        width: LOUPE,
        height: LOUPE,
        backgroundImage: `url("${source.previewUrl}")`,
        backgroundRepeat: "no-repeat",
        backgroundSize: `${source.size.width * zoom}px ${source.size.height * zoom}px`,
        backgroundPosition: `${LOUPE / 2 - at[0] * zoom}px ${LOUPE / 2 - at[1] * zoom}px`,
      }}
    >
      <span className="absolute top-1/2 left-0 h-px w-full bg-highlight" />
      <span className="absolute top-0 left-1/2 h-full w-px bg-highlight" />
    </div>
  );
}

export interface CorrectionEditorProps {
  page: Page;
  /** Which tab opens first. Defaults to Straighten & crop. */
  initialTab?: EditorTab;
  /** Called when the editor is done; with the work when something was saved. */
  onClose: (saved?: ArtworkDetail) => void;
}

/**
 * Unified non-destructive photo editor: Straighten & crop (four corners + quarter turns) and
 * Tone & curves (histogram + monotone cubic RGB/R/G/B curves). Stores one recipe on the page
 * (`PUT /pages/{id}/correction`); the original bytes are never modified.
 */
export function CorrectionEditor({ page, initialTab = "crop", onClose }: CorrectionEditorProps) {
  const source = useMemo(() => sourceOf(page), [page]);
  const size = source?.size ?? { width: 1, height: 1 };
  const [tab, setTab] = useState<EditorTab>(initialTab);
  const [shape, setShape] = useState<Quad>(() => (page.correction ? quadFromCorners(page.correction.corners) : null) ?? defaultQuad(size));
  const [turns, setTurns] = useState(page.correction?.quarter_turns ?? 0);
  const [curves, setCurves] = useState<ToneCurvesDraft>(() => draftFromCurves(page.correction?.curves));
  const [view, setView] = useState<StageView | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [grabbed, setGrabbed] = useState<number | null>(null);
  const [baseHistogram, setBaseHistogram] = useState<HistogramData | null>(null);
  const [liveHistogram, setLiveHistogram] = useState<HistogramData | null>(null);

  const onHistograms = useCallback((base: HistogramData | null, live: HistogramData | null) => {
    setBaseHistogram(base);
    setLiveHistogram(live);
  }, []);

  const save = useArtworkWrite(() => {
    const normalizedCurves = normalizeCurves(curves);
    return putCorrection(page.id, {
      corners: cornersForApi(shape, size),
      quarter_turns: turns,
      ...(normalizedCurves ? { curves: normalizedCurves } : {}),
    });
  });
  const reset = useArtworkWrite(() => deleteCorrection(page.id));

  const valid = isValidQuad(shape, size);
  const busy = save.isPending || reset.isPending;
  const held = grabbed === null ? undefined : shape[grabbed];
  const problem = save.isError ? errorMessage(save.error) : reset.isError ? errorMessage(reset.error) : null;

  const handleSave = () => {
    const normalizedCurves = normalizeCurves(curves);
    const isIdentity = isFullFrameQuad(shape, size) && turns === 0 && normalizedCurves === null;
    if (isIdentity) {
      if (page.correction) reset.mutate(undefined, { onSuccess: (detail) => onClose(detail) });
      else onClose();
      return;
    }
    save.mutate(undefined, { onSuccess: (detail) => onClose(detail) });
  };

  if (!source) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
        <div className="max-w-md">
          <p className="font-display text-title font-bold">{t("correction.unavailable")}</p>
          <Button variant="stage" className="mt-6" onClick={() => onClose()}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    );
  }

  const previewWidth = Math.round(size.width * Math.min(1, PREVIEW_EDGE / Math.max(size.width, size.height)));

  return (
    <section aria-label={t("correction.title")} className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col items-center gap-2 px-4 pt-3 pb-2 text-center">
        <h2 className="sr-only">{t("correction.title")}</h2>
        <div role="tablist" aria-label={t("correction.title")} className="flex gap-1 rounded-pill bg-stage-raised p-1">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "crop"}
            onClick={() => setTab("crop")}
            className={cn(
              "flex h-10 items-center gap-1.5 rounded-pill px-4 font-display text-small font-semibold transition-colors",
              tab === "crop" ? "bg-stage-ink text-stage" : "text-stage-ink-muted hover:text-stage-ink",
            )}
          >
            <Crop size={16} aria-hidden="true" />
            <span>{t("correction.tab.crop")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "tone"}
            onClick={() => setTab("tone")}
            className={cn(
              "flex h-10 items-center gap-1.5 rounded-pill px-4 font-display text-small font-semibold transition-colors",
              tab === "tone" ? "bg-stage-ink text-stage" : "text-stage-ink-muted hover:text-stage-ink",
            )}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            <span>{t("correction.tab.tone")}</span>
          </button>
        </div>
        <p className="text-small text-stage-ink-muted">{tab === "crop" ? t("correction.hint") : t("correction.tone.hint")}</p>
      </header>

      {tab === "crop" ? (
        <div className="relative min-h-0 flex-1">
          <ImageStage
            image={size}
            view={view}
            onView={(next, change) => {
              setView(next);
              setBox(change.box);
            }}
            initialView="fit"
            fit={{ padding: 36 }}
            doubleClickFit={false}
            panKeys={false}
            clamp={{ minScaleVsFit: 0.6, maxScale: 8 }}
            label={t("correction.stage")}
            className="rounded-none border-0 bg-transparent focus-visible:outline-3 focus-visible:-outline-offset-4 focus-visible:outline-stage-ink-muted focus-visible:ring-0"
          >
            <ImageLayer preview={{ src: source.previewUrl, width: previewWidth }} alt="" pixelatedAbove={8} />
            <QuadLayer shape={shape} size={size} quarterTurns={turns} onChange={setShape} onGrab={setGrabbed} valid={valid} />
          </ImageStage>
          {/* The loupe sits in the top corner away from the corner being moved. */}
          {held && view && box ? (
            <Loupe at={held} source={source} view={view} onLeft={held[0] * view.scale + view.tx > box.width / 2} />
          ) : null}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col wide:flex-row">
          <TonePreviewCanvas
            previewUrl={source.previewUrl}
            sourceSize={size}
            shape={shape}
            quarterTurns={turns}
            curves={curves}
            onHistograms={onHistograms}
          />
          <div className="max-h-[48dvh] shrink-0 overflow-y-auto wide:flex wide:max-h-none wide:items-center">
            <HistogramCurves curves={curves} onChange={setCurves} baseHistogram={baseHistogram} liveHistogram={liveHistogram} />
          </div>
        </div>
      )}

      <p
        aria-live="polite"
        className={cn("min-h-6 px-4 pt-2 text-center text-small", valid && !problem ? "text-stage-ink-muted" : "text-danger")}
      >
        {problem ?? (valid ? t("correction.kept") : t("correction.invalid"))}
      </p>

      <footer className="flex flex-wrap items-center justify-center gap-2 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {tab === "crop" ? (
          <Button variant="stage" icon={<RotateCw size={18} />} onClick={() => setTurns((current) => (current + 1) % 4)}>
            {t("correction.rotate")}
          </Button>
        ) : null}
        <Button
          variant="stage"
          icon={<Undo2 size={18} />}
          disabled={busy}
          onClick={() => {
            // With a saved recipe, reset removes it and the page shows the photo as imported again.
            if (page.correction) reset.mutate(undefined, { onSuccess: (detail) => onClose(detail) });
            else {
              setShape(defaultQuad(size));
              setTurns(0);
              setCurves(emptyCurvesDraft());
            }
          }}
        >
          {t("correction.reset")}
        </Button>
        <span className="hidden flex-1 sm:block" />
        <Button variant="stage" onClick={() => onClose()}>
          {t("common.cancel")}
        </Button>
        <Button variant="primary" disabled={!valid || busy} onClick={handleSave}>
          {t("correction.save")}
        </Button>
      </footer>
    </section>
  );
}
