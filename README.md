# herdr-dx

A suite of layouts, panels and themes for the [Herdr](https://herdr.dev) desktop app: a coding layout with side panels for pull requests, notifications, your calendar, files and git changes; Obsidian vaults inside Herdr; a tmux-style prefix key; and six themes with their variants.

Requires Herdr 0.1.20 or newer, on macOS or Linux. On Linux the ⌘ shortcuts are Alt (⌘1 → Alt+1), and the Agenda (macOS Calendar) isn't available.

![dx-main: a Claude Code agent and its two subagents adding rate limiting, with the Changes panel](docs/screenshots/dx-main.png)

<sub>A demo: the repos, notes and agents' tasks are made up (`scripts/demo/run.sh`).</sub>

## What you get

- **dx-main**:
  - sidebar with spaces, agents and vaults;
  - tabs and panes;
  - a right panel stack: Files, Changes, Pull requests, Agenda, Inbox;
  - a status bar with git and Claude Code session info.
- **dx-vault**: an Obsidian vault as a layout: browse and read notes, and a Claude Code agent beside them.
- **dx-zen**: one centred pane, nothing else.
- **⌃␣ prefix keys** with a which-key list.
- **Themes**: Catppuccin, Tokyo Night, Rosé Pine, Gruvbox, Nord and Dracula, each with its own dark and light variants. Switch them in Settings › Look or with ⌃␣ ⇧T.

| dx · vault | dx · zen |
|---|---|
| ![dx-vault: a note, and an agent answering a question about it](docs/screenshots/dx-vault.png) | ![dx-zen: one centred pane](docs/screenshots/dx-zen.png) |

## Install

```sh
git clone <this repo> herdr-dx
cd herdr-dx
./install.sh
```

Then in Herdr: ⌘⇧L → **dx-main**.

`./install.sh` copies only `dx-*` files into `~/.config/herdr-app`. It adds the suite's keys to `keys.json` without changing any key you already use, and creates `dx.toml` and `.env` for your settings. To update, `git pull` and run `./install.sh` again. To remove the suite, run `./install.sh --uninstall`.

## Set up the panels you want

Every panel works out of the box or tells you what it needs:

| For | Install |
|---|---|
| Pull requests, GitHub inbox | [`gh`](https://cli.github.com), then `gh auth login` |
| Linear inbox | an API key in `~/.config/herdr-app/.env` |
| Agenda | `gem install icalPal`, plus Full Disk Access for Herdr Core |
| Vaults | Obsidian |
| Neovim navigation and file links | `extras/nvim-herdr.lua` |
| Claude Code info in the status bar, and its subagents in Agents | `extras/claude-statusline.sh` |

## Docs

- [Configuration](docs/config.md): `dx.toml`, `.env`, Settings options
- [Keys](docs/keys.md)
- [Panels](docs/panels.md): what each part does and needs
- [Glossary](GLOSSARY.md)
- [Releasing](docs/releasing.md): conventional commits, versions, changelog
- [Screenshots](docs/screenshots.md): retaking the pictures from a demo Herdr

## Working on the suite

Edit files in this repo and keep `./install.sh --watch` running, so Herdr reloads each change. Run `scripts/check.sh` before committing; `scripts/install-hooks.sh` runs it on every commit. Agents should start with [AGENTS.md](AGENTS.md).

## License

MIT
