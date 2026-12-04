#!/bin/sh
# The README screenshots, from a demo Herdr: its own window, home and core,
# made-up repos, and Claude Code agents doing small tasks in them. Your own
# window, core, vaults and GitHub login stay out of it. See docs/screenshots.md.
#
#   scripts/demo/run.sh all     up, stage, shot
#   scripts/demo/run.sh up      world + demo home, then open the demo window
#   scripts/demo/run.sh stage   spaces, agents, a vault note, the Changes panel
#   scripts/demo/run.sh shot    one picture per layout into docs/screenshots/
#   scripts/demo/run.sh down    close the window and core, delete the world
set -eu
REPO=$(cd "$(dirname "$0")/../.." && pwd)
DEMO=${DX_DEMO_DIR:-/tmp/dx-demo}   # demo home, core state, logs (short: socket paths cap at ~100 bytes)
CODE=${DX_DEMO_CODE:-$HOME/code}               # made-up repos (shown as ~/code)
OUT=$REPO/docs/screenshots

export HERDR_APP_HOME="$DEMO/app" HC_SESSION=dxdemo
export XDG_STATE_HOME="$DEMO/state"   # own core, fresh shell history
export GH_CONFIG_DIR="$DEMO/gh"       # gh signed out: no real PRs or orgs

say() { printf '%s\n' "$*"; }
do_() { herdr-app "do" "$@" >/dev/null; }

# A Claude Code agent that can only read and edit inside its repo.
claude_argv() {
  printf '["claude","--permission-mode","acceptEdits","--allowedTools","Read,Edit,Write,Glob,Grep,Task,Agent","--"]'   # -- : the task follows as the prompt
}

up() {
  sh "$REPO/scripts/demo/world.sh" "$CODE"
  mkdir -p "$HERDR_APP_HOME" "$XDG_STATE_HOME" "$GH_CONFIG_DIR"
  "$REPO/install.sh" >/dev/null
  # Look: the suite's theme and options. Fonts come from DX_DEMO_FONT /
  # DX_DEMO_UI_FONT when set, else Herdr's defaults.
  python3 - "$HERDR_APP_HOME/settings.json" <<'PY'
import json, os, sys
s = {"theme": "dx-catppuccin-macchiato", "font_size": 15, "terminal_line_height": 1.2,
     "layouts": {"dx-main": {"sidebar_button": "rail", "pane_gaps": "8", "space_marks": "color",
                             "helpers": "show", "theme": "catppuccin", "variant": "dark"}}}
for env, key in (("DX_DEMO_FONT", "font"), ("DX_DEMO_UI_FONT", "ui_font")):
    if os.environ.get(env): s[key] = os.environ[env]
json.dump(s, open(sys.argv[1], "w"), indent=2)
PY
  # Vaults: only the made-up notes. Your Obsidian vaults are hidden by name.
  hide=$(python3 - <<'PY'
import json, os, pathlib
for p in ("~/Library/Application Support/obsidian/obsidian.json", "~/.config/obsidian/obsidian.json"):
    p = pathlib.Path(os.path.expanduser(p))
    if p.exists():
        names = [pathlib.Path(v["path"]).name for v in json.load(open(p)).get("vaults", {}).values()]
        print(", ".join(json.dumps(n) for n in names)); break
PY
)
  cat > "$HERDR_APP_HOME/dx.toml" <<EOF
[vaults]
paths = ["$CODE/notes"]
hide = [$hide]

[github]
repos_roots = ["$CODE"]
EOF
  : > "$HERDR_APP_HOME/.env"
  # Skip the welcome and the "Updated to" toast.
  echo '{"frame.welcomed":"finished"}' > "$HERDR_APP_HOME/shared.json"
  v=$(herdr-app --version | awk '{print $NF}')
  printf '{"last_run":"%s","presented":["%s"]}\n' "$v" "$v" > "$HERDR_APP_HOME/update-notes.json"
  if [ "$(uname)" = Darwin ]; then app=/Applications/Herdr.app/Contents/MacOS/Herdr; else app=herdr-app; fi
  nohup "$app" >"$DEMO/app.log" 2>&1 </dev/null &
  echo $! > "$DEMO/app.pid"
  i=0; until herdr-app status >/dev/null 2>&1; do i=$((i + 1)); [ $i -gt 30 ] && { say "demo window didn't start; see $DEMO/app.log"; exit 1; }; sleep 1; done
  say "demo window up (home $HERDR_APP_HOME)"
}

# A terminal's address and status, found by its folder: "t4 done".
term() {
  hc ls 2>/dev/null | python3 -c '
import json, sys
for t in json.load(sys.stdin)["terminals"]:
    if t.get("cwd") == sys.argv[1]: print(t["address"], t.get("status") or "-"); break' "$1"
}
# Claude Code asks once whether to trust a new folder: answer yes.
trust() {
  for t in $(hc ls 2>/dev/null | grep -o '"address":"[^"]*"' | cut -d'"' -f4); do
    if hc read "$t" 2>/dev/null | grep -q "trust this folder"; then hc keys "$t" down enter >/dev/null; fi
  done
}
# until_ <seconds> <check...>: wait for a check to pass.
until_() { n=$1; shift; i=0; until "$@"; do i=$((i + 1)); [ "$i" -gt "$n" ] && return 1; sleep 1; done; }
screen_has() { hc read "$(term "$1" | cut -d' ' -f1)" 2>/dev/null | grep -q "$2"; }   # folder, text
status_is() { [ "$(term "$1" | cut -d' ' -f2)" = "$2" ]; }                              # folder, status
helpers_or_done() { screen_has "$1" "agents launched" || status_is "$1" "done"; }
dirty() { [ -n "$(git -C "$1" status --porcelain)" ]; }

stage() {
  # The vault: a note, and its agent answering a question about it.
  do_ layout.switch '{"name":"dx-vault"}'
  do_ "dx-vault.note:notes|Projects/Rate limiting.md"
  until_ 30 screen_has "$CODE/notes" "trust this folder" && trust
  vt=$(term "$CODE/notes" | cut -d" " -f1)
  # hc send holds while a person (here: trust's keys) typed recently; let it wait.
  hc send "$vt" "Read Projects/Rate limiting.md and Meetings/Weekly sync.md. In three short bullets: what's left to do on rate limiting? Don't edit anything." >/dev/null 2>&1 &
  # The code: three repos, two agents. api-server last, so it's the one in view.
  do_ layout.switch '{"name":"dx-main"}'
  do_ space.new --name web-app --folder "$CODE/web-app" --argv "$(claude_argv)" \
    --task "Read src/pages and explain in three short bullets how the checkout redirect works. Don't edit anything." --focus false
  do_ space.new --name infra --folder "$CODE/infra" --focus false
  do_ space.new --name api-server --folder "$CODE/api-server" --argv "$(claude_argv)" \
    --task "Add rate limiting: a token-bucket middleware in src/middleware/rateLimit.js (100 requests a minute per x-api-key header, 429 with Retry-After when empty), wired into src/server/index.js, and a test in test/rateLimit.test.js. Use two subagents in parallel: one writes the middleware, one writes the test. Don't run commands."
  sleep 5; trust
  do_ layout.show '{"id":"panel"}'
  do_ layout.select '{"stack":"panel-body","child":"changes"}'
  say "staged"
}

shot() {
  mkdir -p "$OUT"
  # dx-main while the subagents work and the Changes panel has files.
  until_ 180 helpers_or_done "$CODE/api-server" || say "! no subagents yet; shooting anyway"
  until_ 120 dirty "$CODE/api-server" || true
  sleep 8   # toasts fade
  do_ layout.switch '{"name":"dx-main"}'; sleep 2
  herdr-app shot "$OUT/dx-main.png" >/dev/null && say "$OUT/dx-main.png"
  cp "$OUT/dx-main.png" "$REPO/preview.png"   # herdr.dev's card for the repo
  # dx-vault once its agent answered.
  until_ 120 status_is "$CODE/notes" "done" || say "! vault agent not done; shooting anyway"
  do_ "dx-vault.note:notes|Projects/Rate limiting.md"; sleep 8   # reopens the vault space
  herdr-app shot "$OUT/dx-vault.png" >/dev/null && say "$OUT/dx-vault.png"
  id=$(herdr-app ls | python3 -c 'import json,sys; print(next(s["id"] for s in json.load(sys.stdin)["spaces"] if s["name"] == "api-server"))')
  do_ space.select --id "$id"
  do_ layout.switch '{"name":"dx-zen"}'; sleep 3
  herdr-app shot "$OUT/dx-zen.png" >/dev/null && say "$OUT/dx-zen.png"
  do_ layout.switch '{"name":"dx-main"}'
  say "Look at every picture for anything personal before you keep it."
}

down() {
  [ -f "$DEMO/app.pid" ] && kill "$(cat "$DEMO/app.pid")" 2>/dev/null || true
  hc server stop >/dev/null 2>&1 || true   # HC_SESSION=dxdemo: the demo core only
  # Claude Code's transcripts of the demo agents (~/.claude/projects/<folder with / and . as ->).
  for f in api-server web-app infra notes; do
    rm -rf "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/$(printf '%s' "$CODE/$f" | tr '/.' '--')"
  done
  [ -f "$CODE/.dx-demo" ] && rm -rf "$CODE"
  rm -rf "$DEMO"
  say "demo gone"
}

case "${1:-}" in
  up | stage | shot | down) "$1" ;;
  all) up && stage && shot ;;
  *) say "usage: $0 all|up|stage|shot|down"; exit 2 ;;
esac
