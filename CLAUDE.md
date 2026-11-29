# DrawTrail

@AGENTS.md

## Notes for Claude Code

- `lab-ui` (source of the `@vitavision/*` packages) is checked out at `~/vision/lab-ui`. Read it there for component APIs; depend on it only through npm.
- The library directory with real family data lives outside this repository. Never read, copy or reference its contents; `.claude/settings.json` denies the default paths.
- Commit and push only when asked.
- Shared permissions are in `.claude/settings.json`; personal ones go in `.claude/settings.local.json` (git-ignored).
