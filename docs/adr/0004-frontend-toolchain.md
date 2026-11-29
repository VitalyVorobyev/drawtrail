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

## Consequences

- oxfmt is still below 1.0. Formatting may shift between versions; pin, and reformat in a dedicated commit when upgrading.
- TypeScript 7.0 has no programmatic compiler API, so tools that need one (some doc generators, typescript-eslint) are unavailable. None is needed now.
- The lint preset bans `forwardRef`, `useContext` and `any`, and requires `import type`. Code follows React 19 idioms.
- No ESLint or Prettier.
