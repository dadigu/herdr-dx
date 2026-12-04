# Keys

## Prefix: ⌃␣ (ctrl-space)

Press ⌃␣, then a key. If you pause, a which-key list shows what's next. Esc cancels. ⌃␣ ? lists every key. Keys marked *code* work only in `dx-main`; keys marked *vault* only in `dx-vault`.

| Keys | Does |
|---|---|
| h j k l | swap the pane left / down / up / right *(code)* |
| v / - | split right / down *(code)* |
| x | close the pane *(code)* |
| m | zoom the pane *(code)*; maximise *(vault)* |
| r | resize mode *(code)* |
| z | zen mode (`dx-zen`) *(code)* |
| t c / r / x / n / p / 1–9 | tabs: create, rename, close, next, previous, go to *(code)* |
| s c / r / x / n / p / f / 1–9 | spaces: create, rename, close, next, previous, projects, go to *(code)* |
| o f / g / p / a / n | open a side panel: Files, Changes, Pull requests, Agenda, Inbox *(code)* |
| o , | Herdr settings |
| w 1–5 | open a vault (in your vault order) |
| w c / f / e / a | back to code, focus notes, edit note, ask the agent *(vault)* |
| n / p | next / previous tab *(code)* |
| ⇧J / ⇧K | next / previous space |
| a / ⇧A | next / previous agent *(code)* |
| 1–9 / ⇧1–9 | go to tab / space |
| space | copy mode |
| : | command palette |
| f | projects |
| b / ⇧B | toggle the sidebar / the right panel |
| ↵ | scratch shell |
| ⇧T c t r g o d | theme: Catppuccin, Tokyo Night, Rosé Pine, Gruvbox, Nord, Dracula |
| ⇧T v / n | next variant / next theme |

To change these, use `[keys.prefix]` / `[keys.vault]` in `dx.toml` (see `docs/config.md`). Any action from Herdr's `herdr-app commands` works, as does `<mod>.<command>` from `docs/contracts.md`.

## Global keys (installed into `keys.json`, only while a dx layout is shown)

On Linux the installer binds Alt where this table says ⌘ (⌘1 → Alt+1, ⌘O → Alt+O), ⌘⌥ becomes Ctrl+Alt, and ⌘⇧P is Ctrl+Shift+P.

| Keys | Does |
|---|---|
| ⌃␣ | prefix |
| ⌘1–9 | tab 1–9 (in `dx-vault`: vault 1–9) |
| ⌃1–9 | space 1–9 |
| ⌘J / ⌘K, ⌘⌥] / ⌘⌥[ | next / previous space |
| ⌘⇧P | dx command palette |
| ⌘O / ⌘⇧O | open the first / second toast |
| ⌃h ⌃j ⌃k ⌃l | move between panes, through Neovim splits too (see `extras/nvim-herdr.lua`) |

The installer only adds keys you haven't bound. When a key clashes it keeps yours and prints the clash. In dx layouts ⌃h/j/k/l are taken from programs (a shell's ⌃l clears the screen); to give one back, bind it to `"terminal"` in the `terminal` section of `keys.json`, which wins over layout sections.

## Resize mode (⌃␣ r)

| Keys | Does |
|---|---|
| h j k l, arrows | move the focused pane's border |
| ⇧H ⇧J ⇧K ⇧L | the same, bigger steps |
| [ / ] | sidebar narrower / wider |
| { / } | right panel wider / narrower |
| 0 | both side columns back to default |
| esc, ↵, q, r, ⌃␣ | leave |

Change them in `[keys.resize]`.

## In side panels

| Keys | Does |
|---|---|
| j / k, g / G | move, top / bottom |
| h / l | previous / next tab within the panel |
| ⇧H / ⇧L | previous / next side panel |
| r | refresh |
| esc or ⌃h | back to the pane |

Each panel's footer lists its own keys.
