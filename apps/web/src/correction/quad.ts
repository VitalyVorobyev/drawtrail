/**
 * Geometry of the four-corner outline of the correction editor. Pure.
 *
 * Corners are `[x, y]` in the pixels of the original photo after orientation, in the order
 * top-left, top-right, bottom-right, bottom-left of the straightened picture: the shape the
 * server stores (`PUT /pages/{id}/correction`).
 */

export type Corner = readonly [number, number];
export type Quad = readonly [Corner, Corner, Corner, Corner];

export interface Size {
  width: number;
  height: number;
}

/** The server's limits (`correction.rs`): shortest side in pixels, and the least turn at a corner as a sine. */
export const MIN_SIDE = 2;
export const MIN_CORNER_SINE = 0.02;

export const CORNER_NAMES = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;

function quad(points: readonly Corner[]): Quad | null {
  const [a, b, c, d] = points;
  return a && b && c && d && points.length === 4 ? [a, b, c, d] : null;
}

/** Where the handles start on a page without a recipe: the whole photo, pulled in a little so every handle is easy to grab. */
export function defaultQuad(size: Size, inset = 0.04): Quad {
  const dx = size.width * inset;
  const dy = size.height * inset;
  return [
    [dx, dy],
    [size.width - dx, dy],
    [size.width - dx, size.height - dy],
    [dx, size.height - dy],
  ];
}

/** Reads stored corners; `null` when they are not four finite pairs. */
export function quadFromCorners(corners: readonly (readonly number[])[]): Quad | null {
  const points: Corner[] = [];
  for (const corner of corners) {
    const [x, y] = corner;
    if (corner.length !== 2 || x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    points.push([x, y]);
  }
  return quad(points);
}

export function clampCorner(corner: Corner, size: Size): Corner {
  return [Math.min(size.width, Math.max(0, corner[0])), Math.min(size.height, Math.max(0, corner[1]))];
}

/** `shape` with corner `index` moved to `to`, kept inside the photo. */
export function moveCorner(shape: Quad, index: number, to: Corner, size: Size): Quad {
  const next = shape.map((corner, at) => (at === index ? clampCorner(to, size) : corner));
  return quad(next) ?? shape;
}

/**
 * Whether the outline is one the server accepts: inside the photo, convex, clockwise from the
 * top-left, with no side or corner collapsed. The same test as the server's, so a shape that
 * passes here is not refused there.
 */
export function isValidQuad(shape: Quad, size: Size): boolean {
  const inside = shape.every(
    ([x, y]) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= size.width && y >= 0 && y <= size.height,
  );
  if (!inside) return false;
  for (let index = 0; index < 4; index += 1) {
    const a = shape[index];
    const b = shape[(index + 1) % 4];
    const c = shape[(index + 2) % 4];
    if (!a || !b || !c) return false;
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const vx = c[0] - b[0];
    const vy = c[1] - b[1];
    const u = Math.hypot(ux, uy);
    const v = Math.hypot(vx, vy);
    // With y pointing down, a clockwise outline turns the same way at every corner.
    if (u < MIN_SIDE || v < MIN_SIDE || ux * vy - uy * vx < MIN_CORNER_SINE * u * v) return false;
  }
  return true;
}

/**
 * Converts corners between two renditions of the same photo, such as the 2000 px preview the
 * editor may show and the original the recipe is stored against.
 */
export function scaleQuad(shape: Quad, from: Size, to: Size): Quad {
  const sx = to.width / from.width;
  const sy = to.height / from.height;
  const next = shape.map(([x, y]): Corner => [x * sx, y * sy]);
  return quad(next) ?? shape;
}

/** Corners as the API takes them, rounded to a tenth of a pixel and kept inside the photo. */
export function cornersForApi(shape: Quad, size: Size): number[][] {
  return shape.map((corner) => {
    const [x, y] = clampCorner(corner, size);
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  });
}

/**
 * Which side of the outline ends up on top after `quarterTurns` clockwise turns: the index of
 * the corner the side starts at (0: top-left to top-right, 3: bottom-left to top-left, …).
 */
export function topSide(quarterTurns: number): number {
  return (4 - (((quarterTurns % 4) + 4) % 4)) % 4;
}

/** Pixel size of the straightened picture after the turns, as the server computes it (before its size cap). */
export function correctedSize(shape: Quad, quarterTurns: number): Size {
  const side = (a: number, b: number) => {
    const p = shape[a];
    const q = shape[b];
    return p && q ? Math.hypot(p[0] - q[0], p[1] - q[1]) : 0;
  };
  const width = Math.max(1, Math.round(Math.max(side(0, 1), side(3, 2))));
  const height = Math.max(1, Math.round(Math.max(side(0, 3), side(1, 2))));
  return quarterTurns % 2 === 1 ? { width: height, height: width } : { width, height };
}
