#!/bin/sh
# Install, update or remove the dx suite in Herdr's config folder.
#
#   ./install.sh              copy the suite in (run again to update)
#   ./install.sh --watch      copy, then keep copying repo changes (working on the suite)
#   ./install.sh --uninstall  remove everything named dx-* and the dx key bindings
#   ./install.sh --version    the repo's version, and the one installed
#
# Target: $HERDR_APP_HOME, else ~/.config/herdr-app. Only dx-* files are
# written, and only files this script installed (listed in .dx-installed) are
# removed. settings.json, keys you already bound, dx.toml and .env are never
# overwritten. Files are copied, not linked: Herdr only hot-reloads files saved
# inside its own folder.
set -eu

REPO=$(cd "$(dirname "$0")" && pwd)
DEST=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
MODE=copy
for arg in "$@"; do
  case $arg in
    --watch) MODE=watch ;;
    --uninstall) MODE=uninstall ;;
    --version) MODE=version ;;
    -h | --help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg (see --help)" >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

# Leave a dx layout before its mods go away (only for the real Herdr folder).
leave_dx_layout() {
  [ -z "${HERDR_APP_HOME:-}" ] && have herdr-app || return 0
  herdr-app status 2>/dev/null | grep -q '"layout": "dx-' || return 0
  herdr-app 'do' layout.switch '{"name":"main"}' >/dev/null 2>&1 || true
}

# keys.dx.json -> keys.json. add: add missing bindings, keep the person's on a
# clash and report it. remove: drop bindings that still match keys.dx.json.
# keys.dx.json is written with macOS keys; elsewhere Cmd becomes Alt
# (cmd-1 -> alt-1, cmd-alt-] -> ctrl-alt-]) and ⌘⇧P becomes ctrl-shift-p.
merge_keys() {
  if ! have python3; then
    say "! python3 not found: merge keys.dx.json into $DEST/keys.json by hand"
    return 0
  fi
  python3 - "$1" "$REPO/keys.dx.json" "$DEST/keys.json" "$(uname)" <<'PY'
import json, os, sys
mode, src, dst, system = sys.argv[1:]
ours = json.load(open(src))
def local(key):
    if system == "Darwin" or not key.startswith("cmd-"):
        return key
    if key == "cmd-shift-p":
        return "ctrl-shift-p"
    return ("ctrl-" if key.startswith("cmd-alt-") else "alt-") + key[4:]
ours = {s: {local(k): a for k, a in b.items()} for s, b in ours.items()}
keys = json.load(open(dst)) if os.path.exists(dst) else {}
changed = False
# Bindings older versions added and this one doesn't: dropped while they still
# match (ctrl-h/j/k/l moved from "terminal", every layout, to the dx layouts).
RETIRED = {"terminal": {"ctrl-h": "dx-nav.left", "ctrl-j": "dx-nav.down", "ctrl-k": "dx-nav.up", "ctrl-l": "dx-nav.right"}}
for section, binds in RETIRED.items():
    mine = keys.get(section, {})
    for key, action in binds.items():
        if mine.get(key) == action:
            del mine[key]; changed = True
    if section in keys and not mine:
        del keys[section]
for section, binds in ours.items():
    mine = keys.setdefault(section, {})
    for key, action in binds.items():
        if mode == "add":
            if key not in mine:
                mine[key] = action; changed = True
            elif mine[key] != action:
                print(f"  keys: kept your {section} {key} = {mine[key]!r} (dx wants {action!r})")
        elif mine.get(key) == action:
            del mine[key]; changed = True
    if mode == "remove" and not mine:
        del keys[section]
if changed:
    tmp = dst + ".tmp"
    with open(tmp, "w") as f:
        json.dump(keys, f, indent=2, ensure_ascii=False); f.write("\n")
    os.replace(tmp, dst)
PY
}

# What this script installed, one path per line, kept in $DEST/.dx-installed.
# Only these are ever removed, so a dx-* file of your own is safe. Without the
# list (installs before it existed) only paths the repo has count as ours.
LIST="$DEST/.dx-installed"
repo_paths() {
  (cd "$REPO" && for p in mods/dx-* layouts/dx-*.json layouts/dx-*.svg themes/dx-*.json; do [ -e "$p" ] && echo "$p"; done)
}

# Remove what we installed; with "stale", only what the repo no longer has.
prune() {
  { if [ -f "$LIST" ]; then cat "$LIST"; fi; [ "${1:-}" = stale ] || repo_paths; } | sort -u | while read -r rel; do
    case $rel in mods/dx-* | layouts/dx-*.json | layouts/dx-*.svg | themes/dx-*.json) ;; *) continue ;; esac
    [ -e "$DEST/$rel" ] || [ -L "$DEST/$rel" ] || continue
    if [ "${1:-}" = stale ] && [ -e "$REPO/$rel" ]; then continue; fi
    rm -rf "${DEST:?}/$rel"
    say "  removed $rel"
  done
}

# Copy the suite. rsync writes only changed files, so Herdr reloads only what
# changed; files Herdr writes into a mod folder are left alone. Layouts: with
# --update, a layout Herdr changed since (saved clicks, Variant labels) wins
# over an older repo copy.
copy_suite() { # [extra rsync flags for layouts]
  "$REPO/shared/sync.sh" >/dev/null
  for m in "$REPO"/mods/dx-*; do
    rsync -a --delete --exclude flavor.json --exclude gpui-kit.d.ts --exclude jsconfig.json "$m/" "$DEST/mods/$(basename "$m")/"
  done
  rsync -a "$REPO"/themes/dx-*.json "$DEST/themes/"
  rsync -a "$@" "$REPO"/layouts/dx-*.json "$DEST/layouts/"
  rsync -a "$REPO"/layouts/dx-*.svg "$DEST/layouts/"
  repo_paths > "$LIST"
}

# Uninstall: Herdr's theme back to its default when it was a dx one (that file
# is gone now), and the suite's caches.
reset_settings() {
  [ -f "$DEST/settings.json" ] && have python3 || return 0
  python3 - "$DEST/settings.json" <<'PY' || say "! couldn't reset settings.json's theme; pick one in Settings › Look"
import json, os, sys
p = sys.argv[1]
s = json.load(open(p))
changed = False
if str(s.get("theme", "")).startswith("dx-"):
    del s["theme"]; changed = True
for name in [n for n in s.get("layouts", {}) if n.startswith("dx-")]:
    del s["layouts"][name]; changed = True
if changed:
    with open(p + ".tmp", "w") as f:
        json.dump(s, f, indent=2, ensure_ascii=False); f.write("\n")
    os.replace(p + ".tmp", p)
PY
  rm -rf "$DEST/data/dx-prs" "$DEST/data/dx-vault"
}

seed() { # example, target
  [ -e "$DEST/$2" ] && return 0
  cp "$REPO/$1" "$DEST/$2"
  say "  created $2 from $1 (edit it to configure the suite)"
}

# version.txt is written by release-please; .dx-version records what's installed.
VERSION=$(cat "$REPO/version.txt" 2>/dev/null || echo unknown)
INSTALLED=$(cat "$DEST/.dx-version" 2>/dev/null || true)
if [ "$MODE" = version ]; then
  say "repo $VERSION, installed ${INSTALLED:-none}"
  exit 0
fi

if [ "$MODE" = uninstall ]; then
  say "Removing the dx suite from $DEST"
  leave_dx_layout
  prune
  if [ -f "$DEST/keys.json" ]; then merge_keys remove || say "! couldn't update keys.json; remove the dx-* bindings by hand"; fi
  reset_settings
  rm -f "$LIST" "$DEST/.dx-version"
  say "Done. Kept dx.toml and .env (delete them yourself if you want them gone)."
  exit 0
fi

have rsync || { say "rsync is needed"; exit 1; }
if [ -z "$INSTALLED" ]; then say "Installing the dx suite $VERSION into $DEST"
elif [ "$INSTALLED" = "$VERSION" ]; then say "Updating the dx suite ($VERSION) in $DEST"
else say "Updating the dx suite $INSTALLED → $VERSION in $DEST (see CHANGELOG.md)"; fi
mkdir -p "$DEST/mods" "$DEST/layouts" "$DEST/themes"
prune stale
copy_suite
seed dx.example.toml dx.toml
seed .env.example .env
chmod 600 "$DEST/.env"
merge_keys add || say "! couldn't merge keys.json (invalid JSON?); add keys.dx.json's bindings by hand"
printf '%s\n' "$VERSION" > "$DEST/.dx-version"

if [ "$MODE" = watch ]; then
  say "Watching $REPO (ctrl-c to stop). Edit files in the repo, not in $DEST."
  while sleep 1; do copy_suite --update; done
fi
say "Done. In Herdr: ⌘⇧L → dx-main. Settings › Look has the dx options."
