#!/bin/sh
# Update one field in a Claudian meta file, keeping the rest (compact JSON like Claudian writes).
# usage: claudian-set.sh <file> title <text> | claudian-set.sh <file> isArchived true|false
f=$1; k=$2; v=$3
tmp="$f.herdr.$$"
if [ "$k" = title ]; then jq -c --arg v "$v" '.title = $v' "$f" > "$tmp"; else jq -c --argjson v "$v" ".$k = \$v" "$f" > "$tmp"; fi && mv -f "$tmp" "$f" || { rm -f "$tmp"; exit 1; }
