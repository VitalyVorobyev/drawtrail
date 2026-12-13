# Working in this repository

Read `README.md`, then `docs/PRODUCT.md`, `docs/DOMAIN_MODEL.md`, `docs/SYSTEM_DESIGN.md` and the ADR index before changing code. Work comes from `docs/BACKLOG.md`, in the order it lists.

## Non-negotiables

- **Original bytes are never modified.** Corrections are recipes; derivatives are a cache.
- **Stable IDs** for every entity, surviving export and restore.
- **Provenance:** the artist's words, a parent's words, imported data and suggestions stay distinguishable.
- **Approximate dates** are stored as such. Import time is never a creation date.
- **Private and self-contained:** no remote services, paid APIs, telemetry, accounts or public sharing without the family's explicit agreement.
- **No scores:** no ratings, streaks, badges, or machine judgement of talent, mood or development. No generative changes to artwork. See ADR 0010.
- **Portable:** export and restore keep working; a change to the manifest bumps its version.
- **No real family data in the repository:** no drawings, names, voices or library files. Fixtures are generated.

## How to work

- Build vertical slices that the family can use. No scaffolding for later milestones.
- One ticket, one concern, one pull request. Delete the ticket from the backlog when it is done.
- A change that alters a decision adds or updates an ADR in the same pull request.
- Keep code, interface and documentation in English. User-facing strings go through the message catalogue (ADR 0011).
- Prefer plain modules and platform features over new dependencies and abstractions.
- Pin dependency versions exactly.

## What must be tested

- Persistence across restart.
- Media integrity: stored bytes equal source bytes.
- Import failure and interruption recovery.
- Date handling, including unknown and partial dates.
- Export and restore round-trip, and rejection of bad archives.

## Before finishing a change

```bash
bun run check
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

Both must pass. Update `README.md` when setup or commands change.

## Conventions

- **Web:** React 19 idioms (ref as a prop, `use()` instead of `useContext`), no `any`, `import type` for types. The lint preset enforces these. Colours, spacing and type sizes come from design tokens once they exist (M0-6).
- **Server:** `unsafe` is forbidden; clippy warnings are errors. Errors returned to the client are codes and data, not prose. Logs never contain names, titles, stories or file contents.
- **API:** Rust types are the contract; generated TypeScript types are committed and never edited by hand (ADR 0006).
- **Reuse from lab-ui:** see ADR 0005 for what to use and what not to.
