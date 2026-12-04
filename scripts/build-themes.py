#!/usr/bin/env python3
"""Generate themes/dx-*.json (Herdr app themes) from mods/dx-statusline/themes.json.

themes.json is the single source: theme -> variants (darkest/dark/dim/light) ->
{id, label, palette}. Every palette fills the same Catppuccin-named slots, which
is what the mods draw with (shared/core.js `C`). Run after editing a palette:

    scripts/build-themes.py          write themes/
    scripts/build-themes.py --check  exit 1 if themes/ is out of date
"""
import json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REG = os.path.join(ROOT, "mods", "dx-statusline", "themes.json")
OUT = os.path.join(ROOT, "themes")
SLOTS = ("rosewater flamingo pink mauve red maroon peach yellow green teal sky sapphire blue lavender "
         "text subtext1 subtext0 overlay2 overlay1 overlay0 surface2 surface1 surface0 base mantle crust").split()


def rgb(h):
    return [int(h[i:i + 2], 16) for i in (1, 3, 5)]


def mix(a, b, t):
    return "#" + "".join(f"{round(x * t + y * (1 - t)):02x}" for x, y in zip(rgb(a), rgb(b)))


def light(p):
    r, g, b = rgb(p["base"])
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 128


def theme(p):
    a = [p["surface1"], p["red"], p["green"], p["yellow"], p["blue"], p["pink"], p["teal"], p["subtext1"],
         p["surface2"], p["red"], p["green"], p["yellow"], p["blue"], p["pink"], p["teal"], p["subtext0"]]
    on_accent = p["base"] if light(p) else p["crust"]
    return {
        "background": p["base"], "foreground": p["text"], "selection": mix(p["mauve"], p["base"], 0.3),
        "cursor": p["rosewater"], "ansi": a,
        "colors": {
            "accent": p["mauve"], "accent_foreground": on_accent, "canvas": p["mantle"], "chrome": p["mantle"],
            "surface": p["base"], "popover": p["mantle"], "raised": p["surface0"], "hover": p["surface0"],
            "selected": p["surface1"], "border": p["surface0"], "input": p["surface2"], "foreground": p["text"],
            "muted": p["subtext0"], "dim": p["overlay0"], "solid": p["mauve"], "solid_foreground": on_accent,
            "working": p["blue"], "blocked": p["red"], "done": p["green"], "idle": p["overlay0"], "unknown": p["overlay1"],
        },
    }


def main():
    check = "--check" in sys.argv
    reg = json.load(open(REG))
    want = {}
    for fam, t in reg.items():
        for tier, v in t["variants"].items():
            missing = [s for s in SLOTS if s not in v["palette"]]
            if missing:
                sys.exit(f"{fam}/{tier}: palette misses {', '.join(missing)}")
            want[v["id"] + ".json"] = json.dumps(theme(v["palette"]), indent=2) + "\n"
    have = {f for f in os.listdir(OUT) if f.startswith("dx-")} if os.path.isdir(OUT) else set()
    stale = [f for f, s in want.items() if not os.path.exists(os.path.join(OUT, f)) or open(os.path.join(OUT, f)).read() != s]
    extra = sorted(have - set(want))
    if check:
        for f in stale + extra:
            print(f"themes out of date: {f}", file=sys.stderr)
        sys.exit(1 if stale or extra else 0)
    os.makedirs(OUT, exist_ok=True)
    for f in stale:
        open(os.path.join(OUT, f), "w").write(want[f])
        print(f"wrote themes/{f}")
    for f in extra:
        os.remove(os.path.join(OUT, f))
        print(f"removed themes/{f}")


main()
