// dx-changes: Herdr's Changes view plus the keyboard. While it has focus it
// keeps showing the repo of the pane you came from.
//   j/k pick a file (its diff shows) · ↵ hide/show the diff · c write the commit
//   message (↵ commits, esc back to the list) · o open in delta · esc/ctrl+h back to the pane
// Talks to: command `dx-changes.focus` (pane.go / prefix keys); runs pane.focus,
// pane.go, tab.new. No shared keys. See AGENTS.md › Contracts.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, readTextFile, theme, settings, run } from "herdr";
import { C, ICON, loginArgv } from "./kit.js";
import { SidePanel, follower, hintBar, rowLook, parseStatus, GIT_READ, STATUS_ARGS, panelCard, watchBlur, panelHop, sideHeader } from "./kit-sidepanel.js";

const follow = follower();
const key = follow.key;
const READ = GIT_READ;
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: line.slice(1) || " " };
    if (kind === "+") return { kind, number: next++, text: line.slice(1) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: line.slice(1) || " " }; }
    return { kind: "", text: line };
  });
}

export default class Changes extends SidePanel {
  init(_props, cx) {
    this.initPanel(cx, follow);
    this.files = []; this.rows = []; this.diffWidth = 0; this.message = "";
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    // Fallback for remote repos or a failed watch; a local watch refreshes on change.
    cx.timer.every(10000, (cx) => { if (this.needsPoll()) this.refresh(cx); });
  }

  // The file's diff in a real terminal tab, so git's pager (delta) draws it.
  // DELTA_PAGER keeps less open even when the diff fits; q closes the tab.
  openInDelta(f) {
    if (!f || !this.root) return;
    const cmd = f.fresh || (!this.hasHead && f.status === "A")
      ? 'git diff --no-index -- /dev/null "$1"'
      : this.hasHead ? 'git diff HEAD -- "$1"' : 'git diff --cached -- "$1"';
    follow.thaw();
    run("tab.new", { name: `diff ${f.path.split("/").pop()}`, folder: this.root,
      // Keep your own pager settings (delta --side-by-side), just never auto-quit.
      // Herdr leaves a shell behind when the command ends, so end the terminal itself.
      argv: loginArgv(`p=$(git config core.pager); case "$p" in delta*) export GIT_PAGER="$p --paging=always" DELTA_PAGER="less -R" LESS="-R";; esac; ${cmd}; hc kill "$HC_TERMINAL_ID" >/dev/null 2>&1`, f.path) });
  }

  scrollDiff(n) {
    const page = Math.max(1, Math.floor((this.diffH ?? 300) / 20));
    this.diffTop = Math.max(0, Math.min(Math.max(0, this.rows.length - page), (this.diffTop ?? 0) + n));
  }

  onKey(e, cx) {
    const k = e.keystroke;
    if (this.typing) {
      if (k === "escape") { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      return;
    }
    const done = () => { cx.stop_propagation(); cx.notify(); };
    if (panelHop(e)) return done();
    const i = Math.max(0, this.files.findIndex((f) => f.path === this.open));
    const go = (n) => { const f = this.files[Math.max(0, Math.min(this.files.length - 1, n))]; if (f && f.path !== this.open) this.pick(f.path, cx); };
    if (k === "j" || k === "down") { go(this.open ? i + 1 : 0); return done(); }
    if (k === "k" || k === "up") { go(this.open ? i - 1 : 0); return done(); }
    if (k === "g") { go(0); return done(); }
    if (k === "shift-g" || e.key_char === "G") { go(this.files.length - 1); return done(); }
    if (k === "enter" || k === "space") { const f = this.files[i]; if (f) this.pick(f.path, cx); return done(); }
    if (k === "c") { this.input.focus(); this.typing = true; return done(); }
    if (k === "o") { this.openInDelta(this.files[i]); return done(); }
    // The diff scrolls by hand (d/u half a page, ctrl-e/ctrl-y a line).
    const page = Math.max(1, Math.floor((this.diffH ?? 300) / 20));
    if (k === "d" || k === "ctrl-d") { this.scrollDiff(Math.ceil(page / 2)); return done(); }
    if (k === "u" || k === "ctrl-u") { this.scrollDiff(-Math.ceil(page / 2)); return done(); }
    if (k === "ctrl-e") { this.scrollDiff(3); return done(); }
    if (k === "ctrl-y") { this.scrollDiff(-3); return done(); }
    if (k === "escape" || k === "q" || k === "ctrl-h") { this.leave(); return done(); }
  }

  refresh(cx) {
    const { cwd, on } = follow.location(), context = key();
    // Reset before the loading guard, so a switch mid-load still clears the old repo.
    if (context !== this.context) {
      this.context = context; this.root = null; this.files = []; this.open = null;
      this.setLines([]); this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.watcher.stop(); this.closed = false; this.limited = false;
    }
    if (this.loading || this.busy || !cwd) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (key() !== context) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.setLines([]); this.open = null; this.error = "Not a git repository"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        const status = await git(STATUS_ARGS);
        if (status.code !== 0) throw new Error(status.stderr);
        const head = await git(["rev-parse", "--verify", "HEAD"]);
        const stats = {};
        const results = head.code === 0 ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const all = parseStatus(status.stdout);
        const files = all.slice(0, 1000).map((f) => ({ ...f, ...(stats[f.path] ?? { add: 0, del: 0 }) }));
        if (key() !== context) return;
        this.root = root; this.on = on; this.hasHead = head.code === 0; this.files = files; this.limited = all.length > 1000; this.error = null;
        if (!on) this.watcher.start(root, cx, (cx) => { if (key() === context) this.refresh(cx); });
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another.
        if (!this.open && !this.closed && files.length) this.open = files[0].path;
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (key() === context) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (key() === context) this.error = String(e); }
      finally {
        this.loading = false;
        if (this.context !== context) this.refresh(cx); // the pane changed mid-load: load the new one
        else {
          // Redraw only when what's shown changed (the watch and timer refresh often).
          const sig = JSON.stringify([context, this.root, this.files, this.open, this.error, this.limited, this.linesVer]);
          if (sig !== this.sig) { this.sig = sig; cx.notify(); }
        }
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (key() === context && this.open === path) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
  }

  setLines(lines) {
    const text = lines.join("\n");
    if (text === this.linesText && this.linesFor === this.open) return;
    this.linesText = text; this.linesVer = (this.linesVer ?? 0) + 1;
    this.rows = diffRows(lines);
    if (this.linesFor !== this.open) this.diffTop = 0;
    this.linesFor = this.open;
    this.diffWidth = Math.max(300, ...lines.map(line => line.length * 7 + 50));
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (key() === context && this.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context !== key()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (key() === context) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (key() === context) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx); cx.notify(); }
    });
    cx.notify();
  }

  diffRow({ kind, number, text }, t) {
    if (kind === "@") return div().w_full().px(12).h(20).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(20).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(30).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  render(cx) {
    if (key() !== this.context) this.refresh(cx);
    const t = theme(), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    // The file list shows a window that follows the selected file.
    const listH = Math.min(200, Math.max(44, this.files.length * 28 + 12));
    const shown = Math.max(1, Math.floor((listH - 12) / 28));
    const selAt = this.files.findIndex((f) => f.path === this.open);
    this.listTop = this.listTop ?? 0;
    if (selAt >= 0 && selAt < this.listTop) this.listTop = selAt;
    if (selAt >= this.listTop + shown) this.listTop = selAt - shown + 1;
    this.listTop = Math.max(0, Math.min(this.listTop, Math.max(0, this.files.length - shown)));
    const active = this.isActive(this.typing);
    watchBlur(this, cx, active);
    return panelCard(v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13), active).track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .child(sideHeader(ICON("changes"), "Changes",
        div().px(6).h(18).flex().items_center().rounded(9).bg(C.surface0).text_size(10).text_color(t.muted).child(`${this.files.length} files`),
        div().flex_1(), div().text_size(11).text_color(t.ansi2).child(`+${add}`), div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      .child(v_flex().id("changes-list").flex_none().h(listH).overflow_hidden().p(6).border_b(1).border_color(t.border)
        .on_scroll_wheel((e, cx) => { const d = e.delta_lines?.y ?? e.delta.y / 28; if (Math.abs(d) < 0.3) return; this.listTop = Math.max(0, Math.min(Math.max(0, this.files.length - shown), (this.listTop ?? 0) + (d < 0 ? 1 : -1))); cx.notify(); })
        .children(this.files.slice(this.listTop, this.listTop + shown).map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        const on = this.open === f.path;
        return rowLook(h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(8).cursor_pointer(), on, on && this.handle.is_focused())
          .on_click((_e, cx) => { this.grab(); if (f.path !== this.open) this.pick(f.path, cx); else cx.notify(); })
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder")))))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .child(div().id("changes-diff").flex_1().min_h(0).relative().on_mouse_down("left", (_e, cx) => { this.grab(); cx.notify(); }).font_family(settings().font_family ?? "JetBrains Mono").text_size(11)
        .on_size_change((size, cx) => { if (Math.abs(size.height - (this.diffH ?? 0)) > 1) { this.diffH = size.height; cx.notify(); } })
        .on_scroll_wheel((e, cx) => { const d = e.delta_lines?.y ?? e.delta.y / 20; if (Math.abs(d) < 0.3) return; this.scrollDiff(Math.round(-d) || (d < 0 ? 1 : -1)); cx.notify(); })
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(v_flex().w_full().min_w(this.diffWidth).h_full().overflow_hidden()
            .children(this.rows.slice(this.diffTop ?? 0, (this.diffTop ?? 0) + Math.ceil((this.diffH ?? 300) / 20) + 1).map((row) => this.diffRow(row, t)))))
        .when((this.diffTop ?? 0) + Math.floor((this.diffH ?? 300) / 20) < this.rows.length, (e) => e.child(div().absolute().bottom(6).right(10).h(18).px(7).rounded(9).bg(C.surface1).text_size(10).text_color(C.subtext1).flex().items_center().child("d ↓ more")))
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_color(t.dim).child("Select a file to view its changes"))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : "Commit")))
      .child(hintBar(active, this.typing
        ? [["↵", "commit all"], ["esc", "back to list"]]
        : [["j/k", "file"], ["↵", "diff"], ["H/L", "panel"], ["o", "open in delta"], ["d/u", "scroll diff"], ["c", "commit msg"], ["esc", "back"]], "⌃␣ o g", "or click a file"));
  }
}
