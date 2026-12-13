# 0005 — What is reused from lab-ui

- Status: Accepted
- Date: 2026-11-29

## Context

`lab-ui` publishes `@vitavision/*` packages on npm. It was built for engineering and computer-vision tools. Some of it fits DrawTrail, some of it works against a friendly, image-first app.

## Decision

**Use**

- `@vitavision/config-ts`, `@vitavision/config-oxlint`, `@vitavision/config-vitest` — toolchain presets, as they are. The `vitavision/tokens-only` rule stays off until DrawTrail has its own tokens, then is reconsidered.
- `@vitavision/stage2d` — the image stage (pan, zoom, pinch), the crop and rotated-rectangle editors, the two-image compare layer. Basis for the detail view, the correction editor and then-and-now.

**Consider case by case**

- `FileDrop` and `Stepper` from `@vitavision/workbench`.
- The toast store and theme switching from `@vitavision/ui`.

**Do not use**

- The `@vitavision/ui` look: neutral greys, dense layout, pass/fail colours. DrawTrail has its own tokens and components, following the same structure (semantic tokens, accessible primitives, state in `data-*` attributes).
- `charts`, `overlays`, `three`, `forms`, and the studio shell from `workbench`.

**Build here**

- Four-corner perspective editor (on top of the stage).
- Wall / gallery grid, timeline, exhibition presentation. lab-ui has none.

## Consequences

- `stage2d` depends on `ui`, so its styles arrive anyway. Spike M0-S2 confirms the viewer can sit inside DrawTrail's look and records the bundle cost.
- Anything generic built here that lab-ui lacks (the quad editor) may move upstream later. That is not a goal now.
- lab-ui components hard-code some English strings; where they surface, wrap or replace them (ADR 0011).

## Outcome (M0-S2, M0-8)

`@vitavision/stage2d` 0.17.0 is used for the detail view, under DrawTrail's own look.

- **What is used:** `ImageStage` (wheel zoom, drag pan, two-finger pinch, keyboard zoom, the `StageHandle` for our own buttons) and `ImageLayer` (preview first, original once the view would magnify the preview). Nothing else from the package is imported, and it tree-shakes.
- **Look:** the stage brings no visible chrome unless its toolbar is rendered, and we do not render it. Its viewport carries a few `@vitavision/ui` utility classes (`border-line`, `bg-canvas`, `rounded-control`, `ring-signal`); we do **not** import `@vitavision/ui/styles.css`, so the colour ones resolve to nothing, and the rest are overridden through `className` (the stage merges it with `tailwind-merge`). Tailwind is pointed at `stage2d/src/components/stage` with `@source` so the layout utilities the stage needs exist. The viewer page is styled only with DrawTrail tokens.
- **Bundle cost:** +45.5 kB minified, +15.3 kB gzip of JavaScript (measured by building with the package replaced by a stub: 384.1 → 429.6 kB, 121.5 → 136.7 kB gzip). That includes `clsx` and `tailwind-merge`, which arrive through `@vitavision/ui`'s `cn`. `@vitavision/ui` and `lucide-react` come along as dependencies but only what is imported is bundled.
- **Built here on top:** double-tap / double-click (zoom in at the point, again to fit), swipe to the previous / next work while at fit, and the zoom buttons. The stage's own double-click toggles "fit and the view before", which is right for an inspection tool and wrong for a picture viewer, so it is switched off.
- **Rough edges:** the stage measures its lowest scale against an unpadded fit, so with a fit margin the lowest scale is set to 0.8 × fit and a pinch can shrink the drawing slightly below fit. The stage's accessible label is passed from the message catalogue; no English string from lab-ui surfaces.
- **For the correction editor (M1-2):** the stage lays layers out in image pixels and exposes `useStage()` (`toImage`, `toClient`, `imageLength`) and `useStageDrag`, which is what a four-corner editor needs; this was the main reason to accept the dependency rather than write a small pan/zoom component. The quad editor itself is still to be built here.
- The `vitavision/tokens-only` lint rule stays off: it was not evaluated against DrawTrail's token names in this ticket.

## Outcome (M1-2, the correction editor)

- Built in `apps/web/src/correction` on `ImageStage`, `ImageLayer`, `useStage` and `useStageDrag`; nothing else from the package. The stage is laid out in the pixels of the oriented original while showing the uncorrected 2000 px preview, so the corners are in original pixels with no conversion of their own, and what is sent is what the server stores.
- The handles are buttons inside the stage: dragged with `useStageDrag` (which claims the touch, so the stage neither pans nor pinches), moved with the arrow keys (Shift for bigger steps), 56 px targets around a 24 px dot. While a corner is held, a loupe in the opposite top corner shows what the finger covers.
- The outline is checked with the same rule as the server (inside the photo, convex, clockwise, no collapsed side) before Save is offered.
- Quarter turns are not previewed by turning the photo: the side that will end up on top is marked instead. A real preview of the straightened result would need the warp in the browser.
- The viewer's lowest scale is now exactly the padded fit (the ratio is taken from the measured viewport), so a pinch no longer shrinks the drawing below fit.
- A corrected page is not offered the original for deep zoom: the original is the photo before straightening. It stays on the 2000 px corrected preview until the server makes a larger corrected rendition (backlog M1-16).

## Outcome (UI pass)

- `@vitavision/stage2d` is now loaded lazily: the viewer and the correction editor are chunks fetched on first use (the stage's ~46 kB sits in a chunk of its own), so the wall starts on a smaller script. The service worker still stores every chunk.
