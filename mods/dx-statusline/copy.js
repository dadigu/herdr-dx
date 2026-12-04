// Copy mode (⌃␣ space), tmux/vi style, for the focused terminal (a pane, or a
// vault swap block). The statusline bar holds the keyboard while it's on and
// feeds keys here; the bar shows shared "dx-statusline.copy".
//
// Herdr gives mods a selection API (terminal.select / adjust_selection, live
// `selection` in terminals()) but no terminal text. The cursor is drawn as a
// one-cell selection; in visual mode the anchor stays and the moving end is
// walked to the cursor with adjust_selection (which also scrolls the view).
// Word motions and $ read the visible screen with `hc read` (mods can't read
// the scrollback); / hands over to Herdr's own search, which covers it all.
//
// Keys: h j k l · w b e · 0 $ · g G · ctrl-u ctrl-d · v V · y · / (Herdr's search, whole history) · esc q
import { run, focused, terminals, panes, hc, notify, setShared } from "herdr";

const cls = (ch) => (ch == null ? -1 : /\s/.test(ch) ? 0 : /\w/.test(ch) ? 1 : 2);

export class CopyMode {
  constructor() { this.on = false; }

  // ---- lifecycle ----
  // sleep(ms): a wait from the caller (mods have no setTimeout; kit sleep(cx, ms)).
  async enter(sleep) {
    const f = focused();
    if (!f?.terminal) { notify({ title: "Copy mode", body: "Focus a terminal first.", level: "warning", timeout: 3000 }); return false; }
    this.term = f.terminal;
    this.pane = f.pane;
    this.visual = null; // null | "cell" | "line"
    this.msg = null;
    this.lines = null;
    this.since = Date.now();
    run("terminal.select", { terminal: this.term, at: "cursor" });
    await sleep(30);
    // The selection shows up in terminals()/focused() a moment later.
    let s = this.sel();
    for (let i = 0; !s && i < 15; i++) { await sleep(30); s = this.sel(); }
    if (!s) { notify({ title: "Copy mode", body: "This terminal has no view to select in.", level: "warning", timeout: 3000 }); return false; }
    this.cur = { row: s.end.row, col: s.end.col };
    this.want = this.cur.col;
    this.on = true;
    this.publish();
    this.load();
    return true;
  }

  exit() {
    if (!this.on) return;
    this.on = false;
    run("terminal.clear_selection", { terminal: this.term });
    run("terminal.scroll", { terminal: this.term, to: "bottom" });
    if (this.pane) run("pane.focus", { pane: this.pane }); else run("pane.focus", { terminal: this.term });
    setShared("dx-statusline.copy", null);
  }

  publish() {
    setShared("dx-statusline.copy", this.on ? { visual: this.visual, msg: this.msg } : null);
  }

  // ---- terminal state ----
  sel() {
    const same = (a) => a && (a === this.term || a.endsWith(`/${this.term}`) || this.term.endsWith(`/${a}`));
    const t = terminals().find((x) => same(x.address) || same(x.id));
    if (t?.selection) return t.selection;
    const f = focused();
    return f && same(f.terminal) ? f.selection ?? null : null;
  }
  scrollInfo() { return panes().find((p) => p.terminal === this.term)?.scroll ?? null; }

  // Only the screen: `hc read`'s "history" isn't the scrollback (often a few
  // stitched lines), so rows beyond the screen have no text. Trailing blank
  // lines are trimmed, so line i is screen row i counted from the top.
  async load() {
    try {
      const [r, g] = await Promise.all([hc(["read", this.term, "--json"]), hc(["get", this.term, "--json"])]);
      const lines = String(JSON.parse(r.stdout).text ?? "").replace(/\n$/, "").split("\n");
      const rows = JSON.parse(g.stdout).rows ?? lines.length;
      const last = this.scrollInfo()?.total - 1;
      if (!(last >= 0)) throw new Error("no rows");
      this.base = Math.max(0, last - rows + 1);
      this.lines = lines;
    } catch (e) { this.lines = null; }
    this.publish();
  }

  line(row) { return this.lines ? this.lines[row - this.base] ?? null : null; }
  len(row) { const l = this.line(row); return l == null ? null : l.replace(/\s+$/, "").length; }
  maxRow() {
    const sc = this.scrollInfo();
    return sc ? sc.total - 1 : this.cur.row;
  }
  clampCol(row, col) { const n = this.len(row); return n == null ? Math.max(0, col) : Math.max(0, Math.min(col, Math.max(0, n - 1))); }

  // ---- moving ----
  adjust(direction) { run("terminal.adjust_selection", { terminal: this.term, direction }); }

  async go(row, col, keepWant = false) {
    row = Math.max(0, Math.min(row, this.maxRow()));
    col = this.clampCol(row, col);
    if (!keepWant) this.want = col;
    const to = { row, col };
    if (!this.visual) {
      run("terminal.select", { terminal: this.term, at: to, mode: "cell" });
      // A no-op wiggle of the moving end makes the view follow the cursor.
      if (col > 0) { this.adjust("left"); this.adjust("right"); } else { this.adjust("right"); this.adjust("left"); }
    } else this.moveEnd(to);
    this.cur = to;
  }

  // Walks the selection's moving end to `to`: pages for long jumps, then rows, then columns.
  moveEnd(to) {
    let prev = null;
    for (let i = 0; i < 500; i++) {
      const e = this.sel()?.end;
      if (!e) return;
      const dr = to.row - e.row;
      if (dr === 0 || (prev && prev.row === e.row && prev.col === e.col)) break;
      prev = e;
      const page = Math.max(1, (this.scrollInfo()?.len ?? 40) - 1);
      if (Math.abs(dr) > page) this.adjust(dr < 0 ? "page_up" : "page_down");
      else { for (let k = 0; k < Math.abs(dr); k++) this.adjust(dr < 0 ? "up" : "down"); }
    }
    if (this.visual === "cell") {
      const e = this.sel()?.end;
      if (!e) return;
      const dc = to.col - e.col;
      for (let k = 0; k < Math.abs(dc); k++) this.adjust(dc < 0 ? "left" : "right");
    }
  }

  // ---- text positions (for w/b/e) ----
  ch(p) { const l = this.line(p.row); if (l == null) return null; return p.col < this.len(p.row) ? l[p.col] : " "; }
  step(p, dir) {
    if (dir > 0) {
      if (p.col < (this.len(p.row) ?? 0)) return { row: p.row, col: p.col + 1 };
      return this.line(p.row + 1) == null ? null : { row: p.row + 1, col: 0 };
    }
    if (p.col > 0) return { row: p.row, col: Math.min(p.col - 1, this.len(p.row) ?? 0) };
    return this.line(p.row - 1) == null ? null : { row: p.row - 1, col: this.len(p.row - 1) ?? 0 };
  }
  wordFwd() {
    let p = { ...this.cur };
    const k = cls(this.ch(p));
    if (k < 0) return null;
    if (k > 0) while (p && cls(this.ch(p)) === k) p = this.step(p, 1);
    while (p && cls(this.ch(p)) === 0) p = this.step(p, 1);
    return p;
  }
  wordEnd() {
    let p = this.step(this.cur, 1);
    while (p && cls(this.ch(p)) === 0) p = this.step(p, 1);
    if (!p) return null;
    const k = cls(this.ch(p));
    for (let n = this.step(p, 1); n && cls(this.ch(n)) === k && n.row === p.row; n = this.step(n, 1)) p = n;
    return p;
  }
  wordBack() {
    let p = this.step(this.cur, -1);
    while (p && cls(this.ch(p)) === 0) p = this.step(p, -1);
    if (!p) return null;
    const k = cls(this.ch(p));
    for (let n = this.step(p, -1); n && cls(this.ch(n)) === k && n.row === p.row; n = this.step(n, -1)) p = n;
    return p;
  }

  // ---- yank ----
  yank() {
    if (!this.visual) run("terminal.select", { terminal: this.term, at: this.cur, mode: "line" });
    const s = this.sel();
    const lines = s ? Math.abs(s.end.row - s.start.row) + 1 : 1;
    if (this.pane) run("pane.focus", { pane: this.pane }); else run("pane.focus", { terminal: this.term });
    run("terminal.copy");
    notify({ title: "Copied", body: `${lines} line${lines === 1 ? "" : "s"}`, level: "success", timeout: 1500 });
    this.exit();
  }

  // ---- keys ----
  async key(e) {
    const ks = e.keystroke, ch = e.key_char ?? "";
    this.msg = null;
    const { row, col } = this.cur;
    const half = Math.max(1, Math.floor((this.scrollInfo()?.len ?? 40) / 2));
    const k = ch || ks;
    if (ks === "escape") { if (this.visual) await this.setVisual(null); else this.exit(); }
    else if (k === "q" || ks === "ctrl-c") this.exit();
    else if (k === "h" || ks === "left") await this.go(row, col - 1);
    else if (k === "l" || ks === "right") await this.go(row, col + 1);
    else if (k === "j" || ks === "down") await this.go(row + 1, this.want, true);
    else if (k === "k" || ks === "up") await this.go(row - 1, this.want, true);
    else if (ks === "ctrl-d") await this.go(row + half, this.want, true);
    else if (ks === "ctrl-u") await this.go(row - half, this.want, true);
    else if (k === "0") await this.go(row, 0);
    else if (k === "$") await this.go(row, 1e6);
    else if (k === "g") await this.go(0, 0);
    else if (k === "G") await this.go(this.maxRow(), 0);
    else if (k === "w") { const p = this.wordFwd(); if (p) await this.go(p.row, p.col); }
    else if (k === "e") { const p = this.wordEnd(); if (p) await this.go(p.row, p.col); }
    else if (k === "b") { const p = this.wordBack(); if (p) await this.go(p.row, p.col); }
    else if (k === "v") await this.setVisual(this.visual === "cell" ? null : "cell");
    else if (k === "V") await this.setVisual(this.visual === "line" ? null : "line");
    else if (k === "y" || ks === "enter") { this.yank(); return; }
    // Mods can't read the scrollback, so search is Herdr's own (whole history).
    else if (k === "/" || k === "?") { this.exit(); run("terminal.search"); return; }
    this.publish();
  }

  async setVisual(mode) {
    this.visual = mode;
    run("terminal.select", { terminal: this.term, at: this.cur, mode: mode === "line" ? "line" : "cell" });
  }
}
