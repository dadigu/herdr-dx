# Screenshots

The README pictures (`docs/screenshots/dx-*.png`) and herdr.dev's card (`preview.png`) come from a **demo Herdr**: a second window with its own home and core, made-up repos, and real Claude Code agents doing small tasks in them. Nothing in the pictures may come from a real machine: the repo is public.

Retake them after a visible change: a layout, a panel, a theme, the sidebar.

## Steps

1. Run `scripts/demo/run.sh all`. It takes a few minutes, mostly waiting for the agents.
   - Set `DX_DEMO_FONT` and `DX_DEMO_UI_FONT` for nicer fonts, e.g. a Nerd Font and the system UI font.
2. Look at every picture yourself. Done means you checked each one for:
   - names, emails, user names, home folders (`/Users/<name>`, `/home/<name>`);
   - real repos, orgs, branches, PRs, issues, calendar events, notes, vault names;
   - toasts and dialogs (welcome, trust, update): retake if one is in view.
3. Run `scripts/demo/run.sh down`. Done means the demo window is closed and the made-up folder, the demo home and the agents' transcripts are gone.
4. Run `scripts/check.sh`, then show the person the pictures before they commit.

## What the script does

| Step | What |
|---|---|
| `up` | Makes the world with `scripts/demo/world.sh` (repos `api-server`, `web-app`, `infra` and a `notes` folder in `~/code`, marked with `.dx-demo`). Installs the suite into `/tmp/dx-demo/app` and opens a second Herdr window there. |
| `stage` | Opens a note in the vault and asks its agent about it. Starts agents in `web-app` and `api-server` (two parallel subagents), answers Claude Code's folder-trust question, and shows the Changes panel. |
| `shot` | Waits for the subagents, then saves `dx-main`, `dx-vault` and `dx-zen` with `herdr-app shot` and copies `dx-main` to `preview.png`. |
| `down` | Closes the demo window and core, deletes the world and the demo home. |

How it stays separate from the person's own Herdr:

- `HERDR_APP_HOME=/tmp/dx-demo/app` picks the demo window; `HC_SESSION=dxdemo` and `XDG_STATE_HOME` give it its own core and fresh shell history.
- `GH_CONFIG_DIR` is empty, so `gh` is signed out: no real PRs or orgs.
- `dx.toml` hides every Obsidian vault on the machine and adds only `~/code/notes` (`[vaults] paths`).
- The agents run with `--permission-mode acceptEdits` and only read, edit and subagent tools.

## Gotchas

- Stay out of the Inbox, Agenda and Pull requests panels: they show real accounts.
- `/tmp/dx-demo` is short on purpose: core socket paths cap at about 100 bytes, and macOS's `$TMPDIR` is too long.
- `~/code` must not exist (or be a demo folder); pass `DX_DEMO_CODE` for another path. The path shows in the pictures, so keep it short and generic.
- The Claude Code banner shows the plan name and usage numbers. Fine to show; a name or email is not.
- Claude Code remembers the demo folders as trusted in `~/.claude.json`. That's harmless; the script leaves the file alone.
- The demo agents share `~/.cache/herdr-claude` with the person's agents. Terminal ids can clash for a moment; each agent rewrites its own file on its next turn.
- `hc send` waits while someone typed recently, and the trust answer counts as typing: the script sends in the background.
- If a step stalls, `HERDR_APP_HOME=/tmp/dx-demo/app herdr-app shot /tmp/look.png` shows the demo window; `HC_SESSION=dxdemo XDG_STATE_HOME=/tmp/dx-demo/state hc ls` lists its terminals. Never run `hc` commands without those variables: they'd reach the person's own core.
