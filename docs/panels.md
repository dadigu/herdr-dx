# Panels

What each part of the suite does and what it needs. When a panel's tool is missing, the panel says what to install instead of showing an error.

## Layouts

- **dx-main**: the coding layout.
  - Left sidebar: spaces, agents and vaults.
  - Middle: tabs and panes.
  - Right: a stack of side panels.
  - Bottom: the dx status bar.
- **dx-vault**: an Obsidian vault opened inside Herdr:
  - a note browser;
  - the rendered note;
  - a Claude Code agent running in the vault folder.
- **dx-zen**: one pane, centred, with nothing else on screen (⌃␣ z).

## Sidebar

| Part | Mod | Needs |
|---|---|---|
| Spaces | `dx-spaces` | git; `hc` remote machines (optional) |
| Agents | `dx-agents` | none. Claude Code's running subagents show under their agent once `extras/claude-statusline.sh` is your status line |
| Vaults | `dx-vault` | Obsidian (any install: macOS, Linux, Flatpak, Snap). Vaults come from Obsidian's own list, plus any markdown folders in `dx.toml` `[vaults] paths`; set order and hide them there too. `e` needs `nvim`, `c` needs `zoxide`, `fzf` and `nvim`; Claudian session titles need `jq`. On Linux, "ask agent" needs `wl-clipboard` or `xclip`. |

## Side panels (right; ⌃␣ o …, ⇧H/⇧L to cycle)

| Panel | Mod | Needs |
|---|---|---|
| Files | `dx-files` | none |
| Changes | `dx-changes` | git. `delta` is optional (`o` opens a diff in it). |
| Pull requests | `dx-prs` | `gh`, signed in. `tuicr` is optional (↵ opens a review in it). |
| Agenda | `dx-agenda` | macOS only: `icalPal` (`gem install icalPal`), and Full Disk Access for Herdr Core |
| Inbox | `dx-inbox` | `gh` for GitHub; `LINEAR_API_KEY` in `.env` for Linear |

The Pull requests preview (␣) shows:
- checks and reviewers;
- unresolved threads;
- the description, with highlighted code blocks;
- action buttons: merge, approve, comment, re-run, open Linear.

## Status bar (`dx-statusline`)

The bar shows the focused pane's folder and git state, and the Claude Code session when the focused pane runs Claude (model, context, rate limits). It also owns:
- the ⌃␣ prefix and its which-key list;
- copy, resize and zen modes;
- the scratch shell;
- the theme switcher.

To show Claude Code's details in the bar, use `extras/claude-statusline.sh` as Claude Code's status line.

## Everything else

| Part | Mod | Notes |
|---|---|---|
| Tab bar | `dx-tabs` | Includes the side-panel switcher and the Inbox badge. |
| Pane header | `dx-pane-header` | Shows the program name only. |
| Window chrome | `dx-chrome` | Sidebar footer. |
| Zen pane | `dx-pane`, `dx-spacer` | Used by `dx-zen`. |
| Command palette | `dx-palette` | ⌘⇧P. Searches spaces, PRs, the inbox, agenda and vaults. |
| Toasts | `dx-toasts` | Notifications at the top centre; ⌘O opens one. |
| Scratch shell | `dx-scratch` | ⌃␣ ↵ |
| Navigation | `dx-nav` | ⌃h/j/k/l across panes and Neovim splits. Neovim needs `extras/nvim-herdr.lua`. Without it, keys still pass through, with a short lag. |
| File links | `dx-nvim-links` | ⌘-click a path in any terminal to open it in Neovim at its line (in the Neovim already running in the space, else a new pane). In `dx-vault`, a note opens in the note view. On macOS, an image opens in Quick Look (Esc closes it). |
