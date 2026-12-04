#!/bin/sh
# Claudian's per-conversation metadata in a vault, one line each:
# file <TAB> {"title","isArchived","isPinned","sessionId","lastActivityAt"}
# One jq for all files; if one is broken, fall back to one jq per file.
set -- "$1"/.claudian/sessions/devices/*/*.meta.json
[ -f "$1" ] || exit 0
F='{title, isArchived, isPinned, sessionId, lastActivityAt}'
jq -r "\"\(input_filename)\t\($F | tojson)\"" "$@" 2>/dev/null && exit 0
for f; do
  printf '%s\t' "$f"
  jq -c "$F" "$f" 2>/dev/null || echo '{}'
done
