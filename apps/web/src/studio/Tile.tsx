import { Heart, ImageOff, Layers } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import type { ArtworkSummary } from "../api/types";
import { formatPartialDate } from "../lib/dates";
import { t } from "../messages";
import { paths } from "../paths";
import { needsPreview } from "./wallLayout";

export interface TileProps {
  work: ArtworkSummary;
  /** The wall's filters as a query string, kept in the work's address. */
  search?: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * One work on the wall: a link to its page, sized by the layout before its image arrives.
 * A work without a usable thumbnail (a file the server cannot decode) still gets a tile.
 */
export function Tile({ work, search = "", left, top, width, height }: TileProps) {
  const [broken, setBroken] = useState(false);
  const cover = work.cover;
  const size = cover?.width && cover.height ? { width: cover.width, height: cover.height } : null;
  const showImage = cover !== null && size !== null && !broken;
  const src = cover && size && needsPreview(size, { width, height }, window.devicePixelRatio) ? cover.preview_url : cover?.thumbnail_url;
  const named = { title: work.title ?? t("wall.tile.untitled"), date: formatPartialDate(work.created_date) };
  const label = work.page_count > 1 ? t("wall.tile.labelPages", { ...named, pages: work.page_count }) : t("wall.tile.label", named);

  return (
    <li className="absolute" style={{ left, top, width, height }}>
      <Link
        to={paths.work(work.id, search)}
        aria-label={label}
        className="group relative block size-full overflow-hidden rounded-sheet bg-paper-sunk outline-offset-2 hover:outline-3 hover:outline-accent"
      >
        {showImage ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setBroken(true)}
            className="size-full object-cover"
          />
        ) : (
          <span data-no-preview="" className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-ink-muted">
            <ImageOff aria-hidden="true" size={22} />
            <span className="text-small">{t("wall.tile.noPreview")}</span>
          </span>
        )}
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
      </Link>
    </li>
  );
}
