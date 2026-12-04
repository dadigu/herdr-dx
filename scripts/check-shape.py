#!/usr/bin/env python3
"""Structural checks for scripts/check.sh: JSON parses, layouts follow Herdr's
option rules and use theme colour names, mods are dx-* with a mod.json, the
manifest names real mods, and every mod importing shared code is listed."""
import glob, json, os, re, sys

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
errors = []
err = errors.append

for f in glob.glob("**/*.json", recursive=True) + glob.glob(".*.json"):
    if "/node_modules/" in f:
        continue
    try:
        json.load(open(f))
    except Exception as e:
        err(f"{f}: invalid JSON ({e})")

KEY = re.compile(r"^[a-z_][a-z0-9_]*$")
for f in glob.glob("layouts/*.json"):
    name = os.path.basename(f)[:-5]
    if not name.startswith("dx-"):
        err(f"{f}: layouts must be named dx-*")
    try:
        doc = json.load(open(f))
    except Exception:
        continue
    if doc.get("preview") != f"layouts/{name}.svg" or not os.path.isfile(f"layouts/{name}.svg"):
        err(f"{f}: needs \"preview\": \"layouts/{name}.svg\" (scripts/build-previews.py draws it)")
    if "theme" in doc:
        err(f"{f}: no root 'theme' (layouts follow the app theme)")
    if re.search(r'"#[0-9a-fA-F]{6}(?!00")[0-9a-fA-F]{0,2}"', open(f).read()):
        err(f"{f}: hex colour; use a theme colour name (chrome, accent, border, …)")
    for key, o in (doc.get("options") or {}).items():
        if not KEY.match(key):
            err(f"{f}: option key {key!r}")
        if not o.get("label"):
            err(f"{f}: option {key} has no label")
        if o.get("kind") == "choice":
            vals = [c.get("value") for c in o.get("choices", [])]
            if not 2 <= len(vals) <= 6 or len(set(vals)) != len(vals):
                err(f"{f}: option {key} needs 2-6 distinct choices (has {len(vals)})")
            if o.get("default") not in vals:
                err(f"{f}: option {key} default {o.get('default')!r} is not a choice")
            if any(not c.get("label") for c in o.get("choices", [])):
                err(f"{f}: option {key} has a choice without a label")
    for m in re.findall(r'"mod":\s*"([^"]+)"', open(f).read()):
        if m.startswith("dx-") and not os.path.isdir(f"mods/{m}"):
            err(f"{f}: uses missing mod {m}")

mods = sorted(os.path.basename(d) for d in glob.glob("mods/*") if os.path.isdir(d))
for m in mods:
    if not m.startswith("dx-"):
        err(f"mods/{m}: mods must be named dx-*")
    if not os.path.isfile(f"mods/{m}/mod.json"):
        err(f"mods/{m}: no mod.json")

listed = {}
for line in open("shared/manifest"):
    if line.strip() and not line.startswith("#"):
        m, *parts = line.split()
        listed[m] = parts
        if m not in mods:
            err(f"shared/manifest: {m} is not a mod")
        for p in parts:
            if not os.path.isfile(f"shared/{p}.js"):
                err(f"shared/manifest: {m} lists missing shared/{p}.js")
for m in mods:
    src = " ".join(open(f).read() for f in glob.glob(f"mods/{m}/*.js") if not re.search(r"/kit(-\w+)?\.js$", f))
    for imp in set(re.findall(r'from "\./kit(?:-(\w+))?\.js"', src)):
        part = imp or "core"
        if part not in listed.get(m, []):
            err(f"mods/{m}: imports ./kit{'-' + imp if imp else ''}.js but shared/manifest doesn't list '{part}'")

# config.js imports the parser: a mod listing config must also list toml.
for m, parts in listed.items():
    if "config" in parts and "toml" not in parts:
        err(f"shared/manifest: {m} lists 'config' but not 'toml'")

# The key map: no key bound twice in one place for the same mode.
def clashes(entries, where):
    seen = {}
    for e in entries:
        modes = [e["in"]] if e.get("in") else ["code", "vault"]
        for mode in modes:
            k = (e["key"], mode)
            if k in seen:
                err(f"keymap.json: {where}{e['key']} bound twice for {mode}")
            seen[k] = True
        if "keys" in e:
            clashes(e["keys"], f"{where}{e['key']} ")
try:
    km = json.load(open("mods/dx-statusline/keymap.json"))
    clashes([e for g in km["groups"] for e in g["keys"]], "")
    for a in km["resize"].values():
        if not re.fullmatch(r"border:(left|down|up|right)(:big)?|(sidebar|panel):(grow|shrink)|reset|exit", a):
            err(f"keymap.json: resize action {a!r}")
except (OSError, KeyError, ValueError) as e:
    err(f"keymap.json: {e}")

# dx.example.toml parses, uncommented or not (node + the vendored parser).
import shutil, subprocess
if shutil.which("node"):
    js = 'import("./shared/toml.js").then(({parse}) => { const fs = require("fs"); const t = fs.readFileSync("dx.example.toml", "utf8"); parse(t); parse(t.replace(/^# ((?:"[^"]*"|[\\w.-]+) = [^#]*?)\\s*(#.*)?$/gm, "$1")); }).catch((e) => { console.error("ERR " + e.message.split("\\n")[0]); process.exit(1); })'
    r = subprocess.run(["node", "-e", js], capture_output=True, text=True)
    if r.returncode:
        why = next((l[4:] for l in r.stderr.splitlines() if l.startswith("ERR ")), "?")
        err(f"dx.example.toml: does not parse: {why}")

# Platform: mods run on macOS and Linux. These go through shared/core.js
# helpers (openPath/openUrl, copyText, loginArgv/shellArgv, STAT_SH, obsidianConfig).
PLATFORM = [
    (r'exec\("open"', "openPath/openUrl"), (r"\bpbcopy\b", "copyText"), (r'"zsh"', "loginArgv/shellArgv"),
    (r"stat -f", "STAT_SH"), (r"Library/Application Support/obsidian", "obsidianConfig"), (r'exec\("hc"', "hc() from herdr"),
]
for f in glob.glob("mods/*/*.js") + glob.glob("mods/*/*.sh") + glob.glob("shared/*.js"):
    if re.search(r"/kit(-\w+)?\.js$", f) or f in ("shared/core.js", "shared/toml.js"):
        continue
    src = open(f).read()
    for pat, use in PLATFORM:
        for m in re.finditer(pat, src):
            line = src.count("\n", 0, m.start()) + 1
            if "stat -c" in src.splitlines()[line - 1]:
                continue  # a GNU-first fallback on the same line
            err(f"{f}:{line}: macOS-only {m.group(0)!r}; use {use}")

for e in errors:
    print(f"  FAIL  {e}")
sys.exit(1 if errors else 0)
