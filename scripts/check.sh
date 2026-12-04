#!/bin/sh
# Everything that must hold before a commit. Runs locally (pre-commit hook,
# see scripts/install-hooks.sh) and in CI. Exit 1 on any failure.
#
#   scripts/check.sh          all checks
#   scripts/check.sh privacy  one part: privacy | shape | code | install | herdr
set -u
cd "$(dirname "$0")/.." || exit 1
ONLY=${1:-}
FAIL=0
CI=${CI:-}

part() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }
ok() { printf '  ok    %s\n' "$*"; }
bad() { printf '  FAIL  %s\n' "$*"; FAIL=1; }
skip() { printf '  skip  %s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
need() { # tool: missing is a failure in CI, a skip locally
  have "$1" && return 0
  if [ -n "$CI" ]; then bad "$1 not installed"; else skip "$1 not installed ($2)"; fi
  return 1
}

# Files that would be committed: tracked plus untracked-but-not-ignored.
files() { git ls-files -co --exclude-standard | while read -r f; do [ -f "$f" ] && printf '%s\n' "$f"; done; }

if part privacy; then
  echo "privacy"
  if need gitleaks "brew/apt install gitleaks"; then
    if gitleaks dir . --no-banner --redact -v >/dev/null 2>&1; then ok "gitleaks: no secrets"; else bad "gitleaks found secrets (run: gitleaks dir . -v)"; fi
  fi
  # Home paths, emails, named iCloud vaults. Generic patterns only; your own
  # words (org, handle, vault names) go in .private-patterns, one per line.
  hits=$(files | grep -v -e '^scripts/check.sh$' | tr '\n' '\0' | xargs -0 grep -n -I -E \
    -e '/(Users|home)/[a-z][a-z0-9_-]+' \
    -e '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}' \
    -e 'iCloud~md~obsidian/Documents/[A-Za-z]' 2>/dev/null |
    grep -v -E 'noreply@|@example\.(com|org)|git@github\.com|@biomejs/' || true)
  if [ -n "$hits" ]; then bad "personal paths or emails:"; printf '%s\n' "$hits" | sed 's/^/        /'; else ok "no home paths or emails"; fi
  if [ -f .private-patterns ]; then
    # The repo's own GitHub URL (github.com/<owner>/<repo>) is public by definition:
    # a hit counts only if a pattern still matches with that URL taken out.
    own=$(git remote get-url origin 2>/dev/null | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
    hits=$(files | tr '\n' '\0' | xargs -0 grep -n -I -i -F -f .private-patterns 2>/dev/null |
      while IFS= read -r l; do
        rest=$l; [ -n "$own" ] && rest=$(printf '%s\n' "$l" | sed "s#github\.com/$own##g")
        if printf '%s\n' "$rest" | grep -q -i -F -f .private-patterns; then printf '%s\n' "$l"; fi
      done || true)
    if [ -n "$hits" ]; then bad ".private-patterns matched:"; printf '%s\n' "$hits" | sed 's/^/        /'; else ok ".private-patterns: clean"; fi
  else
    skip ".private-patterns (add one with your own names to scan for)"
  fi
fi

if part shape; then
  echo "shape"
  if python3 scripts/check-shape.py; then ok "json, layouts, mods, manifest"; else FAIL=1; fi
  if python3 scripts/build-themes.py --check; then ok "themes/ matches themes.json"; else bad "themes out of date (run scripts/build-themes.py)"; fi
  if python3 scripts/build-previews.py --check; then ok "layouts/dx-*.svg previews up to date"; else bad "layout previews out of date (run scripts/build-previews.py)"; fi
  if python3 scripts/build-config.py --check; then ok "dx.example.toml matches keymap.json"; else bad "dx.example.toml out of date (run scripts/build-config.py)"; fi
  if shared/sync.sh --check 2>/dev/null; then ok "shared copies in sync"; else shared/sync.sh >/dev/null && ok "shared copies regenerated"; fi
fi

if part code; then
  echo "code"
  js=$(files | grep -E '\.js$' | grep -v -E '/kit(-[a-z]+)?\.js$')
  err=$(for f in $js; do node --check "$f" 2>&1 | head -5; done)
  if [ -z "$err" ]; then ok "node --check"; else bad "syntax:"; printf '%s\n' "$err" | sed 's/^/        /'; fi
  # Biome 2 (biome.json's schema); CI pins the same version.
  if have biome && biome --version 2>/dev/null | grep -q ' 2\.'; then BIOME=biome
  elif have npx; then BIOME="npx --yes @biomejs/biome@2.6.10"; else BIOME=; fi
  if [ -n "$BIOME" ]; then
    if $BIOME lint --max-diagnostics=50 >/tmp/dx-biome.$$ 2>&1; then ok "biome lint"; else bad "biome lint:"; sed 's/^/        /' /tmp/dx-biome.$$ | head -60; fi
    rm -f /tmp/dx-biome.$$
  else need biome "brew install biome, or npm i -g @biomejs/biome"; fi
  if need shellcheck "brew/apt install shellcheck"; then
    # shellcheck disable=SC2046
    if shellcheck -S warning $(files | grep -E '\.sh$'); then ok "shellcheck"; else bad "shellcheck"; fi
  fi
fi

if part install; then
  echo "install"
  if scripts/test-install.sh; then ok "install / update / uninstall in a temp folder"; else bad "install test"; fi
fi

if part herdr; then
  echo "herdr"
  if [ -n "$CI" ] || ! have herdr-app; then skip "herdr-app check (Herdr not installed here)"
  else
    tmp=$(mktemp -d)
    HERDR_APP_HOME=$tmp ./install.sh >/dev/null 2>&1
    for m in "$tmp"/mods/dx-*; do
      out=$(herdr-app check "$m" 2>&1)
      if printf '%s' "$out" | grep -q '^check passed'; then :; else bad "herdr-app check $(basename "$m")"; printf '%s\n' "$out" | grep -v WARN | head -5 | sed 's/^/        /'; fi
    done
    rm -rf "$tmp"
    [ $FAIL = 0 ] && ok "herdr-app check: every mod"
  fi
fi

exit $FAIL
