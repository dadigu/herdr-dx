# Decisions

Settled Dec 2026, before the repo was built.

## Repo
- `herdr-dx`: a public suite of layouts, mods and themes for the Herdr desktop app (min 0.1.20). MIT.
- Stays local until it is tested. No personal data is ever committed.

## Naming
- Every layout and mod is `dx-*`: dx-main, dx-vault, dx-zen; dx-prs, dx-inbox, dx-agenda, dx-vault, dx-files,
  dx-changes, dx-spaces, dx-agents, dx-chrome, dx-pane, dx-tabs, dx-pane-header, dx-statusline,
  dx-toasts, dx-palette, dx-nav, dx-nvim-links, dx-scratch, dx-spacer.
- Shared code lives in `shared/` and is copied into each mod by `shared/sync.sh`.
- Shared keys: `<mod>.<key>` for one mod's state, `dx.<key>` for the suite's.
- Themes: Herdr app themes are generated (`themes/dx-*.json`) from one registry, `mods/dx-statusline/themes.json`. Layouts use theme colour names, never hex, and have no `theme` of their own.
- Herdr's own mods (workspace-chrome, spacer) are referenced, never shipped.

## Scope
- Every panel ships. When a panel's tool (gh, Linear key, icalPal, Obsidian, nvim socket) is missing,
  the panel shows a setup empty state and leaves the panel switcher. It never errors.

## Configuration
Each value lives in the first layer that can hold it:
1. **Auto-detect**: GitHub user (`gh api user`), Linear workspace (API), vaults (Obsidian's `obsidian.json`),
   PR scope `involves:@me`.
2. **`.env`** (gitignored; ships `.env.example`): secrets only, e.g. `LINEAR_API_KEY`.
3. **`dx.toml`** (gitignored; ships `dx.example.toml`): text settings such as repos root, optional org
   filter, vault order, and key changes. TOML, not JSON: it allows comments, so the template ships
   every setting commented out at its default, and key modes read as sections.
4. **Settings › Look** (layout options): anything that is a switch or a choice.

## Themes
- Two options: **Theme** (family, at most 6) and **Variant**.
- Variant is stored as a generic value: darkest / dark / dim / light.
- dx-statusline rewrites the Variant labels to the chosen family's real names and lists only the
  variants that family has. A saved variant the family lacks falls back to the nearest one.

## Keys
- The maintainer's bindings are the defaults.
- `dx.toml` changes keys per mode: `[keys.prefix]`, `[keys.vault]`, `[keys.resize]`. A value is an action,
  `{ do, label }`, or `""` to unbind. Changes survive updates and apply on save.
- Global keys (`keys.dx.json`) are merged add-only. An existing binding wins, and install reports the clash.

## Platforms
- macOS and Linux. Platform differences live in `shared/core.js` helpers and in `install.sh` (⌘ keys become Alt on Linux). The Agenda is macOS-only (macOS Calendar) and says so.
- CI runs the full check on macOS and the shape, code and install checks on Ubuntu.

## Install
- `./install.sh` copies the files; `--watch` keeps copying repo changes (maintainer); `--uninstall` removes what it installed.
- It records what it installed in `.dx-installed` and only ever removes those, so a person's own `dx-*` file survives.
- No symlinks: Herdr hot-reloads only files saved inside its own folder (a symlinked mod never reloads), and Herdr writes into layout files.
- Herdr's own files, `settings.json`, `.env` and `dx.toml` are never touched. Keys are merged add-only into `layout:dx-*` sections only, so other layouts keep every key (⌃h/j/k/l included).

## Docs and agent files
- README, `docs/` (config, keys, panels, decisions), GLOSSARY, CHANGELOG, LICENSE.
- AGENTS.md is the single source for agents: map, naming, gotchas, "done when"; cross-mod contracts in `docs/contracts.md`.
  CLAUDE.md contains only `@AGENTS.md`. The `.agents/skills/dx-setup` skill helps a teammate install and configure.

## Releases
- Conventional commits on `main`, always: a `commit-msg` hook locally, a PR-title check on GitHub (PRs are squash-merged).
- release-please keeps one release PR open; merging it tags `vX.Y.Z` and publishes the GitHub release. No hand-written changelog.
- SemVer from 0.1.0. While 0.x, breaking changes bump the minor and everything else the patch. Breaking means a person has to change their setup: `dx.toml` keys, default keys, removed layouts or panels.
- `install.sh` records the installed version (`.dx-version`) and prints the step on update.

## Checks
`scripts/check.sh` runs as a pre-commit hook and, once the repo is public, as a GitHub Action:
1. Privacy: gitleaks, plus a grep for absolute home paths, emails and iCloud paths, plus a gitignored `.private-patterns` file.
2. Shape:
   - JSON is valid;
   - layout options follow Herdr's rules;
   - themes fill every colour slot;
   - every mod is `dx-*` with a mod.json;
   - shared copies have no drift.
3. Code: biome, shellcheck, `node --check`.
4. Install/uninstall test in a temp dir.
5. Local only: `herdr-app check`.
No unit tests yet.

