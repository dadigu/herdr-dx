# Contracts between mods

Mods can't import each other. They talk through the channels below. A rename that misses one side fails silently, so update both columns together, then grep the old name across `mods/`, `layouts/`, `keys.dx.json` and `mods/dx-statusline/keymap.json`.

Outside the repo, the user's Neovim config calls `dx-nav.edge:<dir>` (see `docs/panels.md` › Navigation).

## Shared keys
These are written with `setShared` and kept in Herdr's `shared.json`.

| Key | Written by | Read by |
|---|---|---|
| `dx.colors` (palette), `dx.theme` {theme, variant, id} | dx-statusline (theme switcher) | every mod via `C` |
| `dx.zen.back` | dx-statusline | dx-statusline |
| `dx-statusline.prefix` / `.path` / `.whichkey` / `.copy` / `.resizing` / `.sidesizes` | dx-statusline | dx-statusline copies; dx-vault reads `prefix` |
| `dx-statusline.keymap` (merged prefix groups) | dx-statusline | dx-palette |
| `dx.configError` (last `dx.toml` parse error) | `config()` | `config()` (one toast per error) |
| `dx-scratch` {overlay, terminal, hiding} | dx-statusline | dx-scratch |
| `dx-toasts.list` / `.width` / `.window` | dx-toasts | dx-toasts |
| `dx-agenda.next` | dx-agenda | dx-statusline |
| `dx-agenda.events` | dx-agenda | dx-palette |
| `dx-prs.index` | dx-prs | dx-palette |
| `dx-prs.changed` | dx-prs dialogs | dx-prs panel |
| `dx-inbox.index` | dx-inbox | dx-palette |
| `dx-inbox.unseen` | dx-inbox | dx-tabs (badge) |
| `dx-inbox.linearWorkspace` | dx-inbox (Linear API) | dx-prs dialogs (ticket links) |
| `dx-vault.roots` [{name, path}] | dx-vault (from obsidian.json + dx.toml) | shared `vaultOf`, dx-statusline, dx-nvim-links |
| `dx-vault.open`, `.sessions.cache`, `.sessions.meta` | dx-vault | dx-vault |
| `dx-vault.back` {space, layout, at} | dx-vault, dx-statusline | dx-vault, dx-statusline |
| `dx-vault.swap`, `dx-vault.focused` | dx-vault, dx-nav | dx-nav, dx-statusline |
| Herdr's own: `layout`, `space.colors`, `agents.sort`, `sidebar.width`, `sidebar.collapsed`, `workspace.panels` | Herdr / shipped mods | various |

## Commands (`<mod>.<command>`; they only reach shown copies)
| Command | Handled by | Sent by |
|---|---|---|
| `dx-statusline.prefix`, `.tab-N`, `.space-N/next/prev`, `.toast-open-N` | dx-statusline | keys.dx.json |
| `dx-statusline.theme:<theme>[/<tier>]\|<tier>\|next\|next-variant` | dx-statusline | keymap.json, CLI |
| `dx-statusline.panel:±1` | dx-statusline | shared panel keys (H/L) |
| `dx-statusline.{exec,resize,copy,zen,scratch,vault-max,toast-test}` | dx-statusline | dx-palette, keymap.json |
| `dx-toasts.open:<n>` | dx-toasts | dx-statusline (⌘O) |
| `dx-nav.<dir>`, `dx-nav.edge:<dir>` | dx-nav | keys.dx.json, Neovim, dx-vault |
| `dx-vault.open:<name\|n>`, `dx-vault.note:<vault>\|<rel>` | dx-vault (list, bar) | dx-palette, keymap.json, dx-nvim-links |
| `dx-vault.nth:<n>`, `.back`, `.edit-open`, `.ask-open`, `.scratch:code\|shell`, `.focus-part:<part>` | dx-vault | dx-statusline, keymap.json, dx-nav |
| `dx-prs.preview:<id>` | dx-prs | dx-palette |
| `<panel mod>.focus` / `.refresh` | that panel | dx-statusline (any `dx-*` panel in `panel-body`) |

## Overlays
| Overlay | Opened by |
|---|---|
| `dx-toasts` window (key "toasts") | dx-toasts `place()` |
| layout root `"toast": "dx-toasts"` | Herdr, on every `notify()` |
| `dx-scratch` | dx-statusline |
| `dx-prs` dialogs {mode, pr, queue} | dx-prs |
| `dx-agents` {sortMenu} | dx-agents |
| shipped `menu`, `new-menu` | dx-tabs, dx-spaces |

## Files
| File | Writer | Reader |
|---|---|---|
| `settings.json` `theme`, `layouts.dx-main.{theme,variant}` | dx-statusline | Herdr |
| `layouts/dx-main.json` `options.variant.choices` (labels) | dx-statusline | Herdr |
| `mods/*/flavor.json` (forces a reload after a theme switch) | dx-statusline | — |
| `dx.toml`, `.env` | the user | `config()` (dx-statusline also polls `dx.toml` to reload keys) |
| `.dx-installed` | install.sh | install.sh (what it may remove) |
| `data/dx-prs/{cache,avatars}` | dx-prs | dx-prs |
| `data/dx-vault/{img,swap-done-*}` | dx-vault | dx-vault |
| `~/.claude/projects/*`, Claudian `*.meta.json` | Claude Code / dx-vault | dx-vault |
| `~/.cache/herdr-nvim/<terminal>.sock` | Neovim | dx-nav, dx-nvim-links |
| `~/.cache/herdr-claude/<terminal>.json` (session, transcript path) | `extras/claude-statusline.sh` | dx-statusline, dx-agents |
| `<transcript>/subagents/agent-*.meta.json` (`description`, `agentType`, `finished`) | Claude Code | dx-agents (running subagents) |

## Layout ids
- `sidebar`, `panel`, `panel-body`, and the stack children `files`, `changes`, `prs`, `agenda`, `inbox`: used by dx-statusline, dx-tabs, shared `toggleSidebar`.
- `vault-note`, `work-body`, `agent-col`, `vault-sessions`, `main`, `whichkey`: used by dx-vault, dx-nav, dx-statusline.
