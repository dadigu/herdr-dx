# Glossary

The words used in code, docs and UI. Use them as defined here.

- **Suite**: everything in this repo, installed as a whole.
- **Layout**: a Herdr screen arrangement (`layouts/dx-*.json`). The suite has three: *dx-main*, *dx-vault* and *dx-zen*.
- **Mod**: one folder under `mods/`, a JavaScript program Herdr runs. A mod renders one or more *parts* of a layout.
- **Shared code**: `shared/*.js`, copied into each mod as `kit*.js` by `shared/sync.sh`. Mods never import each other.
- **Space / tab / pane**: Herdr's own terms. A *space* is a project (usually a repo), a *tab* is a group of *panes*, and a *pane* shows one terminal.
- **Sidebar**: the left column (spaces, agents, vaults).
- **Side panel**: one view in the right column's stack: Files, Changes, Pull requests, Agenda, Inbox. A focused side panel becomes a *card*: pane background with an accent border.
- **Status bar**: the bottom line, drawn by `dx-statusline`.
- **Prefix**: ⌃␣, the leader key; the keys after it make a *key path*, such as `o p`. *Which-key* is the list that appears when you pause after the prefix.
- **Vault**: an Obsidian vault. *Vault mode* is the dx-vault layout showing one.
- **Theme**: a colour family (Catppuccin, Tokyo Night…). **Variant**: one version of a theme, stored as a *tier* (darkest, dark, dim, light) and shown under the theme's own name (Mocha, Storm, Dawn…). **Palette**: a variant's colours, always in Catppuccin slot names (`base`, `mantle`, `mauve`…).
- **Setup state**: what a panel shows when its tool is missing or signed out.
- **Config**: the user's own settings (`dx.toml`, `.env`), which live only in Herdr's folder.
- **Contract**: a name two mods both rely on: a shared key, a command, a layout id or a file. See `docs/contracts.md`.
