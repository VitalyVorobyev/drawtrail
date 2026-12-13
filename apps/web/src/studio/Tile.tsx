import { Check, Heart, ImageOff, Layers } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import type { ArtworkSummary } from "../api/types";
import { cn } from "../lib/cn";
import { formatPartialDate } from "../lib/dates";
import { t } from "../messages";
import { paths } from "../paths";
import { useLongPress } from "./useLongPress";
import { needsPreview } from "./wallLayout";

/** Picking works on the wall, as one tile sees it. */
export interface TilePicking {
  /** The wall is in select mode: a tap picks instead of opening. */
  active: boolean;
  picked: boolean;
  /** A tap or a key press in select mode; `range` when Shift was held. */
  onPick: (range: boolean) => void;
  /** A long press outside select mode, which starts it with this work. Left out where nothing may be changed. */
  onLongPress?: (() => void) | undefined;
}

export interface TileProps {
  work: ArtworkSummary;
  /** The wall's filters as a query string, kept in the work's address. */
  search?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  picking?: TilePicking | undefined;
}

const frame =
  "group relative block size-full overflow-hidden rounded-sheet bg-paper-sunk outline-offset-2 hover:outline-3 hover:outline-accent focus-visible:z-10 focus-visible:outline-4 focus-visible:-outline-offset-4 focus-visible:outline-accent";
// A long press belongs to the app: no text selection, no link preview from the system.
const pressable = "select-none [-webkit-touch-callout:none]";

/**
 * One work on the wall: a link to its page, sized by the layout before its image arrives.
 * A work without a usable thumbnail (a file the server cannot decode) still gets a tile.
 * In select mode the same tile is a toggle button instead.
 */
export function Tile({ work, search = "", left, top, width, height, picking }: TileProps) {
  const [broken, setBroken] = useState(false);
  const longPress = useLongPress(picking?.active ? undefined : picking?.onLongPress);
  const cover = work.cover;
  const size = cover?.width && cover.height ? { width: cover.width, height: cover.height } : null;
  const showImage = cover !== null && size !== null && !broken;
  const src = cover && size && needsPreview(size, { width, height }, window.devicePixelRatio) ? cover.preview_url : cover?.thumbnail_url;
  const named = { title: work.title ?? t("wall.tile.untitled"), date: formatPartialDate(work.created_date) };
  const label = work.page_count > 1 ? t("wall.tile.labelPages", { ...named, pages: work.page_count }) : t("wall.tile.label", named);
  const selecting = picking?.active === true;
  const picked = selecting && picking.picked;

  const content = (
    <>
      {showImage ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
          className={cn("size-full object-cover transition-transform duration-150", picked && "scale-[0.86] rounded-sheet")}
        />
      ) : (
        <span data-no-preview="" className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-ink-muted">
          <ImageOff aria-hidden="true" size={22} />
          <span className="text-small">{t("wall.tile.noPreview")}</span>
        </span>
      )}
      {selecting ? (
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-pill border-2",
            picked ? "border-accent bg-accent text-accent-ink" : "border-stage-ink bg-stage/45 text-transparent",
          )}
        >
          <Check size={15} strokeWidth={3} />
        </span>
      ) : null}
      {work.is_favorite || work.page_count > 1 ? (
        <span
          aria-hidden="true"
          className="absolute right-1 bottom-1 flex items-center gap-1 rounded-pill bg-stage/80 px-1.5 py-0.5 text-small font-semibold text-stage-ink"
        >
          {work.page_count > 1 ? (
            <>
              <Layers size={13} />
              {work.page_count}
            </>
          ) : null}
          {work.is_favorite ? <Heart size={13} fill="currentColor" /> : null}
        </span>
      ) : null}
    </>
  );

  return (
    <li className="absolute" style={{ left, top, width, height }}>
      {selecting ? (
        <button
          type="button"
          aria-pressed={picked}
          aria-label={label}
          onClick={(event) => picking.onPick(event.shiftKey)}
          className={cn(frame, pressable, picked && "bg-accent-soft outline-3 -outline-offset-3 outline-accent")}
          // The long press that started select mode ends on this button, which took the link's
          // place under the finger: the same handlers swallow that one tap here.
          {...longPress}
        >
          {content}
        </button>
      ) : (
        <Link to={paths.work(work.id, search)} aria-label={label} draggable={false} className={cn(frame, pressable)} {...longPress}>
          {content}
        </Link>
      )}
    </li>
  );
}
