---
name: dx-setup
description: Install and configure the herdr-dx suite for someone. Use for setting up herdr-dx, connecting one of its panels (PRs, Inbox, Agenda, Vaults), or a dx panel that shows a setup card.
---

# Set up herdr-dx

Walk the person through it one step at a time. Read `docs/config.md` and `docs/panels.md` first; they are the reference for every value below.

1. **Herdr.** Run `herdr-app status`. Herdr must be running, version 0.1.20 or newer (`herdr-app --version`). Then read `herdr-app --skill`.
2. **Install.** From the repo root, run `./install.sh` (needs `rsync` and `python3`). On Linux it binds Alt where macOS uses ⌘; say so. Report any `keys: kept your …` lines: those keys stay theirs, and the dx binding is skipped.
3. **Tools.** For each panel in `docs/panels.md`, check its tool:
   - `gh auth status`;
   - `command -v nvim`, `zoxide`, `fzf`, `jq`;
   - macOS: `command -v icalPal`. Linux: skip the Agenda (macOS Calendar only) and check `wl-copy` or `xclip`;
   - Obsidian's `obsidian.json` (macOS: `~/Library/Application Support/obsidian/`; Linux: `~/.config/obsidian/`, or the Flatpak/Snap path in `shared/core.js` `obsidianConfig`).
   List what's missing, with the install command for their system (`uname`; Homebrew on macOS, their distro's package manager on Linux), and ask which panels they want. Install only what they say yes to.
4. **`dx.toml`** (in Herdr's folder). Ask:
   - which GitHub orgs should show under Pull requests › All;
   - where their repos are checked out;
   - the order of their vaults, if they have any.
   Uncomment and fill only the lines they answered; leave the rest commented.
5. **Linear (optional).** Tell them to paste their key into `~/.config/herdr-app/.env` themselves (`LINEAR_API_KEY=…`). Never ask for the key in chat, and never print it.
6. **Extras (optional).** Offer each one; only copy files or change their configs after a yes:
   - `extras/nvim-herdr.lua` (into `~/.config/nvim/plugin/`);
   - `extras/claude-statusline.sh` (Claude Code's `statusLine`).
7. **Switch.** Run `herdr-app do layout.switch '{"name":"dx-main"}'`, then `herdr-app status`.

Done when:
- `herdr-app status` lists no `dx-` errors;
- every panel they asked for shows data or its empty state, not a setup card;
- they've seen ⌃␣ ? (all keys) and ⌃␣ ⇧T (themes).
