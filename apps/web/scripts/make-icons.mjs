/**
 * Draws the app icons and writes them to `public/`. Run by hand when the icon changes:
 *
 *   bun apps/web/scripts/make-icons.mjs
 *
 * The results are checked in, so a build needs none of this. No dependencies: the shapes are
 * described once, rasterised here (signed distances, 4×4 samples per pixel) into PNGs for the
 * manifest and iOS, and written as SVG for the browser tab. Colours are read from the design
 * tokens (the light look), so this file holds none.
 *
 * The picture: a sheet of paper on the cobalt marker's colour, a pencil trail across it, and the
 * highlighter's dot where the trail has got to.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const here = new URL(".", import.meta.url);
const tokens = readFileSync(new URL("../src/styles/tokens.css", here), "utf8");
const out = new URL("../public/", here);

/** The light value of a `light-dark()` token, as [r, g, b]. */
function token(name) {
  const match = new RegExp(`--${name}:\\s*light-dark\\((#[0-9a-f]{6})`).exec(tokens);
  if (!match) throw new Error(`Token --${name} not found in tokens.css`);
  return match[1];
}

const rgb = (hex) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

const COLOURS = { accent: token("accent"), paper: token("paper"), ink: token("ink"), highlight: token("highlight") };

/** All art is drawn on a 512 × 512 board around its centre. */
const BOARD = 512;
const CENTRE = BOARD / 2;

/** Points along a chain of cubic Béziers, close enough together to read as a curve. */
function curve(points, steps = 24) {
  const result = [];
  for (let start = 0; start + 3 < points.length; start += 3) {
    const [a, b, c, d] = points.slice(start, start + 4);
    for (let step = start === 0 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      const u = 1 - t;
      result.push([
        u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0],
        u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1],
      ]);
    }
  }
  return result;
}

const TRAIL = curve([
  [176, 348],
  [150, 262],
  [262, 322],
  [250, 252],
  [240, 192],
  [300, 150],
  [334, 186],
]);

/**
 * Shapes, painted in order. `rect`: centre, size, corner radius. `line`: points and width, round
 * ends. `dot`: centre and radius. `turn` (degrees, about the board's centre) applies to a group.
 */
const ART = {
  app: {
    turn: -8,
    shapes: [
      { kind: "rect", at: [256, 256], size: [236, 296], radius: 16, fill: "paper" },
      { kind: "line", points: TRAIL, width: 26, fill: "ink" },
      { kind: "dot", at: TRAIL.at(-1), radius: 30, fill: "highlight" },
      { kind: "dot", at: TRAIL.at(-1), radius: 12, fill: "ink" },
    ],
  },
  capture: {
    turn: 0,
    shapes: [
      { kind: "rect", at: [256, 276], size: [300, 200], radius: 36, fill: "paper" },
      { kind: "rect", at: [256, 176], size: [120, 60], radius: 20, fill: "paper" },
      { kind: "dot", at: [256, 280], radius: 62, fill: "accent" },
      { kind: "dot", at: [256, 280], radius: 30, fill: "highlight" },
    ],
  },
  studio: {
    turn: 0,
    shapes: [
      { kind: "rect", at: [186, 196], size: [150, 110], radius: 12, fill: "paper" },
      { kind: "rect", at: [336, 196], size: [110, 110], radius: 12, fill: "highlight" },
      { kind: "rect", at: [166, 326], size: [110, 110], radius: 12, fill: "paper" },
      { kind: "rect", at: [316, 326], size: [150, 110], radius: 12, fill: "paper" },
    ],
  },
};

function distanceToSegment(x, y, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / length));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

/** Whether the board point (x, y) is inside `shape`. */
function inside(shape, x, y) {
  if (shape.kind === "dot") return Math.hypot(x - shape.at[0], y - shape.at[1]) <= shape.radius;
  if (shape.kind === "rect") {
    const qx = Math.abs(x - shape.at[0]) - shape.size[0] / 2 + shape.radius;
    const qy = Math.abs(y - shape.at[1]) - shape.size[1] / 2 + shape.radius;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) <= shape.radius;
  }
  for (let index = 0; index + 1 < shape.points.length; index += 1) {
    if (distanceToSegment(x, y, shape.points[index], shape.points[index + 1]) <= shape.width / 2) return true;
  }
  return false;
}

/**
 * RGBA pixels of `art` at `size`. `scale` shrinks the art towards the centre (a maskable icon
 * keeps its subject inside the middle 80%); `corner` rounds the background and leaves the rest
 * transparent (0 for a full square, which is what Android masks and iOS rounds by itself).
 */
function raster(art, size, { scale = 1, corner = 0 } = {}) {
  const SAMPLES = 4;
  const background = { kind: "rect", at: [CENTRE, CENTRE], size: [BOARD, BOARD], radius: corner * BOARD };
  const angle = (-art.turn * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const fills = art.shapes.map((shape) => rgb(COLOURS[shape.fill]));
  const base = rgb(COLOURS.accent);
  const pixels = Buffer.alloc(size * size * 4);

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let covered = 0;
      for (let sy = 0; sy < SAMPLES; sy += 1) {
        for (let sx = 0; sx < SAMPLES; sx += 1) {
          const bx = ((px + (sx + 0.5) / SAMPLES) / size) * BOARD;
          const by = ((py + (sy + 0.5) / SAMPLES) / size) * BOARD;
          if (!inside(background, bx, by)) continue;
          // Into the art's own frame: undo the shrink, then the turn.
          const ux = (bx - CENTRE) / scale;
          const uy = (by - CENTRE) / scale;
          const ax = CENTRE + ux * cos - uy * sin;
          const ay = CENTRE + ux * sin + uy * cos;
          let colour = base;
          for (let index = 0; index < art.shapes.length; index += 1) {
            if (inside(art.shapes[index], ax, ay)) colour = fills[index];
          }
          red += colour[0];
          green += colour[1];
          blue += colour[2];
          covered += 1;
        }
      }
      const at = (py * size + px) * 4;
      if (covered > 0) {
        pixels[at] = Math.round(red / covered);
        pixels[at + 1] = Math.round(green / covered);
        pixels[at + 2] = Math.round(blue / covered);
        pixels[at + 3] = Math.round((covered / (SAMPLES * SAMPLES)) * 255);
      }
    }
  }
  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** An 8-bit PNG of RGBA `pixels`; without the alpha channel when `opaque` (iOS wants no transparency). */
function png(pixels, size, opaque) {
  const channels = opaque ? 3 : 4;
  const rows = Buffer.alloc(size * (size * channels + 1));
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * channels + 1);
    for (let x = 0; x < size; x += 1) {
      pixels.copy(rows, row + 1 + x * channels, (y * size + x) * 4, (y * size + x) * 4 + channels);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The same art as an SVG, for the browser tab. */
function svg(art, corner) {
  const number = (value) => String(Math.round(value * 10) / 10);
  const shapes = art.shapes.map((shape) => {
    const fill = COLOURS[shape.fill];
    if (shape.kind === "dot") return `<circle cx="${number(shape.at[0])}" cy="${number(shape.at[1])}" r="${shape.radius}" fill="${fill}"/>`;
    if (shape.kind === "rect") {
      const [width, height] = shape.size;
      return `<rect x="${shape.at[0] - width / 2}" y="${shape.at[1] - height / 2}" width="${width}" height="${height}" rx="${shape.radius}" fill="${fill}"/>`;
    }
    const points = shape.points.map(([x, y]) => `${number(x)},${number(y)}`).join(" ");
    return `<polyline points="${points}" fill="none" stroke="${fill}" stroke-width="${shape.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${BOARD} ${BOARD}">`,
    `<rect width="${BOARD}" height="${BOARD}" rx="${corner * BOARD}" fill="${COLOURS.accent}"/>`,
    `<g transform="rotate(${art.turn} ${CENTRE} ${CENTRE})">`,
    ...shapes,
    "</g>",
    "</svg>",
    "",
  ].join("\n");
}

const ROUNDED = 0.22;
const files = [
  // "any": shown as it is, so it brings its own rounded corners.
  ["icon-192.png", ART.app, 192, { corner: ROUNDED }],
  ["icon-512.png", ART.app, 512, { corner: ROUNDED }],
  // "maskable": Android cuts its own shape out of a full square; the subject stays in the middle.
  ["icon-maskable-192.png", ART.app, 192, { scale: 0.8 }],
  ["icon-maskable-512.png", ART.app, 512, { scale: 0.8 }],
  // iOS rounds the corners itself and wants no transparency.
  ["apple-touch-icon.png", ART.app, 180, { scale: 0.92, opaque: true }],
  ["shortcut-capture.png", ART.capture, 192, { scale: 0.8 }],
  ["shortcut-studio.png", ART.studio, 192, { scale: 0.8 }],
];

for (const [name, art, size, options] of files) {
  writeFileSync(new URL(name, out), png(raster(art, size, options), size, options.opaque === true));
}
writeFileSync(new URL("favicon.svg", out), svg(ART.app, ROUNDED));
console.log(`Wrote ${files.length + 1} icons to ${out.pathname}`);
