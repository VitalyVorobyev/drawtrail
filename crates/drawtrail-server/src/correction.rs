//! Correction recipe: straightening, cropping and non-destructive tone curves stored as data on
//! the page (DOMAIN_MODEL).
//!
//! Four corners of the sheet in original pixel coordinates (after EXIF orientation), a rotation
//! in quarter turns, and optional monotone cubic tone curves (Master RGB + per-channel R/G/B).
//! The corrected picture is a derivative, computed on the server from the original whenever
//! needed; imported bytes are only ever read.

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

/// Bounds on control points in a single tone curve.
const MIN_CURVE_POINTS: usize = 2;
const MAX_CURVE_POINTS: usize = 16;
const MIN_CURVE_DX: f64 = 1e-4;
const IDENTITY_EPS: f64 = 1e-6;

/// Optional tone curves for Master RGB and individual R/G/B channels.
///
/// Control points are `[x, y]` pairs in `[0.0, 1.0]` with strictly increasing `x`.
/// Applied in order: per-channel (R/G/B) first, then Master RGB.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ToneCurves {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rgb: Option<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub red: Option<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub green: Option<Vec<[f64; 2]>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blue: Option<Vec<[f64; 2]>>,
}

impl ToneCurves {
    /// Validates and canonicalizes curves, dropping channels equal to the identity ramp.
    /// Returns `Ok(None)` when no channel differs from identity.
    pub fn normalize(self) -> Result<Option<Self>, InvalidCorrection> {
        let rgb = normalize_channel(self.rgb)?;
        let red = normalize_channel(self.red)?;
        let green = normalize_channel(self.green)?;
        let blue = normalize_channel(self.blue)?;
        if rgb.is_none() && red.is_none() && green.is_none() && blue.is_none() {
            Ok(None)
        } else {
            Ok(Some(Self {
                rgb,
                red,
                green,
                blue,
            }))
        }
    }

    /// Applies the tone curves to an RGB image in place: per-channel first, then Master RGB.
    pub fn apply_in_place(&self, image: &mut RgbImage) {
        let rgb_lut = self.rgb.as_deref().map_or_else(identity_lut, curve_lut);
        let red_lut = compose_lut(
            &self.red.as_deref().map_or_else(identity_lut, curve_lut),
            &rgb_lut,
        );
        let green_lut = compose_lut(
            &self.green.as_deref().map_or_else(identity_lut, curve_lut),
            &rgb_lut,
        );
        let blue_lut = compose_lut(
            &self.blue.as_deref().map_or_else(identity_lut, curve_lut),
            &rgb_lut,
        );
        for pixel in image.pixels_mut() {
            pixel[0] = red_lut[usize::from(pixel[0])];
            pixel[1] = green_lut[usize::from(pixel[1])];
            pixel[2] = blue_lut[usize::from(pixel[2])];
        }
    }
}

fn is_identity_curve(points: &[[f64; 2]]) -> bool {
    points.len() == 2
        && points[0][0].abs() <= IDENTITY_EPS
        && points[0][1].abs() <= IDENTITY_EPS
        && (points[1][0] - 1.0).abs() <= IDENTITY_EPS
        && (points[1][1] - 1.0).abs() <= IDENTITY_EPS
}

fn normalize_channel(
    channel: Option<Vec<[f64; 2]>>,
) -> Result<Option<Vec<[f64; 2]>>, InvalidCorrection> {
    let Some(points) = channel else {
        return Ok(None);
    };
    if points.len() < MIN_CURVE_POINTS || points.len() > MAX_CURVE_POINTS {
        return Err(InvalidCorrection::Curves);
    }
    for [x, y] in &points {
        if !x.is_finite() || !y.is_finite() || !(0.0..=1.0).contains(x) || !(0.0..=1.0).contains(y)
        {
            return Err(InvalidCorrection::Curves);
        }
    }
    for pair in points.windows(2) {
        if pair[1][0] - pair[0][0] < MIN_CURVE_DX {
            return Err(InvalidCorrection::Curves);
        }
    }
    if is_identity_curve(&points) {
        Ok(None)
    } else {
        Ok(Some(points))
    }
}

fn identity_lut() -> [u8; 256] {
    let mut lut = [0u8; 256];
    for (index, slot) in lut.iter_mut().enumerate() {
        *slot = index as u8;
    }
    lut
}

fn compose_lut(first: &[u8; 256], second: &[u8; 256]) -> [u8; 256] {
    let mut out = [0u8; 256];
    for (index, slot) in out.iter_mut().enumerate() {
        *slot = second[usize::from(first[index])];
    }
    out
}

/// Evaluates a Fritsch-Carlson monotone cubic Hermite spline across 0..=255.
///
/// Mirrors `buildCurveLut` in `apps/web/src/correction/toneCurve.ts` exactly so browser
/// live previews and server-rendered derivatives agree byte-for-byte.
pub fn curve_lut(points: &[[f64; 2]]) -> [u8; 256] {
    let n = points.len();
    if n < 2 {
        return identity_lut();
    }
    let mut tangents = vec![0.0; n];
    if n > 2 {
        let mut secants = Vec::with_capacity(n - 1);
        for i in 0..(n - 1) {
            let dx = points[i + 1][0] - points[i][0];
            let dy = points[i + 1][1] - points[i][1];
            secants.push(dy / dx);
        }
        tangents[0] = secants[0];
        tangents[n - 1] = secants[n - 2];
        for i in 1..(n - 1) {
            if secants[i - 1] * secants[i] <= 0.0 {
                tangents[i] = 0.0;
            } else {
                tangents[i] = 0.5 * (secants[i - 1] + secants[i]);
            }
        }
        for (i, &d) in secants.iter().enumerate() {
            if d == 0.0 {
                tangents[i] = 0.0;
                tangents[i + 1] = 0.0;
            } else {
                let a = tangents[i] / d;
                let b = tangents[i + 1] / d;
                let h = a.hypot(b);
                if h > 3.0 {
                    let scale = 3.0 / h;
                    tangents[i] = scale * a * d;
                    tangents[i + 1] = scale * b * d;
                }
            }
        }
    }

    let mut lut = [0u8; 256];
    for (v, slot) in lut.iter_mut().enumerate() {
        let x = f64::from(v as u8) / 255.0;
        let y = evaluate_curve(points, &tangents, x);
        *slot = (y * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    lut
}

fn evaluate_curve(points: &[[f64; 2]], tangents: &[f64], x: f64) -> f64 {
    let n = points.len();
    if x <= points[0][0] {
        return points[0][1].clamp(0.0, 1.0);
    }
    if x >= points[n - 1][0] {
        return points[n - 1][1].clamp(0.0, 1.0);
    }
    if n == 2 {
        let t = (x - points[0][0]) / (points[1][0] - points[0][0]);
        return (points[0][1] + t * (points[1][1] - points[0][1])).clamp(0.0, 1.0);
    }
    let mut seg = 0;
    for i in 0..(n - 1) {
        if x >= points[i][0] && x <= points[i + 1][0] {
            seg = i;
            break;
        }
    }
    let dx = points[seg + 1][0] - points[seg][0];
    let t = (x - points[seg][0]) / dx;
    let t2 = t * t;
    let t3 = t2 * t;
    let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
    let h10 = t3 - 2.0 * t2 + t;
    let h01 = -2.0 * t3 + 3.0 * t2;
    let h11 = t3 - t2;
    (h00 * points[seg][1]
        + h10 * dx * tangents[seg]
        + h01 * points[seg + 1][1]
        + h11 * dx * tangents[seg + 1])
        .clamp(0.0, 1.0)
}

/// A stored correction recipe.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Correction {
    /// The sheet's corners as `[x, y]` in original pixels after EXIF orientation, in the order
    /// top-left, top-right, bottom-right, bottom-left of the straightened picture.
    pub corners: [[f64; 2]; 4],
    /// Clockwise quarter turns applied after straightening: 0 to 3.
    pub quarter_turns: u8,
    /// Optional non-destructive tone curves (Master RGB + R/G/B channels).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub curves: Option<ToneCurves>,
    /// Recipe version, set by the server.
    pub version: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvalidCorrection {
    Corners,
    QuarterTurns,
    Curves,
}

impl Correction {
    /// Validates a recipe against the pixel size of the image it applies to. The corners must
    /// lie inside the image and outline a convex shape, clockwise from the top-left.
    pub fn new(
        corners: [[f64; 2]; 4],
        quarter_turns: u8,
        (width, height): (u32, u32),
    ) -> Result<Self, InvalidCorrection> {
        Self::new_with_curves(corners, quarter_turns, None, (width, height))
    }

    /// Validates a recipe including optional tone curves.
    pub fn new_with_curves(
        corners: [[f64; 2]; 4],
        quarter_turns: u8,
        curves: Option<ToneCurves>,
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
        let curves = match curves {
            Some(curves) => curves.normalize()?,
            None => None,
        };
        Ok(Self {
            corners,
            quarter_turns,
            curves,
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

    /// True when the corners match the full image frame (no crop or perspective warp).
    fn is_full_frame(&self, source: &RgbImage) -> bool {
        let w = f64::from(source.width());
        let h = f64::from(source.height());
        let full = [[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]];
        self.corners.iter().zip(full.iter()).all(|(a, b)| {
            (a[0] - b[0]).abs() <= IDENTITY_EPS && (a[1] - b[1]).abs() <= IDENTITY_EPS
        })
    }

    /// Produces the corrected picture from the oriented original: a perspective warp of the
    /// outlined sheet onto a rectangle (skipped for full-frame curves-only recipes), the
    /// quarter turns, and optional tone curves.
    pub fn apply(&self, source: &RgbImage) -> RgbImage {
        let mut output = if self.quarter_turns == 0 && self.is_full_frame(source) {
            source.clone()
        } else {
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
        };
        if let Some(curves) = &self.curves {
            curves.apply_in_place(&mut output);
        }
        output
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

    #[test]
    fn legacy_json_without_curves_keeps_exact_compatibility() {
        let legacy = r#"{"corners":[[0.0,0.0],[40.0,0.0],[40.0,20.0],[0.0,20.0]],"quarter_turns":0,"version":1}"#;
        let parsed = Correction::from_json(legacy).unwrap();
        assert_eq!(parsed.curves, None);
        assert_eq!(parsed.to_json(), legacy);
    }

    #[test]
    fn identity_curves_collapse_to_none_and_invalid_curves_are_rejected() {
        let identity = ToneCurves {
            rgb: Some(vec![[0.0, 0.0], [1.0, 1.0]]),
            ..ToneCurves::default()
        };
        let recipe = Correction::new_with_curves(FULL, 0, Some(identity), (40, 20)).unwrap();
        assert_eq!(recipe.curves, None);

        let bad_curves = [
            vec![[0.0, 0.0]],
            vec![[0.5, 0.5], [0.5, 0.8]],
            vec![[0.6, 0.6], [0.4, 0.4]],
            vec![[-0.1, 0.0], [1.0, 1.0]],
            vec![[0.0, 0.0], [1.0, 1.1]],
            vec![[f64::NAN, 0.0], [1.0, 1.0]],
            (0..17).map(|i| [f64::from(i) / 16.0, 0.5]).collect(),
        ];
        for points in bad_curves {
            let curves = ToneCurves {
                rgb: Some(points),
                ..ToneCurves::default()
            };
            assert_eq!(
                Correction::new_with_curves(FULL, 0, Some(curves), (40, 20)),
                Err(InvalidCorrection::Curves)
            );
        }
    }

    #[test]
    fn curve_lut_levels_clamping_and_monotonic_s_curve() {
        // Levels clamp below 0.2 to 0 and above 0.8 to 255.
        let levels = curve_lut(&[[0.2, 0.0], [0.8, 1.0]]);
        assert_eq!(levels[0], 0);
        assert_eq!(levels[51], 0);
        assert_eq!(levels[128], 128);
        assert_eq!(levels[204], 255);
        assert_eq!(levels[255], 255);

        // S-curve golden vector (must match apps/web/src/correction/toneCurve.test.ts exactly).
        let s_curve = [
            [0.0, 0.0],
            [0.25, 0.15],
            [0.5, 0.5],
            [0.75, 0.85],
            [1.0, 1.0],
        ];
        let lut = curve_lut(&s_curve);
        for pair in lut.windows(2) {
            assert!(pair[0] <= pair[1], "S-curve must remain monotone: {pair:?}");
        }
        assert_eq!(lut[0], 0);
        assert_eq!(lut[64], 39);
        assert_eq!(lut[128], 128);
        assert_eq!(lut[191], 216);
        assert_eq!(lut[255], 255);
        // Golden vector matched byte-for-byte by apps/web/src/correction/toneCurve.test.ts.
        assert_eq!(
            [
                lut[0], lut[32], lut[64], lut[96], lut[128], lut[160], lut[191], lut[224], lut[255]
            ],
            [0, 16, 39, 80, 128, 176, 216, 239, 255]
        );
    }

    #[test]
    fn curves_apply_per_channel_then_master_rgb_and_change_key() {
        let mut image = RgbImage::from_pixel(2, 2, Rgb([100, 100, 100]));
        let curves = ToneCurves {
            // Double red channel then halve via master RGB: 100 -> ~200 -> ~100
            // Green untouched by channel curve, halved by master: 100 -> ~50
            rgb: Some(vec![[0.0, 0.0], [1.0, 0.5]]),
            red: Some(vec![[0.0, 0.0], [0.5, 1.0]]),
            green: None,
            blue: Some(vec![[0.0, 0.2], [1.0, 0.2]]),
        };
        curves.apply_in_place(&mut image);
        let px = image.get_pixel(0, 0).0;
        assert!((px[0] as i32 - 100).abs() <= 2, "red: {px:?}");
        assert!((px[1] as i32 - 50).abs() <= 1, "green: {px:?}");
        assert!((px[2] as i32 - 26).abs() <= 1, "blue: {px:?}");

        let plain = Correction::new(FULL, 0, (40, 20)).unwrap();
        let graded = Correction::new_with_curves(FULL, 0, Some(curves), (40, 20)).unwrap();
        assert_ne!(plain.key(), graded.key());
        assert_eq!(Correction::from_json(&graded.to_json()).unwrap(), graded);
    }
}
