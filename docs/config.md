# Configuration

Most things need no setup. Each setting comes from the first place on this list that has it:

1. **Auto-detected**:
   - your GitHub login (`gh`);
   - your Linear workspace (from the Linear API, once a key is set);
   - your Obsidian vaults (Obsidian's own `obsidian.json`).
2. **`dx.toml`**: text settings and key changes.
3. **`.env`**: secrets.
4. **Settings › Look** (⌘,) while `dx-main` is shown: switches and choices.

`dx.toml` and `.env` live in Herdr's config folder (`~/.config/herdr-app`). `./install.sh` creates them from the examples the first time and never overwrites them. They are never part of the repo.

## `dx.toml`

The file starts as a copy of [`dx.example.toml`](../dx.example.toml): every setting, commented out at its default, with a line on what it does. Uncomment a line and change it. Saving applies it within a couple of seconds; panels pick up `[github]`, `[linear]` and `[vaults]` on their next refresh (`r`).

```toml
[github]
orgs = ["my-company"]              # their open PRs also show under Pull requests › All
repos_roots = ["~/Development"]    # where "review" looks for <root>/<repo>

[linear]
workspace = "my-company"           # linear.app/<slug>; learned from the API when a key is set

[vaults]
order = ["Work", "Personal"]       # these first, the rest A–Z
hide = ["Archive"]
paths = ["~/notes"]                # plain markdown folders as vaults, no Obsidian needed

[keys.prefix]                      # ⌃␣ then a key
z = ""                             # unbind ⌃␣ z
o.p = "dx-prs.focus"               # ⌃␣ o p: change the action, keep the label
w.l = { do = "dx-vault.open:Work", label = "Work" }
g._label = "+git"                  # a new group…
g.s = "send:git status\n"          # …and a key in it

[keys.vault]                       # the same keys, but only while a vault shows
m = ""

[keys.resize]                      # resize mode (⌃␣ r)
x = "exit"
```

How keys work:
- A value is an action, `{ do = "<action>", label = "…" }`, or `""` to unbind.
- `o.p` means ⌃␣ o p. A new top-level key joins the *App* group.
- `[keys.vault]` changes a key for vaults only; `[keys.prefix]` changes it everywhere it works.
- Copy mode's vim keys are fixed.
- `docs/keys.md` lists the defaults and the actions you can use.

If the file doesn't parse, a toast says where, and the suite keeps running on its defaults until you fix it.

## `.env`

```sh
# Linear personal API key, for the Inbox panel.
# Create one at linear.app › Settings › Security & access › Personal API keys.
LINEAR_API_KEY=lin_api_...
```

The file is created with `chmod 600`. Without a key, the Inbox shows only GitHub.

## Settings › Look (`dx-main`)

| Option | Values |
|---|---|
| Theme | Catppuccin, Tokyo Night, Rosé Pine, Gruvbox, Nord, Dracula |
| Variant | The chosen theme's own variants, e.g. Mocha/Macchiato/Frappé/Latte or Night/Storm/Moon/Day |
| Pane gaps | Off, 4, 8, 12 |

The theme applies to all three dx layouts. ⌃␣ ⇧T switches it from the keyboard. If you switch to a theme that lacks your variant, you get its nearest one.
