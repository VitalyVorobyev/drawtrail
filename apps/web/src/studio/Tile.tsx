import { ImageOff } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import type { ArtworkSummary } from "../api/types";
import { formatPartialDate } from "../lib/dates";
import { t } from "../messages";
import { paths } from "../paths";
import { needsPreview } from "./wallLayout";

export interface TileProps {
  work: ArtworkSummary;
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * One work on the wall: a link to its page, sized by the layout before its image arrives.
 * A work without a usable thumbnail (a file the server cannot decode) still gets a tile.
 */
export function Tile({ work, left, top, width, height }: TileProps) {
  const [broken, setBroken] = useState(false);
  const cover = work.cover;
  const size = cover?.width && cover.height ? { width: cover.width, height: cover.height } : null;
  const showImage = cover !== null && size !== null && !broken;
  const src = cover && size && needsPreview(size, { width, height }, window.devicePixelRatio) ? cover.preview_url : cover?.thumbnail_url;
  const label = t("wall.tile.label", { title: work.title ?? t("wall.tile.untitled"), date: formatPartialDate(work.created_date) });

  return (
    <li className="absolute" style={{ left, top, width, height }}>
      <Link
        to={paths.work(work.id)}
        aria-label={label}
        className="group block size-full overflow-hidden rounded-sheet bg-paper-sunk outline-offset-2 hover:outline-3 hover:outline-accent"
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
      </Link>
    </li>
  );
}
