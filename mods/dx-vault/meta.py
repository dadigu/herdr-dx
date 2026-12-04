#!/usr/bin/env python3
# Frontmatter + tags of every note in a vault, as JSON lines, for the note
# view's Dataview queries. Usage: meta.py <vault path>
# Output per note: {"rel", "fm": {key: str | [str]}, "tags": [str], "ctime"}.
import json, os, re, sys

root = sys.argv[1]
SKIP = {".obsidian", ".trash", ".git", "node_modules"}
TAG = re.compile(r"(?:^|\s)#([A-Za-z][\w/-]*)")


def parse_fm(text):
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---", 4)
    if end < 0:
        return {}, text
    fm, key = {}, None
    for line in text[4:end].split("\n"):
        m = re.match(r"^([\w-]+):\s*(.*)$", line)
        if m:
            key, val = m.group(1), m.group(2).strip()
            if val.startswith("[") and val.endswith("]"):
                fm[key] = [v.strip().strip("\"'") for v in val[1:-1].split(",") if v.strip()]
            elif val:
                fm[key] = val.strip("\"'")
            else:
                fm[key] = []
        elif key and re.match(r"^\s+-\s+", line):
            item = re.sub(r"^\s+-\s+", "", line).strip().strip("\"'")
            if not isinstance(fm.get(key), list):
                fm[key] = []
            fm[key].append(item)
    return fm, text[end + 4:]


for dirpath, dirs, files in os.walk(root):
    dirs[:] = [d for d in dirs if d not in SKIP]
    for f in files:
        if not f.endswith(".md"):
            continue
        p = os.path.join(dirpath, f)
        try:
            with open(p, encoding="utf-8", errors="replace") as fh:
                text = fh.read(200_000)
            st = os.stat(p)
        except OSError:
            continue
        fm, body = parse_fm(text)
        body = re.sub(r"```.*?```", "", body, flags=re.S)
        tags = fm.get("tags", [])
        tags = [tags] if isinstance(tags, str) else list(tags)
        tags = [t.lstrip("#") for t in tags] + TAG.findall(body)
        ctime = getattr(st, "st_birthtime", st.st_mtime)
        print(json.dumps({"rel": os.path.relpath(p, root), "fm": fm, "tags": sorted(set(tags)), "ctime": int(ctime * 1000)}))
