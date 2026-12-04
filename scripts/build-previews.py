#!/usr/bin/env python3
"""Draw the Settings › Look pictures for the dx layouts: layouts/dx-*.svg
(320x200, Catppuccin Macchiato, the suite's default look). Each layout's
"preview" points at its picture.

  scripts/build-previews.py          write layouts/dx-*.svg
  scripts/build-previews.py --check  exit 1 if they are out of date
"""
import os, sys

os.chdir(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
P = {"crust": "#181926", "mantle": "#1e2030", "base": "#24273a", "s0": "#363a4f", "s1": "#494d64", "s2": "#5b6078",
     "o0": "#6e738d", "o1": "#8087a2", "text": "#cad3f5", "sub": "#a5adcb", "mauve": "#c6a0f6", "pink": "#f5bde6",
     "blue": "#8aadf4", "green": "#a6da95", "peach": "#f5a97f", "yellow": "#eed49f", "teal": "#8bd5ca", "red": "#ed8796",
     "lav": "#b7bdf8", "sky": "#91d7e3"}


class Svg:
    def __init__(self):
        self.out = []

    def rect(self, x, y, w, h, fill, r=0, stroke=None, op=None):
        s = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{P.get(fill, fill)}"'
        if stroke:
            s += f' stroke="{P.get(stroke, stroke)}" stroke-width="1"'
        if op is not None:
            s += f' fill-opacity="{op}"'
        self.out.append(s + "/>")

    def bar(self, x, y, w, color="o0", h=3.5):  # a line of text
        self.rect(x, y, w, h, color, r=h / 2)

    def dot(self, x, y, r, color):
        self.out.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{P.get(color, color)}"/>')

    def pulse(self, x, y):  # the three working bars
        for i, (c, hh) in enumerate((("mauve", 6), ("pink", 9), ("blue", 5))):
            self.rect(x + i * 3, y + (9 - hh) / 2, 2, hh, c, r=1)

    def critter(self, x, y, color="peach"):  # a tiny agent critter
        self.rect(x, y, 10, 8, color, r=1.8)
        self.rect(x + 2.2, y + 2.4, 2, 2, "crust")
        self.rect(x + 5.8, y + 2.4, 2, 2, "crust")
        for i in range(3):
            self.rect(x + 1.2 + i * 3.3, y + 8, 1.6, 2.4, color)

    def svg(self):
        return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">\n'
                + "\n".join(self.out) + "\n</svg>\n")


def sidebar(s, active_vault=False):
    s.rect(7, 8, 10, 10, "mauve", r=2.5)
    s.bar(22, 11, 26, "text")
    rows = [("blue", 30), ("green", 36), ("peach", 26)]
    for i, (c, w) in enumerate(rows):
        y = 30 + i * 14
        if i == 1 and not active_vault:
            s.rect(4, y - 4, 64, 13, "s0", r=3.5)
        s.rect(9, y - 1, 7, 7, c, r=1.5)
        s.bar(20, y + 0.8, w, "text" if i == 1 else "sub")
    # agents: one working (critter + pulse), two idle
    s.rect(4, 80, 64, 22, "s0", r=3.5)
    s.critter(9, 86)
    s.bar(22, 86, 24, "text")
    s.bar(22, 93, 30, "o0", 3)
    s.pulse(57, 87)
    for i, c in enumerate(("peach", "blue")):
        y = 110 + i * 17
        s.critter(9, y, c)
        s.bar(22, y + 1, 26 - i * 6, "sub")
        s.out.append(f'<circle cx="61" cy="{y + 4}" r="2.6" fill="none" stroke="{P["o0"]}" stroke-width="1.3"/>')
    # vaults
    for i, c in enumerate(("blue", "green", "peach")):
        y = 150 + i * 12
        if active_vault and i == 0:
            s.rect(4, y - 3.5, 64, 12, "s0", r=3.5)
        s.rect(9, y - 0.5, 7, 6, c, r=1.3)
        s.bar(20, y + 0.8, 30 - i * 4, "text" if active_vault and i == 0 else "sub")


def status(s, x0=4, x1=316):
    y = 188
    s.rect(x0, y, 34, 9, "s0", r=2.5)
    s.bar(x0 + 5, y + 2.8, 24, "sub")
    s.rect(x0 + 38, y, 34, 9, "s0", r=2.5)
    s.bar(x0 + 43, y + 2.8, 10, "green")
    s.bar(x0 + 56, y + 2.8, 11, "o1")
    s.rect(x0 + 76, y, 46, 9, "s0", r=2.5)
    s.bar(x0 + 81, y + 2.8, 14, "text")
    s.rect(x0 + 99, y + 2.8, 18, 3.5, "s1", r=1.7)
    s.rect(x0 + 99, y + 2.8, 7, 3.5, "green", r=1.7)
    for i in range(2):
        s.bar(x1 - 40 + i * 20, y + 2.8, 16, "o0")


STEP = 9  # line pitch: reads at tile size (~90px wide)


def terminal(s, x, y, w, lines, prompt_at=None, bottom=999):
    for i, (c, frac) in enumerate(lines):
        if c == "-" or y + i * STEP > bottom:
            continue
        s.bar(x, y + i * STEP, w * frac, c)
    if prompt_at is not None and y + prompt_at * STEP <= bottom + STEP:
        py = min(y + prompt_at * STEP, bottom)
        s.bar(x, py, 6, "green")
        s.rect(x + 9, py - 1.5, 4, 6.5, "text", r=0.5)


def main_layout():
    s = Svg()
    s.rect(0, 0, 320, 200, "crust")
    sidebar(s)
    # tabs
    s.rect(76, 4, 60, 13, "s0", r=3.5)
    s.rect(81, 8, 5, 5, "peach", r=1.2)
    s.bar(90, 8.8, 38, "text")
    s.rect(140, 5.5, 40, 10, "mantle", r=3)
    s.bar(146, 8.8, 26, "o1")
    # panes: the focused agent pane, two more beside it
    s.rect(76, 21, 112, 163, "base", r=5, stroke="mauve")
    s.rect(82, 27, 6, 6, "peach", r=1.3)
    s.bar(92, 28.2, 36, "sub")
    s.pulse(174, 26.5)
    terminal(s, 83, 43, 98, [("text", .85), ("o1", .55), ("-", 0), ("mauve", .3), ("sub", .9), ("sub", .7), ("-", 0),
                             ("green", .25), ("sub", .8), ("sub", .55), ("-", 0), ("peach", .35), ("sub", .75)], prompt_at=15, bottom=176)
    s.rect(192, 21, 54, 80, "base", r=5)
    terminal(s, 198, 29, 42, [("o1", .7), ("sub", .9), ("sub", .5), ("-", 0), ("green", .5), ("sub", .8)], prompt_at=7, bottom=93)
    s.rect(192, 105, 54, 79, "base", r=5)
    terminal(s, 198, 113, 42, [("blue", .55), ("sub", .85), ("sub", .6), ("-", 0), ("yellow", .4), ("sub", .7)], prompt_at=7, bottom=176)
    # right panel: Pull requests
    s.rect(250, 4, 66, 180, "mantle", r=5)
    for i in range(5):
        s.rect(256 + i * 11, 10, 7, 7, "mauve" if i == 2 else "s1", r=1.8)
    s.bar(256, 25, 36, "text")
    for i, (c, w) in enumerate((("green", 40), ("mauve", 32), ("green", 44), ("o1", 28), ("yellow", 36))):
        y = 38 + i * 28
        if i == 0:
            s.rect(253, y - 5, 60, 25, "s0", r=3.5)
        s.dot(260, y + 2, 3, c)
        s.bar(267, y + 0.3, w, "text" if i == 0 else "sub")
        s.bar(267, y + 7, w * 0.6, "o0", 3)
        s.rect(267, y + 13, 14, 4.5, c, r=2.2, op=0.4)
    status(s)
    return s.svg()


def vault_layout():
    s = Svg()
    s.rect(0, 0, 320, 200, "crust")
    sidebar(s, active_vault=True)
    # vault tabs
    x = 76
    for c, w, on in (("blue", 58, True), ("green", 46, False), ("peach", 40, False)):
        s.rect(x, 4, w, 13, "base" if on else "mantle", r=3.5)
        s.rect(x + 5, 8, 5, 5, c, r=1.2)
        s.bar(x + 14, 8.8, w - 21, "text" if on else "o1")
        x += w + 4
    # note browser
    s.rect(76, 21, 58, 163, "mantle", r=5)
    rows = [(0, "sub", 34, True), (1, "text", 30, False), (1, "mauve", 34, False), (1, "text", 26, False), (0, "sub", 30, True),
            (1, "text", 32, False), (1, "text", 24, False), (0, "sub", 36, True), (1, "text", 28, False), (1, "text", 30, False)]
    for i, (lvl, c, w, folder) in enumerate(rows):
        y = 30 + i * 15
        if c == "mauve":
            s.rect(78, y - 4.5, 54, 13, "s0", r=3)
        xx = 82 + lvl * 7
        s.rect(xx, y - 0.5, 5, 4.5, "yellow" if folder else "o0", r=1)
        s.bar(xx + 8, y, w - lvl * 6, "text" if c == "mauve" else c)
    # the note
    s.rect(138, 21, 108, 163, "base", r=5, stroke="mauve")
    s.bar(146, 31, 66, "text", 6)
    for i, f in enumerate((.95, .88, .62)):
        s.bar(146, 46 + i * 8, 92 * f, "sub")
    s.bar(146, 74, 44, "mauve", 4.5)
    s.rect(146, 85, 92, 36, "mantle", r=3.5)
    for i, (c, f) in enumerate((("blue", .45), ("text", .72), ("green", .58))):
        s.bar(152, 92 + i * 9, 80 * f, c)
    for i, done in enumerate((True, True, False)):
        y = 131 + i * 11
        s.rect(146, y - 1.5, 6, 6, "green" if done else "base", r=1.5, stroke=None if done else "o0")
        s.bar(157, y, 52 + (i % 2) * 20, "o1" if done else "sub")
    for i, f in enumerate((.9, .55)):
        s.bar(146, 166 + i * 8, 92 * f, "sub")
    # agent column: sessions + Claude
    s.rect(250, 21, 66, 58, "mantle", r=5)
    for i in range(3):
        y = 31 + i * 15
        if i == 0:
            s.rect(253, y - 4.5, 60, 13, "s0", r=3)
        s.bar(257, y, 34 - i * 4, "text" if i == 0 else "sub")
        s.bar(297, y, 11, "o0")
    s.rect(250, 83, 66, 101, "base", r=5)
    s.critter(256, 89)
    s.bar(269, 90, 28, "sub")
    terminal(s, 256, 106, 54, [("text", .85), ("sub", .7), ("sub", .9), ("-", 0), ("peach", .35), ("sub", .8), ("sub", .6)], prompt_at=8, bottom=176)
    status(s)
    return s.svg()


def zen_layout():
    s = Svg()
    s.rect(0, 0, 320, 200, "crust")
    s.rect(66, 14, 188, 162, "base", r=8, stroke="s0")
    s.rect(76, 24, 7, 7, "peach", r=1.5)
    s.bar(88, 25.8, 46, "sub")
    terminal(s, 78, 42, 164, [("text", .7), ("o1", .45), ("-", 0), ("mauve", .22), ("sub", .85), ("sub", .7), ("sub", .9),
                              ("-", 0), ("green", .18), ("o1", .5), ("o1", .4), ("-", 0), ("peach", .25), ("sub", .7)], prompt_at=15, bottom=172)
    # the floating pill
    s.rect(116, 182, 88, 13, "s0", r=6.5)
    s.dot(126, 188.5, 2.8, "mauve")
    s.bar(133, 186.8, 22, "sub")
    s.bar(160, 186.8, 14, "green")
    s.bar(179, 186.8, 18, "o1")
    return s.svg()


FILES = {"layouts/dx-main.svg": main_layout(), "layouts/dx-vault.svg": vault_layout(), "layouts/dx-zen.svg": zen_layout()}
if "--check" in sys.argv:
    sys.exit(0 if all(os.path.exists(f) and open(f).read() == t for f, t in FILES.items()) else 1)
for f, t in FILES.items():
    open(f, "w").write(t)
    print(f"wrote {f}")
