#!/bin/sh
# Claude Code status line hand-off for the dx status bar.
#
# Inside a Herdr pane, Claude Code's status data (model, effort, context use,
# rate limits) is handed to dx-statusline, which shows it in Herdr's own bar.
# Outside Herdr this prints a plain line.
#
# Use it as your status line (~/.claude/settings.json):
#   "statusLine": { "type": "command", "command": "sh /path/to/herdr-dx/extras/claude-statusline.sh" }
# If you already have a status line script, paste the block below at its top.
input=$(cat)

if [ -n "$HC_TERMINAL_ID" ] && [ -z "$HERDR_CLAUDE_STATUSLINE" ]; then
  dir="${XDG_CACHE_HOME:-$HOME/.cache}/herdr-claude"
  mkdir -p "$dir"
  tmp="$dir/.$HC_TERMINAL_ID.$$"
  printf '%s' "$input" > "$tmp" && mv -f "$tmp" "$dir/$HC_TERMINAL_ID.json"
  exit 0
fi

printf '%s' "$input" | jq -r '"\(.model.display_name // "Claude") · \(.workspace.current_dir // "")"' 2>/dev/null
