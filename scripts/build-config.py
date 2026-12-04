#!/usr/bin/env python3
"""Build dx.example.toml: the settings template, every setting commented out at
its default. Keys come from mods/dx-statusline/keymap.json, so the template
always matches what ships.

  scripts/build-config.py          write dx.example.toml
  scripts/build-config.py --check  exit 1 if it is out of date
"""
import json, os, re, sys

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
KEYMAP = json.load(open("mods/dx-statusline/keymap.json"))
OUT = "dx.example.toml"

HEADER = """\
# dx suite settings. Lives in Herdr's folder: ~/.config/herdr-app/dx.toml
#
# Every setting below is commented out at its default. Uncomment a line to
# change it; saving applies it. ⌃␣ ? lists every key. Secrets (API keys) go in
# .env, not here. Details: docs/config.md in the herdr-dx repo.

[github]
# Orgs whose open PRs also show under Pull requests › All.
# orgs = ["my-company"]

# Where "review" (↵ in Pull requests) looks for a local checkout: <root>/<repo>.
# repos_roots = ["~/Development", "~/code", "~/src", "~/projects", "~"]

[linear]
# Workspace URL slug (linear.app/<slug>) for ticket links in PR previews.
# Learned from the API when LINEAR_API_KEY is set in .env.
# workspace = "my-company"

[vaults]
# Obsidian vaults come from Obsidian itself. List some first (the rest A–Z), or hide some.
# order = ["Work", "Personal"]
# hide = ["Archive"]

# Folders of markdown notes to use as vaults too, Obsidian or not.
# paths = ["~/notes"]

# ── Keys ─────────────────────────────────────────────────────────────────────
# A key is "a", "shift-a", "ctrl-a", "space", "enter", "escape", or a symbol.
# A value is an action, { do = "<action>", label = "<shown in the hints>" },
# or "" to unbind. A string keeps the default label. Actions: herdr-app
# commands, and the dx ones in docs/keys.md.
"""

BARE = re.compile(r"^[A-Za-z0-9_-]+$")
key = lambda k: k if BARE.match(k) else json.dumps(k, ensure_ascii=False)


def value(v):
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, list):
        return "[" + ", ".join(value(x) for x in v) + "]"
    return "{ " + ", ".join(f"{key(k)} = {value(x)}" for k, x in v.items()) + " }"


def note(e):
    if e.get("vault"):
        return f"vault {e['vault']} (see [vaults] order)"
    return e.get("label", "")


def lines(entries, prefix=""):
    """Commented binding lines; runs of digit keys 1..9 with one pattern fold into one."""
    out, i = [], 0
    while i < len(entries):
        e = entries[i]
        run = [e]
        if e["key"].isdigit() or re.fullmatch(r"shift-\d", e["key"]):
            pre = e["key"][:-1]
            while i + len(run) < len(entries):
                n = entries[i + len(run)]
                if n["key"][:-1] == pre and n["key"][-1:].isdigit() and isinstance(n.get("do"), str) and isinstance(e.get("do"), str) \
                        and n["do"].replace(n["key"][-1], "N") == e["do"].replace(e["key"][-1], "N"):
                    run.append(n)
                else:
                    break
        text = f"# {prefix}{key(e['key'])} = {value(e['do'])}"
        out.append(f"{text:<46}# {note(e)}" if note(e) else text)
        if len(run) > 2:
            first, last = run[0]["key"], run[-1]["key"]
            out[-1] += f"; {first[-1]}–{last[-1]} the same"
        i += len(run) if len(run) > 2 else 1
    return out


def section(where):
    """[keys.prefix] (code + both) or [keys.vault] (vault-only) for every group."""
    want = (lambda e: e.get("in") == "vault") if where == "vault" else (lambda e: e.get("in") != "vault")
    flat, subs = [], []
    for g in KEYMAP["groups"]:
        plain = [e for e in g["keys"] if "keys" not in e and want(e)]
        if plain:
            flat += ["", f"# {g['name']}"] + lines(plain)
        for e in g["keys"]:
            if "keys" in e:
                inner = [x for x in e["keys"] if want(x) and (where == "vault" or want(e))]
                if inner:
                    subs.append((e, inner))
    out = flat
    for e, inner in subs:
        out += ["", f"# ⌃␣ {e['key']} …: {e['label'].lstrip('+')}"] + lines(inner, key(e["key"]) + ".")
        if e["key"] == "w" and where == "prefix":
            out.append('# w.l = { do = "dx-vault.open:Work", label = "Work" }  # or open one by name')
    return out


RESIZE_NOTES = {
    "border": "move the focused pane's border (:big = bigger steps)",
    "sidebar": "left sidebar", "panel": "right panel", "reset": "both side columns back to default", "exit": "leave resize mode",
}

body = [HEADER.rstrip("\n"), "",
        "# ⌃␣ then a key. o.p is ⌃␣ o p. A new key joins the App group; a new",
        "# group can name itself: g._label = \"+git\".",
        "[keys.prefix]"] + section("prefix")
body += ["", "# The same keys while a vault (dx-vault) shows. Keys from [keys.prefix] work",
         "# here too; set one here to change or unbind it for vaults only.",
         "[keys.vault]"] + section("vault")
body += ["", "# Resize mode (⌃␣ r). Actions: border:<left|down|up|right>[:big],",
         "# sidebar:<grow|shrink>, panel:<grow|shrink>, reset, exit.", "[keys.resize]"]
seen = set()
for k, a in KEYMAP["resize"].items():
    kind = a.split(":")[0]
    text = f"# {key(k)} = {value(a)}"
    body.append(f"{text:<46}# {RESIZE_NOTES[kind]}" if kind not in seen else text)
    seen.add(kind)
body += ["", "# Copy mode (⌃␣ space) uses fixed vim keys: h j k l move, w b e words,",
         "# 0 $ line, g G top/end, v V select, y copy, / search, q leave.", ""]
text = "\n".join(body)

if "--check" in sys.argv:
    sys.exit(0 if os.path.exists(OUT) and open(OUT).read() == text else 1)
open(OUT, "w").write(text)
print(f"wrote {OUT}")
