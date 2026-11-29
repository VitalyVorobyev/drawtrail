import { useEffect, useMemo, useRef } from "react";

import type { ArtworkSummary } from "../api/types";
import { t } from "../messages";
import { Tile } from "./Tile";
import { useWallViewport } from "./useWallViewport";
import { layoutWall, targetRowHeight, tileAspect, visibleRows } from "./wallLayout";

/** Space between drawings, in CSS pixels. */
export const WALL_GAP = 6;
/** Ask for the next page when this many rows are left below the screen. */
const ROWS_AHEAD = 6;

/** Picking works, as the page tells a wall. Places are counted across every wall of the page. */
export interface WallPicking {
  /** Select mode is on. */
  active: boolean;
  ids: ReadonlySet<string>;
  onPick: (index: number, range: boolean) => void;
  /** Starts select mode from a long press. Left out where nothing may be changed. */
  onLongPress?: ((index: number) => void) | undefined;
}

export interface WallProps {
  works: readonly ArtworkSummary[];
  /** The wall's filters as a query string, carried into each work's address. */
  search?: string;
  /** The list's name, when a page shows more than one. */
  label?: string;
  /** There are more works on the server. */
  hasMore: boolean;
  /** Called when the visible rows get near the end of what is loaded. */
  onNearEnd: () => void;
  picking?: WallPicking | undefined;
  /** Where this wall's first work stands among all the works the page shows. */
  indexOffset?: number;
}

/**
 * The wall: justified rows of drawings that scroll with the page.
 *
 * Every row is positioned from the works' known pixel sizes, so nothing moves when images
 * arrive, and only the rows near the screen are in the document, so a wall of thousands
 * costs the same as a wall of dozens.
 */
export function Wall({ works, search = "", label, hasMore, onNearEnd, picking, indexOffset = 0 }: WallProps) {
  const ref = useRef<HTMLUListElement>(null);
  const { width, top, bottom } = useWallViewport(ref);

  const layout = useMemo(
    () =>
      layoutWall(
        works.map((work) => tileAspect(work.cover)),
        { width, targetHeight: targetRowHeight(width), gap: WALL_GAP },
      ),
    [works, width],
  );
  const [start, end] = visibleRows(layout.rows, top, bottom);

  const nearEnd = hasMore && layout.rows.length > 0 && end >= layout.rows.length - ROWS_AHEAD;
  useEffect(() => {
    if (nearEnd) onNearEnd();
  }, [nearEnd, onNearEnd, works.length]);

  return (
    <ul
      ref={ref}
      aria-label={label ?? t("wall.label")}
      data-rows={layout.rows.length}
      className="relative w-full"
      style={{ height: layout.height || undefined }}
    >
      {layout.rows.slice(start, end).flatMap((row) =>
        row.tiles.map((tile) => {
          const work = works[tile.index];
          if (!work) return null;
          const place = indexOffset + tile.index;
          const onLongPress = picking?.onLongPress;
          return (
            <Tile
              key={work.id}
              work={work}
              search={search}
              left={tile.left}
              top={row.top}
              width={tile.width}
              height={row.height}
              picking={
                picking
                  ? {
                      active: picking.active,
                      picked: picking.ids.has(work.id),
                      onPick: (range) => picking.onPick(place, range),
                      onLongPress: onLongPress ? () => onLongPress(place) : undefined,
                    }
                  : undefined
              }
            />
          );
        }),
      )}
    </ul>
  );
}
