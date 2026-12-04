# herdr-dx: agent guide

herdr-dx is a suite of layouts, mods (small JavaScript panels) and themes for the **Herdr desktop app**. It is installed into Herdr's config folder (`~/.config/herdr-app`, or `$HERDR_APP_HOME`).

- **Herdr's own manual:** run `herdr-app --skill`. Read it before touching mods or layouts.
- **API types:** `herdr.d.ts` and `gpui-kit.d.ts` in that folder.

## The one rule: edit the repo, then install

Files are copied into Herdr's folder, never linked, because Herdr only hot-reloads files saved inside its own folder.

1. Make the change in this repo.
2. Install it: run `./install.sh` once, or keep `./install.sh --watch` running while you work.

An edit made in `~/.config/herdr-app/mods/dx-*` is lost on the next install.

## Map

| Path | What |
|---|---|
| `layouts/dx-{main,vault,zen}.json` | The three layouts. `dx-main` declares the Settings › Look options. |
| `mods/dx-*/` | One mod per folder: `main.js` and `mod.json`, plus its svg icons. |
| `shared/*.js` | Code used by several mods. `shared/sync.sh` copies it into each mod as `kit.js`, `kit-panel.js`, … (gitignored), as listed in `shared/manifest`. |
| `mods/dx-statusline/themes.json` | Theme registry: theme → variants → palette. This is the single source for all colours. |
| `layouts/dx-*.svg` | Settings › Look pictures of the layouts, drawn by `scripts/build-previews.py`. Change a layout's look, redraw its picture. |
| `docs/screenshots/*.png`, `preview.png` | The README pictures and herdr.dev's card, shot from a demo Herdr by `scripts/demo/run.sh`. After a visible change, retake them: follow `docs/screenshots.md`. |
| `themes/dx-*.json` | Herdr app themes, generated from the registry by `scripts/build-themes.py`. |
| `mods/dx-statusline/keymap.json` | Default keys: the ⌃␣ prefix map (`groups`) and resize mode (`resize`). |
| `keys.dx.json` | Global bindings, merged into the user's `keys.json` (add-only, `layout:dx-*` sections only). |
| `dx.example.toml`, `.env.example` | Personal config templates. The real files live only in Herdr's folder. `dx.example.toml` is generated from `keymap.json` by `scripts/build-config.py`: change keys there, not in the example. |
| `version.txt`, `release-please-config.json`, `.github/workflows/release.yml` | Releases, run by release-please from conventional commits: `docs/releasing.md`. |
| `docs/` | Human docs, plus the cross-mod contracts (`docs/contracts.md`). |

## Naming

- Every layout, mod and theme file is `dx-<name>`. Mod names say what the mod is: `dx-prs`, `dx-inbox`, not `-modern` or `-plus`.
- Commands are `<mod>.<command>`, e.g. `dx-prs.preview:<id>`.
- Shared keys are `<mod>.<key>` for one mod's state (`dx-vault.roots`) and `dx.<key>` for suite-wide state (`dx.colors`, `dx.theme`).
- Herdr owns un-prefixed keys such as `layout`, `sidebar.width`, `space.colors` and `agents.sort`. Read them; never rename them.
- Words follow `GLOSSARY.md`.

## Contracts between mods

Mods can't import each other. They talk through shared keys, commands, overlays, files and layout ids. Renaming any of these breaks the other side without an error.

**Before renaming a key, command, id or file, read [`docs/contracts.md`](docs/contracts.md) and grep the name across `mods/`, `layouts/`, `keys.dx.json` and `keymap.json`.**

## Personal data

The repo is public. User-specific values come, in this order of preference, from:
1. auto-detection (gh, Obsidian's `obsidian.json`, APIs);
2. `dx.toml` (text settings, snake_case keys), read with `config()` from `shared/config.js`;
3. `.env` (secrets), available as `config().env`;
4. layout options (switches and choices).

Write generic defaults in code. `scripts/check.sh` scans for home paths, emails, secrets and the maintainer's `.private-patterns`.

## Gotchas

- **macOS and Linux:** use the `shared/core.js` helpers, never the macOS commands: `openPath`/`openUrl` (not `open`; outside links go through `openUrl`), `copyText` (not `pbcopy`), `loginArgv`/`shellArgv` (not `zsh`), `STAT_SH` (not `stat -f`), `obsidianConfig()`, and `hc()` from `herdr` (not `exec("hc")`). `scripts/check-shape.py` fails on the old forms. `keys.dx.json` is written in macOS keys; `install.sh` turns ⌘ into Alt elsewhere.
- **`herdr-app check`** runs `init()` for real: start network calls, timers' work and shared-state writes only `if (!checking())`.
- **`EditorState.new`** can't run during render (async function bodies run synchronously there too). Create states in `apply()`, `cx.spawn`, or `cx.timer.after(0)`.
- **Animations:** animate opacity only. Size loops step in whole pixels and loop there-and-back, so they look janky.
- **Layout choice options:** 2–6 choices, and the default must be one of them. There is no show/hide rule and no text field. Variant labels are relabelled per theme by `dx-statusline` (`syncVariantOption`).
- **Blur:** a script FocusHandle has no blur event. `watchBlur` polls while the panel is focused.
- **Colours:** read `C.<slot>` at render time, never in module-level constants, so theme switches apply live. Layouts use Herdr colour names (`chrome`, `accent`, `border`), never hex.
- **Missing tools:** a panel whose tool is missing renders `setupState`, not an error. Check with `missing("<cmd>")`.
- **Testing:** `terminal.send_key` types into whatever terminal is focused, often the user's own prompt. Test with `herdr-app do <mod>.<cmd>` and `herdr-app shot` (it writes `herdr-shot.png` into the current folder, so run it from a scratch folder).

## Done when

- `scripts/check.sh` passes: privacy, shape, lint, install test, and `herdr-app check` when Herdr is installed.
- After `./install.sh`, `herdr-app status` lists no errors for `dx-*`.
- A `herdr-app shot` of the changed panel looks right, in a dark theme and in a light one.
- Docs touched by the change are updated: `docs/config.md` for new settings, `docs/keys.md` for keys, and `docs/contracts.md` for keys/commands/ids.
- Commits are conventional commits (`feat(dx-vault): …`, `fix: …`, `feat!: …` for breaking); they write the changelog and pick the version. Rules in `docs/releasing.md`. Never edit `CHANGELOG.md` or `version.txt` by hand.
