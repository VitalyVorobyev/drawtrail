//! Correction recipe: straightening and cropping stored as data on the page (DOMAIN_MODEL).
//!
//! Four corners of the sheet in original pixel coordinates (after EXIF orientation) and a
//! rotation in quarter turns. The corrected picture is a derivative, warped on the server from
//! the original whenever needed; imported bytes are only ever read.

use image::{Rgb, RgbImage, imageops};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

use crate::derivatives::RECIPE_VERSION;

/// Bump when the meaning of a stored recipe changes.
pub const CORRECTION_VERSION: u32 = 1;

/// Longest edge of a corrected image, as a guard against absurd output sizes.
const MAX_OUTPUT_EDGE: f64 = 8000.0;

/// Smallest accepted turn at a corner, as the sine of its angle: rejects collapsed outlines.
const MIN_CORNER_SINE: f64 = 0.02;

/// Shortest accepted side, in original pixels.
const MIN_SIDE: f64 = 2.0;

/// A stored correction recipe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Correction {
    /// The sheet's corners as `[x, y]` in original pixels after EXIF orientation, in the order
    /// top-left, top-right, bottom-right, bottom-left of the straightened picture.
    pub corners: [[f64; 2]; 4],
    /// Clockwise quarter turns applied after straightening: 0 to 3.
    pub quarter_turns: u8,
    /// Recipe version, set by the server.
    pub version: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvalidCorrection {
    Corners,
    QuarterTurns,
}

impl Correction {
    /// Validates a recipe against the pixel size of the image it applies to. The corners must
    /// lie inside the image and outline a convex shape, clockwise from the top-left.
    pub fn new(
        corners: [[f64; 2]; 4],
        quarter_turns: u8,
        (width, height): (u32, u32),
    ) -> Result<Self, InvalidCorrection> {
        if quarter_turns > 3 {
            return Err(InvalidCorrection::QuarterTurns);
        }
        let inside = corners.iter().all(|[x, y]| {
            x.is_finite()
                && y.is_finite()
                && (0.0..=f64::from(width)).contains(x)
                && (0.0..=f64::from(height)).contains(y)
        });
        if !inside {
            return Err(InvalidCorrection::Corners);
        }
        for index in 0..4 {
            let [ax, ay] = corners[index];
            let [bx, by] = corners[(index + 1) % 4];
            let [cx, cy] = corners[(index + 2) % 4];
            let (ux, uy, vx, vy) = (bx - ax, by - ay, cx - bx, cy - by);
            let (u, v) = (ux.hypot(uy), vx.hypot(vy));
            // With y pointing down, a clockwise outline turns the same way at every corner.
            if u < MIN_SIDE || v < MIN_SIDE || ux * vy - uy * vx < MIN_CORNER_SINE * u * v {
                return Err(InvalidCorrection::Corners);
            }
        }
        Ok(Self {
            corners,
            quarter_turns,
            version: CORRECTION_VERSION,
        })
    }

    /// The form stored on the page. Deterministic, so it also identifies the recipe.
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("a correction serialises")
    }

    pub fn from_json(json: &str) -> Option<Self> {
        serde_json::from_str(json).ok()
    }

    /// Short identifier of this recipe and of how derivatives are made from it. Names the cache
    /// files and busts caches: any change to the recipe changes it.
    pub fn key(&self) -> String {
        let digest = Sha256::digest(format!("v{RECIPE_VERSION}:{}", self.to_json()));
        digest[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    /// Pixel size of the straightened picture before the quarter turns: each dimension is the
    /// longer of its two opposite sides.
    fn straightened_size(&self) -> (u32, u32) {
        let side = |a: usize, b: usize| {
            (self.corners[a][0] - self.corners[b][0]).hypot(self.corners[a][1] - self.corners[b][1])
        };
        let width = side(0, 1).max(side(3, 2));
        let height = side(0, 3).max(side(1, 2));
        let scale = (MAX_OUTPUT_EDGE / width.max(height)).min(1.0);
        let pixels = |length: f64| (length * scale).round().clamp(1.0, MAX_OUTPUT_EDGE) as u32;
        (pixels(width), pixels(height))
    }

    /// Pixel size of the corrected picture.
    pub fn size(&self) -> (u32, u32) {
        let (width, height) = self.straightened_size();
        if self.quarter_turns % 2 == 1 {
            (height, width)
        } else {
            (width, height)
        }
    }

    /// Produces the corrected picture from the oriented original: a perspective warp of the
    /// outlined sheet onto a rectangle, then the quarter turns.
    pub fn apply(&self, source: &RgbImage) -> RgbImage {
        let (width, height) = self.straightened_size();
        let map = Projection::unit_square_to(&self.corners);
        let straightened = RgbImage::from_fn(width, height, |u, v| {
            // Pixel centres: output pixel (u, v) covers [u, u + 1) x [v, v + 1).
            let s = (f64::from(u) + 0.5) / f64::from(width);
            let t = (f64::from(v) + 0.5) / f64::from(height);
            let (x, y) = map.at(s, t);
            sample(source, x - 0.5, y - 0.5)
        });
        match self.quarter_turns {
            1 => imageops::rotate90(&straightened),
            2 => imageops::rotate180(&straightened),
            3 => imageops::rotate270(&straightened),
            _ => straightened,
        }
    }
}

/// The projective map that takes the unit square onto a quadrilateral (Heckbert, 1989).
struct Projection {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    g: f64,
    h: f64,
}

impl Projection {
    /// Corners in the order (0,0), (1,0), (1,1), (0,1).
    fn unit_square_to(quad: &[[f64; 2]; 4]) -> Self {
        let [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = *quad;
        let (sx, sy) = (x0 - x1 + x2 - x3, y0 - y1 + y2 - y3);
        let (dx1, dy1, dx2, dy2) = (x1 - x2, y1 - y2, x3 - x2, y3 - y2);
        let denominator = dx1 * dy2 - dx2 * dy1;
        // A parallelogram needs no perspective terms; a valid recipe never has denominator 0.
        let (g, h) = if (sx == 0.0 && sy == 0.0) || denominator == 0.0 {
            (0.0, 0.0)
        } else {
            (
                (sx * dy2 - dx2 * sy) / denominator,
                (dx1 * sy - sx * dy1) / denominator,
            )
        };
        Self {
            a: x1 - x0 + g * x1,
            b: x3 - x0 + h * x3,
            c: x0,
            d: y1 - y0 + g * y1,
            e: y3 - y0 + h * y3,
            f: y0,
            g,
            h,
        }
    }

    fn at(&self, s: f64, t: f64) -> (f64, f64) {
        let w = self.g * s + self.h * t + 1.0;
        (
            (self.a * s + self.b * t + self.c) / w,
            (self.d * s + self.e * t + self.f) / w,
        )
    }
}

/// Bilinear sample at pixel-index coordinates, clamped to the image.
fn sample(image: &RgbImage, x: f64, y: f64) -> Rgb<u8> {
    let max_x = f64::from(image.width() - 1);
    let max_y = f64::from(image.height() - 1);
    let (x, y) = (x.clamp(0.0, max_x), y.clamp(0.0, max_y));
    let (x0, y0) = (x.floor(), y.floor());
    let (fx, fy) = (x - x0, y - y0);
    let (x0, y0) = (x0 as u32, y0 as u32);
    let x1 = (x0 + 1).min(image.width() - 1);
    let y1 = (y0 + 1).min(image.height() - 1);
    let (p00, p10) = (image.get_pixel(x0, y0), image.get_pixel(x1, y0));
    let (p01, p11) = (image.get_pixel(x0, y1), image.get_pixel(x1, y1));
    let mut out = [0u8; 3];
    for (channel, value) in out.iter_mut().enumerate() {
        let top = f64::from(p00[channel]) * (1.0 - fx) + f64::from(p10[channel]) * fx;
        let bottom = f64::from(p01[channel]) * (1.0 - fx) + f64::from(p11[channel]) * fx;
        *value = (top * (1.0 - fy) + bottom * fy).round() as u8;
    }
    Rgb(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FULL: [[f64; 2]; 4] = [[0.0, 0.0], [40.0, 0.0], [40.0, 20.0], [0.0, 20.0]];

    fn gradient(width: u32, height: u32) -> RgbImage {
        RgbImage::from_fn(width, height, |x, y| Rgb([x as u8 * 5, y as u8 * 10, 7]))
    }

    #[test]
    fn the_whole_image_as_a_recipe_changes_nothing() {
        let source = gradient(40, 20);
        let recipe = Correction::new(FULL, 0, (40, 20)).unwrap();
        assert_eq!(recipe.size(), (40, 20));
        assert_eq!(recipe.apply(&source), source);
    }

    #[test]
    fn a_crop_keeps_exactly_the_outlined_pixels() {
        let source = gradient(40, 20);
        let corners = [[10.0, 5.0], [30.0, 5.0], [30.0, 15.0], [10.0, 15.0]];
        let recipe = Correction::new(corners, 0, (40, 20)).unwrap();
        let out = recipe.apply(&source);
        assert_eq!((out.width(), out.height()), (20, 10));
        assert_eq!(out.get_pixel(0, 0), source.get_pixel(10, 5));
        assert_eq!(out.get_pixel(19, 9), source.get_pixel(29, 14));
    }

    #[test]
    fn quarter_turns_rotate_clockwise_and_swap_the_size() {
        let source = gradient(40, 20);
        let turned = Correction::new(FULL, 1, (40, 20)).unwrap();
        assert_eq!(turned.size(), (20, 40));
        let out = turned.apply(&source);
        assert_eq!((out.width(), out.height()), (20, 40));
        // Clockwise: the source's top-left ends up top-right.
        assert_eq!(out.get_pixel(19, 0), source.get_pixel(0, 0));
        assert_eq!(out.get_pixel(0, 0), source.get_pixel(0, 19));

        let upside_down = Correction::new(FULL, 2, (40, 20)).unwrap().apply(&source);
        assert_eq!(upside_down.get_pixel(39, 19), source.get_pixel(0, 0));
    }

    #[test]
    fn a_perspective_outline_maps_its_corners_to_the_output_corners() {
        let corners = [[20.0, 10.0], [80.0, 20.0], [90.0, 70.0], [10.0, 90.0]];
        let colours = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 0, 0]];
        // Every source pixel takes the colour of the corner it is nearest to.
        let source = RgbImage::from_fn(100, 100, |x, y| {
            let distance = |corner: &[f64; 2]| {
                (f64::from(x) + 0.5 - corner[0]).hypot(f64::from(y) + 0.5 - corner[1])
            };
            let nearest = (0..4)
                .min_by(|a, b| distance(&corners[*a]).total_cmp(&distance(&corners[*b])))
                .unwrap();
            Rgb(colours[nearest])
        });
        let recipe = Correction::new(corners, 0, (100, 100)).unwrap();
        let out = recipe.apply(&source);
        let (width, height) = (out.width(), out.height());
        assert_eq!((width, height), recipe.size());
        // Top and bottom are about 61 and 82 px long, left and right about 81 and 51.
        assert_eq!((width, height), (82, 81));
        assert_eq!(out.get_pixel(1, 1).0, colours[0]);
        assert_eq!(out.get_pixel(width - 2, 1).0, colours[1]);
        assert_eq!(out.get_pixel(width - 2, height - 2).0, colours[2]);
        assert_eq!(out.get_pixel(1, height - 2).0, colours[3]);
    }

    #[test]
    fn everything_inside_the_outline_and_nothing_else_reaches_the_output() {
        // A black diamond on white, outlined exactly: the output is black from edge to edge.
        let corners = [[50.0, 10.0], [90.0, 50.0], [50.0, 90.0], [10.0, 50.0]];
        let source = RgbImage::from_fn(100, 100, |x, y| {
            let (dx, dy) = (f64::from(x) + 0.5 - 50.0, f64::from(y) + 0.5 - 50.0);
            if dx.abs() + dy.abs() <= 40.0 {
                Rgb([0, 0, 0])
            } else {
                Rgb([255, 255, 255])
            }
        });
        let out = Correction::new(corners, 0, (100, 100))
            .unwrap()
            .apply(&source);
        assert_eq!((out.width(), out.height()), (57, 57));
        for (x, y, pixel) in out.enumerate_pixels() {
            let edge = x == 0 || y == 0 || x == 56 || y == 56;
            let limit = if edge { 200 } else { 0 };
            assert!(pixel[0] <= limit, "{pixel:?} at {x},{y}");
        }
    }

    #[test]
    fn rejects_recipes_that_do_not_outline_a_sheet() {
        let size = (40, 20);
        let bad = |corners| Correction::new(corners, 0, size) == Err(InvalidCorrection::Corners);
        // Outside the image.
        assert!(bad([[0.0, 0.0], [41.0, 0.0], [40.0, 20.0], [0.0, 20.0]]));
        assert!(bad([[-1.0, 0.0], [40.0, 0.0], [40.0, 20.0], [0.0, 20.0]]));
        // Not a number.
        assert!(bad([
            [f64::NAN, 0.0],
            [40.0, 0.0],
            [40.0, 20.0],
            [0.0, 20.0]
        ]));
        // Counter-clockwise, self-crossing, concave and collapsed outlines.
        assert!(bad([[0.0, 0.0], [0.0, 20.0], [40.0, 20.0], [40.0, 0.0]]));
        assert!(bad([[0.0, 0.0], [40.0, 20.0], [40.0, 0.0], [0.0, 20.0]]));
        assert!(bad([[0.0, 0.0], [40.0, 0.0], [10.0, 5.0], [0.0, 20.0]]));
        assert!(bad([[5.0, 5.0], [5.0, 5.0], [5.0, 5.0], [5.0, 5.0]]));
        assert!(bad([[0.0, 0.0], [20.0, 0.0], [40.0, 0.0], [20.0, 0.1]]));

        assert_eq!(
            Correction::new(FULL, 4, size),
            Err(InvalidCorrection::QuarterTurns)
        );
    }

    #[test]
    fn the_key_changes_with_the_recipe_and_survives_storage() {
        let first = Correction::new(FULL, 0, (40, 20)).unwrap();
        let turned = Correction::new(FULL, 1, (40, 20)).unwrap();
        assert_eq!(first.key().len(), 16);
        assert_ne!(first.key(), turned.key());
        let stored = Correction::from_json(&first.to_json()).unwrap();
        assert_eq!(stored, first);
        assert_eq!(stored.key(), first.key());
    }
}
