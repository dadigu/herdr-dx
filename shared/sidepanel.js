// Shared by the keyboard side panels (dx-files, dx-changes): follow
// the focused pane's folder (frozen while the panel has the keyboard), focus
// in/out, one cancellable folder watch, git status parsing and the hint bar.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, focused, run, nextCommand, watchFolder } from "herdr";
import { C, T } from "./kit.js";
export { panelCard, watchBlur } from "./kit.js";

// ── Where the panel looks ──────────────────────────────────────────────────
// The focused pane's folder (and machine). While the panel has the keyboard
// it's frozen to the pane you came from. Module state: one per mod, shared by
// its copies (as before). withSpace: the space id is part of the location.
export function follower({ withSpace = false } = {}) {
  let frozen = null, lastGood = null;
  function location() {
    if (frozen) return frozen;
    const space = spaces().find((s) => s.active), f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
    const loc = { cwd: pane?.cwd || f?.cwd || space?.folder, on };
    if (withSpace) loc.space = space?.id;
    if (pane?.terminal && loc.cwd) lastGood = loc;
    return loc;
  }
  return {
    location,
    key: () => JSON.stringify(location()),
    // By the time focus lands on the panel the pane may already be it: use the last real one.
    freeze() { frozen = frozen ?? lastGood ?? location(); },
    thaw() { frozen = null; },
    get frozen() { return Boolean(frozen); },
  };
}

// ── The panel base ─────────────────────────────────────────────────────────
// Call this.initPanel(cx, follow) from init. Gives grab() (take the keyboard,
// freeze), leave() (back to the pane you came from), the `<mod>.focus`
// command, and this.watcher (one folder watch).
export class SidePanel extends View {
  initPanel(cx, follow) {
    this.follow = follow;
    this.handle = cx.focus_handle();
    this.watcher = new FolderWatch();
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand());
        if (/focus$/.test(c)) this.grab();
        cx.notify();
      }
    });
  }

  grab() {
    const f = focused();
    if (f?.pane && f.terminal) this.prevPane = f.pane;
    this.follow.freeze();
    this.handle.focus();
  }

  leave() {
    this.follow.thaw();
    if (this.prevPane) run("pane.focus", { pane: this.prevPane }); else run("pane.go", { direction: "left" });
  }

  // In render: is the keyboard here? Focus went elsewhere (a click): follow panes again.
  isActive(extra = false) {
    const active = this.handle.is_focused() || extra;
    if (!active && this.follow.frozen) this.follow.thaw();
    return active;
  }

  // The 10 s fallback refresh is only needed when no local watch is running.
  needsPoll() { return Boolean(this.on) || !this.watcher.active; }
}

// ── One folder watch ───────────────────────────────────────────────────────
// Keeps the pending watchFolder() handle so a new folder (or stop()) cancels
// the old one: no duplicate loops, no leaked watch slots (64 max).
export class FolderWatch {
  constructor() { this.root = null; this.task = null; this.gen = 0; }
  get active() { return Boolean(this.root); }

  start(root, cx, onChange) {
    if (this.root === root) return;
    this.stop();
    this.root = root;
    const gen = this.gen;
    cx.spawn(async (cx) => {
      try {
        while (this.gen === gen) {
          this.task = watchFolder(root);
          await this.task;
          if (this.gen === gen) onChange(cx);
        }
      } catch { if (this.gen === gen) { this.root = null; this.task = null; } }
    });
  }

  stop() {
    this.gen++;
    this.task?.cancel();
    this.task = null; this.root = null;
  }
}

// ── Git ────────────────────────────────────────────────────────────────────
// Reads write nothing under .git (no index refresh or lock, no fsmonitor
// cookie): the folder watch would see it, and every refresh would start the next one.
export const GIT_READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
export const STATUS_ARGS = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"];

// `git status --porcelain=v1 -z --no-renames` -> [{ path, status: A|M|D|U, fresh }].
export function parseStatus(stdout, limit = Infinity) {
  return stdout.split("\0").filter(Boolean).slice(0, limit).map((entry) => {
    const xy = entry.slice(0, 2), fresh = xy === "??";
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    return { path: entry.slice(3), fresh, status: conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M" };
  });
}

// ── Hint bar ───────────────────────────────────────────────────────────────
const hint = (k, label, active) => h_flex().flex_none().gap(5).items_center()
  .child(div().font_weight(700).text_color(active ? C.mauve : C.overlay2).child(k))
  .child(div().text_color(C.overlay1).child(label));

// The bottom bar: [key, label] pairs, or (not active) how to get here. The
// pairs are always laid out so the bar keeps one height (nothing above moves).
export function hintBar(active, pairs, focusKey = "⌃␣ o", focusText = "or click") {
  return div().flex_none().relative().mx(6).mb(6).rounded(9).bg(C.surface0).text_size(10.5)
    .child(h_flex().flex_wrap().px(10).py(7).gap_x(12).gap_y(5).when(!active, (el) => el.opacity(0))
      .children(pairs.map(([k, label]) => hint(k, label, true))))
    .when(!active, (el) => el.child(h_flex().absolute().left(0).right(0).top(0).bottom(0).px(10).gap(12).items_center()
      .child(hint(focusKey, "focus", false)).child(div().text_color(C.overlay0).child(focusText))));
}

// H / L: the previous / next side panel (h/l, one level up). True if handled.
export function panelHop(e) {
  const k = e.keystroke;
  if (k === "shift-h" || e.key_char === "H") { run("dx-statusline.panel:-1"); return true; }
  if (k === "shift-l" || e.key_char === "L") { run("dx-statusline.panel:1"); return true; }
  return false;
}

// The panel title row, like the other side panels' (icon, bold title, extras).
export const sideHeader = (icon, title, ...extras) => h_flex().h(44).flex_none().px(12).pt(4).gap(8).items_center()
  .child(svg(icon).size(14).text_color(C.mauve))
  .child(div().text_color(C.text).font_weight(700).text_size(13).child(title))
  .children(extras.filter(Boolean));

// A list row's selection look.
export const rowLook = (el, selected, ring) => el.bg(selected ? C.surface0 : T).border_1().border_color(ring ? `${C.mauve}80` : T)
  .hover((s) => s.bg(`${C.surface0}99`));
