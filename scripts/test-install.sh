#!/bin/sh
# install.sh against a throwaway Herdr folder: install, update, uninstall.
# Proves only dx-* files are touched and the person's own files survive.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HERDR_APP_HOME="$tmp"
fail() { echo "        $*"; exit 1; }

# Someone's existing setup: a mod, a theme, a key that clashes, settings.
mkdir -p "$tmp/mods/mine" "$tmp/mods/dx-mine" "$tmp/themes"
echo '{}' > "$tmp/mods/mine/mod.json"
echo '{}' > "$tmp/mods/dx-mine/mod.json"
echo '{}' > "$tmp/themes/mine.json"
echo '{"theme":"paper"}' > "$tmp/settings.json"
CMD=cmd; [ "$(uname)" = Darwin ] || CMD=alt
# ctrl-l: theirs. ctrl-h: left by an older dx install (must be dropped).
echo '{"terminal":{"ctrl-l":"terminal","ctrl-h":"dx-nav.left"}}' > "$tmp/keys.json"

./install.sh >/dev/null
for m in mods/dx-*; do [ -f "$tmp/$m/main.js" ] || [ -f "$tmp/$m/link.js" ] || fail "not installed: $m"; done
[ -f "$tmp/mods/dx-statusline/kit.js" ] || fail "shared copies missing"
[ -f "$tmp/layouts/dx-main.json" ] && [ -f "$tmp/layouts/dx-main.svg" ] || fail "layout or its preview missing"
[ -f "$tmp/themes/dx-catppuccin-mocha.json" ] || fail "theme missing"
[ -f "$tmp/dx.toml" ] && [ -f "$tmp/.env" ] || fail "config not seeded"
[ "$(cat "$tmp/.dx-version")" = "$(cat version.txt)" ] || fail "installed version not recorded"
./install.sh --version | grep -q "installed $(cat version.txt)" || fail "--version"
[ "$(stat -c %a "$tmp/.env" 2>/dev/null || stat -f %Lp "$tmp/.env")" = 600 ] || fail ".env not 600"
python3 -c "import json,sys; k=json.load(open(sys.argv[1])); assert k['terminal']=={'ctrl-l':'terminal'}; assert k['layout:dx-main']['ctrl-space']; assert k['layout:dx-main']['ctrl-h']=='dx-nav.left'; assert k['layout:dx-main'][sys.argv[2]+'-1']" "$tmp/keys.json" "$CMD" || fail "keys merge"

# Update: config untouched; a mod we installed that the repo dropped is pruned,
# a dx-* mod of their own is not.
echo '# mine' > "$tmp/dx.toml"
mkdir -p "$tmp/mods/dx-gone"
echo mods/dx-gone >> "$tmp/.dx-installed"
./install.sh >/dev/null
grep -q mine "$tmp/dx.toml" || fail "dx.toml overwritten"
[ ! -e "$tmp/mods/dx-gone" ] || fail "stale mod kept"
[ -f "$tmp/mods/dx-mine/mod.json" ] || fail "their own dx-* mod removed"

# A dx theme picked in the suite is reset on uninstall.
python3 -c "import json,sys; p=sys.argv[1]; s=json.load(open(p)); s['theme']='dx-nord-dark'; s['layouts']={'dx-main':{'theme':'nord'}}; json.dump(s,open(p,'w'))" "$tmp/settings.json"
./install.sh --uninstall >/dev/null
python3 -c "import json,sys; s=json.load(open(sys.argv[1])); assert 'theme' not in s and not s.get('layouts')" "$tmp/settings.json" || fail "dx theme left in settings.json"
[ "$(ls -d "$tmp"/mods/dx-* "$tmp"/layouts/dx-* "$tmp"/themes/dx-* 2>/dev/null)" = "$tmp/mods/dx-mine" ] || fail "dx files left after uninstall"
[ ! -e "$tmp/.dx-installed" ] && [ ! -e "$tmp/.dx-version" ] || fail ".dx-installed or .dx-version left"
[ -f "$tmp/mods/mine/mod.json" ] && [ -f "$tmp/mods/dx-mine/mod.json" ] && [ -f "$tmp/themes/mine.json" ] && [ -f "$tmp/settings.json" ] || fail "own files removed"
[ -f "$tmp/dx.toml" ] || fail "dx.toml removed"
python3 -c "import json,sys; k=json.load(open(sys.argv[1])); assert 'layout:dx-main' not in k; assert k['terminal']=={'ctrl-l':'terminal'}" "$tmp/keys.json" || fail "keys not restored"
