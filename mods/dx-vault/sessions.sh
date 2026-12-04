#!/bin/sh
# One line per Claude Code session in a project dir:
# id <TAB> mtime <TAB> title (custom over AI) <TAB> user turns <TAB> first prompt
# usage: sessions.sh <dir> [file.jsonl ...]  (no files: the 60 newest, newest first)
cd "$1" 2>/dev/null || exit 0
shift
list() { if [ $# -gt 0 ]; then printf '%s\n' "$@"; else ls -t ./*.jsonl 2>/dev/null | head -60; fi; }
list "$@" | while IFS= read -r f; do
  [ -f "$f" ] || continue
  id=$(basename "$f" .jsonl)
  m=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")
  t=$(grep -o '"customTitle":"[^"]*"' "$f" | tail -1 | sed 's/^"customTitle":"//; s/"$//')
  [ -z "$t" ] && t=$(grep -o '"aiTitle":"[^"]*"' "$f" | tail -1 | sed 's/^"aiTitle":"//; s/"$//')
  n=$(grep -c '"type":"user","message":{"role":"user","content":"' "$f")
  p=$(grep -m1 -o '"type":"user","message":{"role":"user","content":"[^"]\{1,120\}' "$f" | sed 's/.*"content":"//')
  printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$m" "$t" "$n" "$p"
done
