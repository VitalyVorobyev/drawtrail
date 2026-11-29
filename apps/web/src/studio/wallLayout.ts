/**
 * The wall's layout arithmetic: justified rows from known aspect ratios, and which of those
 * rows are near the viewport. Pure, so the wall can be laid out before any image has loaded
 * and tested without a DOM.
 */

/** Narrowest and widest tile shapes. Anything more extreme is cropped by the tile, not laid out. */
export const MIN_ASPECT = 0.5;
export const MAX_ASPECT = 2.6;
/** The shape of a tile whose image size is unknown. */
export const FALLBACK_ASPECT = 1;

export interface WallTile {
  /** Index of the work in the input list. */
  index: number;
  left: number;
  width: number;
}

export interface WallRow {
  top: number;
  height: number;
  tiles: WallTile[];
}

export interface WallLayout {
  rows: WallRow[];
  /** Total height, including the gaps between rows. */
  height: number;
}

export interface WallLayoutOptions {
  /** Width available to the rows, in CSS pixels. */
  width: number;
  /** The row height the layout aims for; real rows land near it. */
  targetHeight: number;
  /** Space between tiles and between rows. */
  gap: number;
}

/** Width / height for layout, or the fallback when a size is missing or nonsense. */
export function tileAspect(size: { width: number | null; height: number | null } | null | undefined): number {
  const width = size?.width;
  const height = size?.height;
  if (!width || !height || width <= 0 || height <= 0) return FALLBACK_ASPECT;
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, width / height));
}

/** Long edge of the server's thumbnail and preview derivatives, in pixels. */
export const THUMB_EDGE = 400;
/** How far a thumbnail may be stretched before the tile asks for the preview instead. */
export const MAX_THUMB_STRETCH = 1.6;

/**
 * Whether a tile needs the large preview rather than the thumbnail. A thumbnail is sized by
 * its long edge, so a wide panorama or a tall strip is only a sliver of pixels on the short
 * one and would be badly blurred when it fills a row.
 *
 * @param size - Pixel size of the original.
 * @param tile - Size of the tile in CSS pixels.
 * @param pixelRatio - Device pixels per CSS pixel; counted up to 2.
 */
export function needsPreview(
  size: { width: number; height: number },
  tile: { width: number; height: number },
  pixelRatio: number,
): boolean {
  const shrink = Math.min(1, THUMB_EDGE / Math.max(size.width, size.height));
  const thumbWidth = size.width * shrink;
  const thumbHeight = size.height * shrink;
  // The image covers the tile, so the larger of the two ratios is the real stretch.
  const stretch = Math.max(tile.width / thumbWidth, tile.height / thumbHeight) * Math.min(2, Math.max(1, pixelRatio));
  return stretch > MAX_THUMB_STRETCH;
}

/** A row height that keeps the wall dense on a phone and generous on a large screen. */
export function targetRowHeight(width: number): number {
  if (width < 520) return 112;
  if (width < 900) return 150;
  if (width < 1400) return 190;
  return 220;
}

/**
 * Lays works out in rows that each fill the width exactly, by scaling every row to its own
 * height. The last row is not stretched: it keeps the target height and stays left-aligned.
 */
export function layoutWall(aspects: readonly number[], options: WallLayoutOptions): WallLayout {
  const { width, targetHeight, gap } = options;
  const rows: WallRow[] = [];
  if (!(width > 0) || !(targetHeight > 0) || aspects.length === 0) return { rows, height: 0 };

  let top = 0;
  let start = 0;
  let aspectSum = 0;

  const closeRow = (end: number, height: number) => {
    const tiles: WallTile[] = [];
    let left = 0;
    for (let index = start; index < end; index += 1) {
      const tileWidth = (aspects[index] ?? FALLBACK_ASPECT) * height;
      tiles.push({ index, left, width: Math.min(tileWidth, width - left) });
      left += tileWidth + gap;
    }
    rows.push({ top, height, tiles });
    top += height + gap;
    start = end;
    aspectSum = 0;
  };

  for (let index = 0; index < aspects.length; index += 1) {
    aspectSum += aspects[index] ?? FALLBACK_ASPECT;
    const count = index - start + 1;
    const available = width - gap * (count - 1);
    // The height at which this row's tiles span the width exactly.
    const exactHeight = available / aspectSum;
    if (exactHeight <= targetHeight) closeRow(index + 1, exactHeight);
  }

  if (start < aspects.length) {
    const count = aspects.length - start;
    const exactHeight = (width - gap * (count - 1)) / aspectSum;
    // A nearly full last row is justified too; a short one keeps the target height.
    closeRow(aspects.length, exactHeight < targetHeight * 1.2 ? exactHeight : targetHeight);
  }

  return { rows, height: top - gap };
}

/**
 * The half-open range `[start, end)` of rows that intersect `[top, bottom]`, in the wall's own
 * coordinates. Binary search: rows are sorted by `top`.
 */
export function visibleRows(rows: readonly WallRow[], top: number, bottom: number): [number, number] {
  if (rows.length === 0 || bottom < top) return [0, 0];

  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const row = rows[middle];
    if (row && row.top + row.height < top) low = middle + 1;
    else high = middle;
  }
  const start = low;

  high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const row = rows[middle];
    if (row && row.top <= bottom) low = middle + 1;
    else high = middle;
  }
  return [start, low];
}
