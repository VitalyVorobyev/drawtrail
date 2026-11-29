# 0004 — Frontend toolchain

- Status: Accepted
- Date: 2026-11-29

## Context

The developer's other frontends (`lab-ui`) already run on a current, fast toolchain with shared presets. Using the same one here means one set of habits and configuration.

## Decision

- Bun for package management and workspaces.
- React 19, TypeScript 7 (the native compiler, package `typescript`), Vite 8.
- oxlint with type-aware rules through `oxlint-tsgolint`; oxfmt for formatting, print width 140.
- Vitest with happy-dom for component tests.
- Presets from lab-ui: `@vitavision/config-ts`, `@vitavision/config-oxlint`, `@vitavision/config-vitest` (ADR 0005).
- All versions pinned exactly; upgrades are deliberate.

Versions at the time of writing: typescript 7.0.2, oxlint 1.95.0, oxlint-tsgolint 7.0.2009, oxfmt 0.80.0, react 19.3.1, vite 8.4.0, vitest 5.1.2.

Added with the first real UI (M0-6 to M0-8), all pinned exactly:

- Tailwind CSS 4.3.5 (`@tailwindcss/vite`) with DrawTrail's own tokens in `apps/web/src/styles/tokens.css`; Tailwind's default palette, radii, shadows and type scale are removed from the theme.
- react-router 8.5.3 for routing (declarative `<Routes>`; each work has its own URL).
- @tanstack/react-query 5.108.4 for server state: cursor-paged infinite loading, request de-duplication and cache updates after an upload are exactly what it does, and hand-rolling them for the wall and the viewer (which share one list) would have been more code than the dependency.
- @radix-ui/react-dialog 1.3.1 under our own `Sheet` and the viewer, for focus trapping, scroll locking and `aria` wiring.
- lucide-react 1.84.0 for icons (already a dependency of `@vitavision/stage2d`).
- Self-hosted fonts through `@fontsource-variable/bricolage-grotesque` 5.3.0 and `@fontsource-variable/onest` 5.3.1: no request leaves the house.

## Consequences

- oxfmt is still below 1.0. Formatting may shift between versions; pin, and reformat in a dedicated commit when upgrading.
- TypeScript 7.0 has no programmatic compiler API, so tools that need one (some doc generators, typescript-eslint) are unavailable. None is needed now.
- The lint preset bans `forwardRef`, `useContext` and `any`, and requires `import type`. Code follows React 19 idioms.
- No ESLint or Prettier.
