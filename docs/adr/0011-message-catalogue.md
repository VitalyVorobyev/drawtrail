# 0011 — User-facing strings in a message catalogue

- Status: Accepted
- Date: 2026-11-29

## Context

The interface starts in English. A second language for the artist is plausible later. Retrofitting translation into scattered string literals is tedious and error-prone.

## Decision

- Every string a user sees comes from a catalogue keyed by stable IDs (`apps/web/src/messages.ts` to begin with). Components do not contain literal user-facing text.
- No translation library until a second language is actually added. The `t()` function is the seam.
- The server returns codes and data, not prose; the client turns error codes into messages.
- Content the family writes (titles, stories, names) is stored as entered, in any language and script. Search and sorting must be Unicode-aware.

## Consequences

- Adding a language later is a catalogue and a locale switch, not a refactor.
- `t(key, { name })` fills `{name}` placeholders (added with the wall, M0-7). Plurals are still not handled: messages are worded so a number reads naturally either way ("Added: 3"). The catalogue format is revisited when a second language is added.
- Strings inside reused lab-ui components are outside the catalogue and need wrapping where they surface.
