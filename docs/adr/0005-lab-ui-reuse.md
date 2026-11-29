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
