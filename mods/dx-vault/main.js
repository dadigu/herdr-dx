// Vault mode: your Obsidian vaults inside Herdr. One mod, five roles (props.role):
//   list     - VAULTS section in the code layout's sidebar; click opens vault mode
//   browser  - vault layout sidebar: recent notes + folder tree (j/k, enter, h/l)
//   note     - vault layout middle: the open note rendered (j/k scroll, O Obsidian)
//   bar      - vault layout top bar: vault switcher + back to code
//   sessions - vault layout, docked above the agent chat: its Claude Code sessions
// The vault agent is a normal terminal pane (Claude Code in the vault folder),
// in the vault's own space. Files are read straight from disk: Obsidian keeps
// working as before and sees nothing different.
//
// Talks to (see AGENTS.md › Contracts): shared dx-vault.open / dx-vault.back / dx-vault.swap
// (dx-nav) / dx-vault.focused (dx-nav, statusline) / dx-vault.sessions.cache /
// dx-vault.sessions.meta; reads layout, dx-statusline.prefix. Commands in: dx-vault.open,
// note, nth, back, scroll, edit, edit-open, ask-open, scratch, focus, focus-part
// (palette, statusline keymap.json, dx-nav, pane.go). Commands out: dx-nav.edge:*.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { props, run, exec, hc, readTextFile, shared, setShared, nextCommand, focused, watchFolder, layout, notify, home, appHome, terminals } from "herdr";
import { pulse, findNode, sleep, copyText, openPath, shellArgv, missing, STAT_SH } from "./kit.js";
import { renderBody, parsed, LINK_HOST } from "./render.js";
import { C, T, ICON, VAULT_LAYOUT, loadVaults, currentVault, openVault, leaveVault, indexVault, resolveLink, obsidianUri, ago, openNote, setOpenNote, vaultTerminal, noteName } from "./lib.js";

const layoutName = () => shared("layout") ?? null;
const swapDir = () => `${appHome()}/data/dx-vault`;
const report = (title) => (e) => notify({ title, body: String(e?.message ?? e), level: "error", timeout: 5000 });
const open = (target) => openPath(target).then((ok) => { if (!ok) report("Couldn't open")(target); });
const show = (v, layoutName) => openVault(v, layoutName).catch(report(`Couldn't open ${v.name}`));
// Obsidian rewrites its own state constantly; those events aren't note changes.
const IGNORED = /\/(\.obsidian|\.trash|\.git)(\/|$)/;

// Key chip: "j/k move".
const hint = (k, label, active = true) => h_flex().flex_none().gap(5).items_center()
  .child(div().font_weight(700).text_color(active ? C.mauve : C.overlay2).child(k))
  .child(div().text_color(C.overlay1).child(label));

// The node whose children include `child`.
const parentOf = (n, child) => ((n?.children ?? []).includes(child) ? n : (n?.children ?? []).reduce((r, c) => r ?? parentOf(c, child), null));
// The node carrying the floating child `id`.
const floatingHolder = (n, id) => ((n?.floating ?? []).some((f) => f.id === id) ? n : (n?.children ?? []).reduce((r, c) => r ?? floatingHolder(c, id), null));

// ---- vault agent sessions (Claude Code keeps one .jsonl per conversation) ----
const projectDir = (v) => `${home()}/.claude/projects/${v.path.replace(/[^A-Za-z0-9]/g, "-")}`;
const sessionMeta = () => shared("dx-vault.sessions.meta") ?? { archived: [], names: {} };
// Run `cmd` in the vault's agent pane: quit a running Claude first, then type it.
async function runInAgentPane(path, cmd) {
  const t = vaultTerminal(path);
  if (!t.terminal) return false;
  if (t.agent) {
    await hc(["send", t.terminal, "/exit"]).catch(() => {});
    for (let i = 0; i < 30 && vaultTerminal(path).agent?.address === t.terminal; i++) await exec("sleep", ["0.3"]);
    await exec("sleep", ["0.4"]);
  }
  await hc(["send", t.terminal, cmd]).catch(() => {});
  if (t.pane) run("pane.focus", { pane: t.pane });
  return true;
}
// "About [[note]]: " into the agent's prompt (via the clipboard), focused, not sent.
async function askAbout(v, rel) {
  const t = vaultTerminal(v.path);
  if (!t.pane) return;
  // Through the clipboard (no command types text without Enter); a failed copy
  // would paste whatever was there before.
  if (!(await copyText(`About [[${noteName(rel)}]]: `))) {
    notify({ title: "Couldn't copy", body: "No clipboard tool found. On Linux, install wl-clipboard or xclip.", level: "warning", timeout: 5000 });
    return;
  }
  run("pane.focus", { pane: t.pane });
  await exec("sleep", ["0.15"]);
  run("terminal.paste");
}

// Commands: "<cmd>" or "<cmd>:<arg>", and the roles that act on them.
// fn returns false when it didn't do anything (no redraw then).
const OPENERS = ["list", "bar"];
const COMMANDS = {
  nth: { roles: ["bar"], fn: (view, n) => { const v = view.vaults[Number(n) - 1]; if (!v) return false; show(v, VAULT_LAYOUT); } },
  note: { roles: OPENERS, fn: (view, arg) => {
    const i = arg.indexOf("|"), v = i > 0 && view.vaults.find((x) => x.name === arg.slice(0, i));
    if (!v) return false;
    setOpenNote(v, arg.slice(i + 1));
    show(v, layoutName());
  } },
  // open:<name> or open:<n> (the n-th vault in the list).
  open: { roles: OPENERS, fn: (view, name) => { const v = view.vaults.find((x) => x.name === name) ?? (/^\d+$/.test(name) ? view.vaults[Number(name) - 1] : null); if (!v) return false; show(v, layoutName()); } },
  back: { roles: ["bar"], fn: () => leaveVault() },
  // dx-vault.scroll:<px> scrolls the open note (relative; a huge number = bottom, 0 = top).
  scroll: { roles: ["note"], fn: (view, px) => { const d = Number(px); if (Number.isNaN(d)) return false; if (d === 0) view.scroll = 0; else view.scrollBy(d); } },
  // ⌃␣ w e / ⌃␣ w a: the open note, from anywhere in vault mode.
  "edit-open": { roles: ["bar"], fn: (view, _a, cx) => { const v = view.vault(), rel = v && openNote(v); if (!rel) return false; view.edit(`${v.path}/${rel}`, cx); } },
  "ask-open": { roles: ["bar"], fn: (view) => { const v = view.vault(), rel = v && openNote(v); if (!rel) return false; askAbout(v, rel); } },
  scratch: { roles: ["bar"], fn: (view, kind, cx) => { if (kind !== "code" && kind !== "shell") return false; view.scratch(kind, cx); } },
  edit: { roles: ["bar"], fn: (view, path, cx) => { if (!path) return false; view.edit(decodeURIComponent(path), cx); } },
  "focus-part": { fn: (view, part) => { if (part !== view.part) return false; view.handle.focus(); } },
  // pane.go landed here. The sidebar list and the bar have nothing to do with
  // the keyboard (ctrl+h from the leftmost pane): hand focus straight back.
  focus: { fn: (view) => { if (view.part) view.handle.focus(); else run("dx-nav.edge:right"); } },
};

export default class Vault extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "list";
    // Which keyboard part this copy is (focus-part:<part>), if any.
    this.part = this.role === "sessions" ? "sessions" : ["note", "browser"].includes(this.role) ? this.role : null;
    this.handle = cx.focus_handle();
    this.vaults = [];
    this.notes = [];
    this.indexed = null;
    this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]"));
    this.foldVer = 0;
    this.sel = 0;
    this.top = 0;
    this.scroll = 0;
    this.height = 600;
    this.ready = loadVaults().then((v) => { this.vaults = v; }, (e) => { this.err = String(e.message ?? e); });
    cx.spawn(async (cx) => { await this.ready; cx.notify(); });
    if (this.role === "bar") this.initBar(cx);
    if (this.role === "sessions") this.initSessions(cx);
    // Which vault part has the keyboard: focused() only knows panes, so the
    // prefix (focus comes back here after ⌃␣) and ⌃␣ m read this instead.
    if (this.part) cx.timer.every(300, () => {
      let on = false;
      try { on = this.handle.is_focused(); } catch {}
      const cur = shared("dx-vault.focused");
      if (on && cur !== this.part) setShared("dx-vault.focused", this.part);
      else if (!on && cur === this.part && !shared("dx-statusline.prefix")) setShared("dx-vault.focused", null);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const s = String(await nextCommand()).replace(/^vault[.:]/, "");
        const i = s.indexOf(":");
        const [name, arg] = i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
        const c = COMMANDS[name];
        if (!c || (c.roles && !c.roles.includes(this.role))) continue;
        try {
          await this.ready;
          if (c.fn(this, arg, cx) !== false) cx.notify();
        } catch (e) { report(`dx-vault.${name}`)(e); }
      }
    });
  }

  vault() { return currentVault(this.vaults); }

  // ---- editing in place (bar role owns it: it stays while the note block swaps) ----
  // `e` in the note view: Neovim on the note takes the note view's block; when
  // Neovim exits the note view comes back (and shows the saved file).

  initBar(cx) {
    // Leaving vault mode unmounts the bar; coming back mounts a new one. A swap
    // whose terminal still lives is picked up again (shell/nvim keep running).
    const prev = shared("dx-vault.swap");
    if (prev?.terminal && prev.done) { this.editing = true; this.swapDone = prev.done; this.adopt(prev, cx); }
    else setShared("dx-vault.swap", null);
    cx.timer.after(1500, () => { if (!this.editing) this.putNoteBack(); });
    if (shared("dx-vault.swapFocus") != null) setShared("dx-vault.swapFocus", null); // old home of swapFocus
    // Did the swap have the keyboard when we left? Herdr focuses the agent when
    // the space is selected, so give it back.
    try { this.swapFocus = localStorage.getItem("swapFocus") === "1"; } catch { this.swapFocus = false; }
    if (prev?.terminal && this.swapFocus) {
      const give = () => { const s = shared("dx-vault.swap"); if (s?.terminal && shared("layout") === VAULT_LAYOUT && focused()?.terminal !== s.terminal) run("pane.focus", { terminal: s.terminal }); };
      cx.timer.after(250, give);
      cx.timer.after(800, give);
    }
  }

  setSwapFocus(on) {
    if (on === this.swapFocus) return;
    this.swapFocus = on;
    try { localStorage.setItem("swapFocus", on ? "1" : ""); } catch {}
  }

  // Remembers whether the swap has the keyboard (render reruns on focus changes).
  // Only a terminal/pane focus counts: the prefix bar taking the keyboard doesn't.
  trackSwapFocus() {
    if (shared("layout") !== VAULT_LAYOUT || shared("dx-statusline.prefix")) return;
    const swap = shared("dx-vault.swap"), f = focused();
    if (f?.terminal) this.setSwapFocus(Boolean(swap?.terminal && f.terminal === swap.terminal));
    else if (shared("dx-vault.focused")) this.setSwapFocus(false); // a vault part (browser, note, sessions) has it
  }

  // Puts `content` in the note view's block. Herdr drops a terminal block
  // when its program exits (and collapses the row around it), so if the
  // block is gone this rebuilds it: [note view | panes] again.
  setNoteContent(content) {
    if (shared("layout") !== VAULT_LAYOUT) return false; // never touch another layout
    const tree = JSON.parse(JSON.stringify(layout()));
    // A terminal in the note block gets the chat pane's frame (border, focus ring,
    // radius, background), so it shows when it has the keyboard; the note view has none.
    const look = findNode(tree, "main")?.content?.pane ?? {};
    const dress = (n) => {
      for (const k of ["border", "focus", "radius", "background"]) {
        if (content.terminal && look[k] !== undefined) n[k] = look[k]; else delete n[k];
      }
    };
    const node = findNode(tree, "vault-note");
    if (node) { node.content = content; dress(node); }
    else {
      // The agent side: the sessions+chat column when there is one, else the chat.
      const main = findNode(tree, "agent-col") ?? findNode(tree, "main");
      const parent = main && parentOf(tree, main);
      if (!parent) return false;
      main.size = { weight: 2 };
      const note = { id: "vault-note", type: "block", size: { weight: 3 }, content };
      dress(note);
      if (parent.id === "work-body") parent.children.splice(parent.children.indexOf(main), 0, note);
      else {
        const row = { id: "work-body", type: "row", padding: 8, gap: 8, children: [note, main] };
        // Keep the row's floating children (which-key) wherever the collapse left them.
        const holder = floatingHolder(tree, "whichkey");
        if (holder) { row.floating = holder.floating; delete holder.floating; }
        parent.children[parent.children.indexOf(main)] = row;
      }
    }
    run("layout.set", { layout: tree });
    return true;
  }

  // The note view back in its block (after a swap, or if a reload lost it).
  putNoteBack() {
    if (findNode(layout(), "vault-note")?.content?.mod !== "dx-vault") this.setNoteContent({ mod: "dx-vault", props: { role: "note" } });
  }

  // A tool the swap needs is missing: say so instead of a terminal that dies at once.
  async needs(tools) {
    const gone = [];
    for (const t of tools) if (await missing(t)) gone.push(t);
    if (gone.length) notify({ title: `Needs ${gone.join(", ")}`, body: `Install ${gone.join(" and ")} and try again.`, level: "warning", timeout: 6000 });
    return !gone.length;
  }

  edit(path, cx) {
    this.needs(["nvim"]).then((ok) => ok && this.swap(path.slice(0, path.lastIndexOf("/")), 'nvim "$1"', [path], cx, true));
  }

  // `c` / ⌃␣ c: pick a folder (zoxide + fzf, in the terminal itself), Neovim there.
  // `` ` `` / ⌃␣ `: a plain shell in the vault folder. Both take the note block like
  // `e` does; quitting (or ⌃␣ c / ⌃␣ ` again) brings the note back.
  scratch(kind, cx) {
    if (this.editing) { if (this.swapDone) exec("touch", [this.swapDone]).catch(() => {}); return; }
    const dir = this.vault()?.path ?? home();
    if (kind === "code") this.needs(["zoxide", "fzf", "nvim"]).then((ok) => ok && this.swap(dir, 'd=$(zoxide query -l | fzf --prompt "code > " --height 100% --reverse) && cd "$d" && nvim .', [], cx, true));
    else this.swap(dir, '"${SHELL:-/bin/sh}" -l', [], cx, false);
  }

  // Runs `script` in a terminal shown in the note block. Herdr deletes a terminal
  // block from the layout (and saves that) when its program exits, so the program
  // must never exit while it's shown: when `script` ends the wrapper touches a
  // done-file and sleeps; we put the note back first, then remove the terminal.
  swap(dir, script, args, cx, nvim) {
    if (this.editing) return;
    this.editing = true;
    const done = `${swapDir()}/swap-done-${Date.now()}`;
    this.swapDone = done;
    cx.spawn(async (cx) => {
      let addr = null, waiting = false;
      try {
        await exec("mkdir", ["-p", swapDir()]);
        const wrapped = `M=$1; shift; { ${script}; }; : > "$M"; exec sleep 86400`;
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--no-notify", "--cwd", dir, "sh", "-c", `case "\${SHELL##*/}" in bash|zsh|ksh|dash|sh) s=$SHELL ;; *) s=/bin/sh ;; esac; exec "$s" -lc "$0" "$@"`, wrapped, "sh", done, ...args]);
        addr = JSON.parse(r.stdout).address;
        if (!addr || !this.setNoteContent({ terminal: addr })) throw new Error("couldn't start the terminal");
        setShared("dx-vault.swap", { terminal: addr, nvim, done }); // smart-nav routes ctrl+hjkl with this
        if (shared("dx-vault.focused") === "note") setShared("dx-vault.focused", null); // the note view is gone now
        await sleep(cx, 250);
        run("pane.focus", { terminal: addr });
        waiting = true;
        await this.waitSwap(cx, addr, done);
      } catch (e) {
        this.err = String(e.message ?? e);
        // Interrupted while the program runs: never remove a live terminal; the
        // swap stays in shared state for the next bar to pick up.
        if (waiting) return;
      }
      await this.endSwap(addr, done, cx);
    });
  }

  // Wait for the program to finish (only swap back while vault mode is showing):
  // the done-file shows up (watched, re-checked every 10s in case the watch was
  // reclaimed), or the terminal is gone from terminals() three seconds running.
  async waitSwap(cx, addr, done) {
    const exists = () => exec("test", ["-e", done]).then((r) => r.code === 0, () => false);
    let w = null, misses = 0;
    try {
      for (let n = 1; ; n++) {
        w ??= watchFolder(swapDir());
        const paths = await Promise.race([w.catch(() => []), sleep(cx, 1000).then(() => null)]);
        if (paths) { w = null; if (!paths.length) await sleep(cx, 1000); }
        const finished = (paths?.length > 0 || n % 10 === 0) && await exists();
        misses = terminals().some((t) => t.address === addr && t.state === "live") ? 0 : misses + 1;
        if ((finished || misses >= 3) && shared("layout") === VAULT_LAYOUT) return;
      }
    } finally { w?.cancel(); }
  }

  // Back in vault mode with a swap from before: show its terminal again and keep watching it.
  adopt(swap, cx) {
    cx.spawn(async (cx) => {
      let live = terminals().some((t) => t.address === swap.terminal && t.state === "live");
      if (!live) {
        const g = await hc(["get", swap.terminal, "--json"]).catch(() => null);
        try { live = g?.code === 0 && JSON.parse(g.stdout).state === "live"; } catch {}
      }
      if (live) {
        if (findNode(layout(), "vault-note")?.content?.terminal !== swap.terminal) this.setNoteContent({ terminal: swap.terminal });
        try { await this.waitSwap(cx, swap.terminal, swap.done); } catch (e) { this.err = String(e.message ?? e); return; }
      }
      await this.endSwap(live ? swap.terminal : null, swap.done, cx);
    });
  }

  async endSwap(addr, done, cx) {
    setShared("dx-vault.swap", null);
    this.setSwapFocus(false);
    this.putNoteBack();
    await sleep(cx, 600);
    this.putNoteBack(); // again, in case Herdr's own clean-up landed after ours
    if (addr) hc(["rm", addr]).catch(() => {});
    exec("rm", ["-f", done]).catch(() => {});
    this.editing = false;
    this.swapDone = null;
    cx.notify();
  }

  // Browser and note keep an index of the shown vault, refreshed on file changes.
  ensureIndex(cx) {
    const v = this.vault();
    if (!v || this.indexed === v.path) return;
    this.indexWatch?.cancel();
    this.indexed = v.path;
    this.notes = [];
    const sig = (ns) => ns.map((n) => `${n.rel}\0${n.mtime}`).join("\n");
    // New array only when something changed: Dataview's index and link maps key on it.
    const load = async () => {
      try {
        const notes = await indexVault(v);
        if (this.indexed === v.path && sig(notes) !== sig(this.notes)) { this.notes = notes; return true; }
      } catch (e) { this.err = String(e.message ?? e); }
      return false;
    };
    cx.spawn(async (cx) => {
      await load();
      if (this.indexed !== v.path) return;
      // First visit: open the most recently edited note.
      if (this.role === "browser" && !openNote(v) && this.notes.length) setOpenNote(v, [...this.notes].sort((a, b) => b.mtime - a.mtime)[0].rel);
      cx.notify();
      while (this.indexed === v.path) {
        const w = (this.indexWatch = watchFolder(v.path));
        const paths = await w.catch(() => []);
        if (this.indexed !== v.path) break;
        if (!paths.length) { await sleep(cx, 10000); if (await load()) cx.notify(); continue; } // reclaimed: reload, watch again
        const all = paths.includes(v.path);
        const changed = new Set(paths.filter((p) => !IGNORED.test(p)));
        if (!all && !changed.size) continue;
        const moved = await load();
        const redraw = await this.refreshChanged(all ? null : changed);
        if (moved || redraw) cx.notify();
      }
    });
  }

  // After file changes (null: everything): re-read the open note if it changed,
  // and drop the loaded images/embeds that changed. True when something did.
  async refreshChanged(paths) {
    let any = false;
    const hit = (p) => !paths || paths.has(p);
    for (const [key, a] of this.assets ?? []) {
      if (!paths || a.value?.error || (key.startsWith("note:") && hit(key.slice(5))) || (a.value?.path && hit(a.value.path))) { this.assets.delete(key); any = true; }
    }
    const key = this.noteKey;
    if (key && this.noteText != null && hit(key)) {
      let text;
      try { text = (await readTextFile(key)) ?? "*This note is empty.*"; } catch { return any; }
      if (this.noteKey === key && text !== this.noteText) { this.noteText = text; any = true; }
    }
    return any;
  }

  render(cx) {
    if (this.role === "sessions") return this.renderSessions();
    if (this.role === "list") return this.renderList();
    if (this.role === "bar") return this.renderBar();
    this.ensureIndex(cx);
    if (this.role === "browser") return this.renderBrowser();
    return this.renderNote(cx);
  }

  // ---- sessions: docked above the agent chat, follows the current vault ----
  sv() {
    const v = currentVault(this.vaults);
    return v ? { name: v.name, path: v.path } : null;
  }

  // Every vault's list is cached in shared state (survives reloads), so switching
  // shows one at once. Only the shown vault is refreshed: when its project folder
  // changes (a session written), on switching to it, and every minute.
  initSessions(cx) {
    this.sessions = [];
    this.sel = 0;
    this.showArchived = false;
    this.renaming = null;
    this.rename = InputState.new({ placeholder: "Session name" });
    this.rename.on("submit", (_e, cx) => this.finishRename(cx));
    cx.spawn(async (cx) => {
      await this.ready;
      let w = null, wPath = null, noWatch = false;
      try {
        for (;;) {
          const v = this.sv();
          if (v?.path !== wPath) { w?.cancel(); w = null; wPath = v?.path ?? null; noWatch = false; }
          if (v) {
            this.showCached(v.path);
            try { await this.loadSessions(v.path, cx); } catch (e) { this.err = String(e.message ?? e); }
            if (!noWatch) w ??= watchFolder(projectDir(v));
          }
          const wake = new Promise((r) => { this.wakeSessions = r; });
          const got = await Promise.race([(w ?? wake).catch(() => []), wake, sleep(cx, 60000).then(() => null)]);
          // The watch fired: let the writes settle. Came back empty (no such folder
          // yet, or reclaimed): the minute timer covers this vault from now on.
          if (Array.isArray(got)) { w = null; if (got.length) await sleep(cx, 2000); else noWatch = true; }
        }
      } finally { w?.cancel(); }
    });
  }

  // The cached list for `path`, shown right away (no "Loading…" if we have one).
  showCached(path) {
    if (path === this.sessPath) return;
    const c = (shared("dx-vault.sessions.cache") ?? {})[path];
    this.sessPath = path;
    this.sel = 0;
    this.top = 0;
    this.sessions = c?.sessions ?? [];
    this.claudian = new Map(c?.claudian ?? []);
    this.hasClaudian = this.claudian.size > 0;
    this.loaded = Boolean(c);
  }

  async loadSessions(path, cx) {
    const dir = projectDir({ path });
    // The 60 newest sessions with their mtimes; only new or changed files are re-read.
    const ls = await exec("sh", ["-c", STAT_SH + 'cd "$1" 2>/dev/null || exit 0; ls -t ./*.jsonl 2>/dev/null | head -60 | tr "\\n" "\\0" | xargs -0 stat $SF "$SFMT"', "sh", dir]);
    const files = ls.stdout.split("\n").filter(Boolean).map((l) => {
      const sp = l.indexOf(" "), file = l.slice(sp + 1);
      return { file, id: file.replace(/^\.\//, "").replace(/\.jsonl$/, ""), mtime: Number(l.slice(0, sp)) * 1000 };
    });
    const cache = shared("dx-vault.sessions.cache") ?? {};
    const prev = new Map((path === this.sessPath ? this.sessions : cache[path]?.sessions ?? []).map((x) => [x.id, x]));
    const stale = files.filter((f) => prev.get(f.id)?.mtime !== f.mtime).map((f) => f.file);
    const fresh = new Map();
    if (stale.length) {
      // Per session: id, mtime, last title line (custom over AI), user turns, first prompt.
      const r = await exec("sh", [`${appHome()}/mods/dx-vault/sessions.sh`, dir, ...stale]);
      for (const l of r.stdout.split("\n").filter(Boolean)) {
        const [id, m, title, n, prompt] = l.split("\t");
        fresh.set(id, { id, mtime: Number(m) * 1000, title: title || "", turns: Number(n) || 0, prompt: (prompt || "").replace(/\\n[\s\S]*$/, "").replace(/\\"/g, '"') });
      }
    }
    const sessions = files.map((f) => fresh.get(f.id) ?? prev.get(f.id)).filter(Boolean);
    // Vaults with Claudian: its titles, archive and pins are the source of truth.
    const claudian = new Map();
    const c = await exec("sh", [`${appHome()}/mods/dx-vault/claudian.sh`, path]).catch(() => null);
    for (const line of (c?.stdout ?? "").split("\n").filter(Boolean)) {
      const [file, json] = line.split("\t");
      try { const m = JSON.parse(json); if (m.sessionId) claudian.set(m.sessionId, { file, ...m }); } catch {}
    }
    const next = { sessions, claudian: [...claudian] };
    const changed = JSON.stringify(cache[path]) !== JSON.stringify(next);
    if (changed) setShared("dx-vault.sessions.cache", { ...(shared("dx-vault.sessions.cache") ?? {}), [path]: next });
    if (path !== this.sessPath) return; // another vault is showing
    const first = !this.loaded;
    this.sessions = sessions;
    this.claudian = claudian;
    this.hasClaudian = claudian.size > 0;
    this.loaded = true;
    if (changed || first) cx.notify();
  }

  // Name / archived / pinned for a session: Claudian's when it has one, else ours.
  info(x) {
    const cm = this.claudian?.get(x.id), meta = sessionMeta();
    if (cm) return { name: cm.title || x.title, archived: Boolean(cm.isArchived), pinned: Boolean(cm.isPinned), claudian: cm };
    return { name: meta.names[x.id] || x.title, archived: meta.archived.includes(x.id), pinned: false, renamed: Boolean(meta.names[x.id]) };
  }

  visibleSessions() {
    return this.sessions.filter((x) => this.showArchived === this.info(x).archived)
      .sort((a, b) => Number(this.info(b).pinned) - Number(this.info(a).pinned) || b.mtime - a.mtime);
  }

  // Writes go to Claudian's file when the session has one (Obsidian sees the change).
  // Shown at once; put back (with a toast) if the write fails.
  setClaudian(cm, key, value, cx) {
    const old = cm[key];
    cm[key] = value;
    cx.spawn(async (cx) => {
      const r = await exec("sh", [`${appHome()}/mods/dx-vault/claudian-set.sh`, cm.file, key, key === "title" ? value : JSON.stringify(value)]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) return;
      cm[key] = old;
      notify({ title: "Couldn't update Claudian", body: (r.stderr || cm.file).trim(), level: "error", timeout: 5000 });
      cx.notify();
    });
  }

  setMeta(fn) { const m = JSON.parse(JSON.stringify(sessionMeta())); fn(m); setShared("dx-vault.sessions.meta", m); }

  finishRename(cx) {
    const id = this.renaming, name = this.rename.value().trim();
    const cm = this.claudian?.get(id);
    if (cm) { if (name) this.setClaudian(cm, "title", name, cx); }
    else this.setMeta((m) => { if (name) m.names[id] = name; else delete m.names[id]; });
    this.renaming = null;
    this.handle.focus();
    cx.notify();
  }

  sessionKey(e, cx) {
    const k = e.keystroke;
    const done = () => { cx.stop_propagation(); cx.notify(); };
    if (this.renaming) { if (k === "escape") { this.renaming = null; this.handle.focus(); return done(); } return; }
    const list = this.visibleSessions();
    const s0 = list[this.sel];
    const path = this.sv()?.path;
    if (/^ctrl-[hjkl]$/.test(k)) { run(`dx-nav.edge:${{ h: "left", j: "down", k: "up", l: "right" }[k[5]]}@sessions`); return done(); }
    if (k === "escape" || k === "q") { run("dx-nav.edge:down@sessions"); return done(); }
    if (k === "j" || k === "down") { this.sel = Math.min(list.length - 1, this.sel + 1); return done(); }
    if (k === "k" || k === "up") { this.sel = Math.max(0, this.sel - 1); return done(); }
    // Switching quits the running agent (/exit): refuse while it's mid-reply or
    // waiting on a permission prompt, where /exit wouldn't land.
    const busy = () => {
      const st = vaultTerminal(path).agent?.status;
      if (st !== "working" && st !== "blocked") return false;
      notify({ title: "Agent is busy", body: st === "working" ? "Wait for it to finish before switching sessions." : "It's waiting on you: answer it before switching sessions.", level: "warning", timeout: 4000 });
      return true;
    };
    // The id is a file name: only a plain id goes into the agent's shell.
    if (k === "enter" && s0 && path && /^[\w-]+$/.test(s0.id)) { if (!busy()) runInAgentPane(path, `claude --resume ${s0.id}`); return done(); }
    if (k === "n" && path) { if (!busy()) runInAgentPane(path, "claude"); return done(); }
    if (k === "x" && s0) {
      const cm = this.claudian?.get(s0.id);
      if (cm) this.setClaudian(cm, "isArchived", !this.showArchived, cx);
      else this.setMeta((m) => { m.archived = this.showArchived ? m.archived.filter((i) => i !== s0.id) : [...m.archived, s0.id]; });
      return done();
    }
    if (k === "h" || k === "l" || k === "left" || k === "right") {
      const arch = k === "l" || k === "right";
      if (arch !== this.showArchived) { this.showArchived = arch; this.sel = 0; this.top = 0; }
      return done();
    }
    if ((k === "shift-a" || e.key_char === "A")) { this.showArchived = !this.showArchived; this.sel = 0; return done(); }
    if (k === "r" && s0) { this.renaming = s0.id; this.rename.set_value(this.info(s0).name ?? ""); this.rename.focus(); return done(); }
  }

  // One line per session, hints only while focused.
  renderSessions() {
    const v = this.sv();
    if (v && v.path !== this.sessPath) { this.showCached(v.path); this.wakeSessions?.(); }
    const list = this.visibleSessions();
    this.sel = Math.max(0, Math.min(this.sel, list.length - 1));
    const focused = this.handle.is_focused();
    const ROW = 30;
    // Rows that fit under the 36px header.
    const VIS = Math.max(2, Math.floor(((this.dockH ?? 240) - 42) / ROW));
    this.top = this.top ?? 0;
    if (this.sel < this.top) this.top = this.sel;
    if (this.sel >= this.top + VIS) this.top = this.sel - VIS + 1;
    const row = (x, i) => {
      const on = i === this.sel;
      const inf = this.info(x);
      const name = inf.name || x.prompt || "(empty session)";
      return h_flex().id(`sd-${x.id}`).flex_none().h(ROW - 2).my(1).px(8).gap(8).items_center().rounded(8).cursor_pointer()
        .bg(on && focused ? C.surface0 : T).hover((s) => s.bg(`${C.surface0}88`))
        .on_click((_e, cx) => { this.sel = i; this.handle.focus(); cx.notify(); })
        .child(div().flex_none().w(3).h(14).rounded(2).bg(on ? (focused ? C.mauve : C.surface2) : T))
        .child(this.renaming === x.id
          ? div().flex_1().h(22).px(6).rounded(6).bg(C.base).border_1().border_color(`${C.mauve}80`).child(Input.new(this.rename).h_full().text_size(12).text_color(C.text))
          : div().flex_1().min_w(0).truncate().text_size(12).font_weight(on ? 600 : 500).text_color(on ? C.text : C.subtext0).child(name))
        .when(inf.pinned, (el) => el.child(div().flex_none().text_size(10).child("📌")))
        .child(div().flex_none().text_size(10.5).text_color(C.overlay0).child(ago(x.mtime)));
    };
    const count = (arch) => this.sessions.filter((x) => this.info(x).archived === arch).length;
    const seg = (arch, label) => {
      const on = this.showArchived === arch, n = count(arch);
      return h_flex().id(`sdt-${label}`).h(20).px(8).gap(5).items_center().justify_center().rounded(6).cursor_pointer()
        .bg(on ? C.surface1 : T).text_color(on ? C.text : C.overlay2)
        .when(!on, (el) => el.hover((st) => st.text_color(C.text)))
        .on_click((_e, cx) => { this.showArchived = arch; this.sel = 0; this.top = 0; this.handle.focus(); cx.notify(); })
        .child(div().font_weight(on ? 600 : 500).child(label))
        .when(n > 0, (el) => el.child(div().text_color(on ? C.mauve : C.overlay1).font_weight(700).child(String(n))));
    };
    return v_flex().id("sessions-dock").size_full().bg(C.base).rounded(9).border_1().border_color(focused ? `${C.mauve}59` : C.mantle)
      .text_color(C.text).text_size(11).overflow_hidden()
      .on_size_change((size, cx) => { if (Math.abs(size.height - (this.dockH ?? 0)) > 1) { this.dockH = size.height; cx.notify(); } })
      .track_focus(this.handle).on_key_down((e, cx) => this.sessionKey(e, cx))
      .child(h_flex().flex_none().h(36).px(10).gap(8).items_center().border_b(1).border_color(C.mantle)
        .child(svg(ICON("book")).size(12).text_color(C.mauve))
        .child(div().text_size(11.5).font_weight(700).child("Sessions"))
        .child(h_flex().h(26).p(3).gap(2).rounded(8).bg(C.surface0).text_size(11).child(seg(false, "Active")).child(seg(true, "Archived")))
        .when(this.hasClaudian, (el) => el.child(div().h(15).px(5).rounded(8).bg(`${C.mauve}1f`).text_size(9).font_weight(600).text_color(C.mauve).flex().items_center().child("Claudian")))
        .child(div().flex_1())
        .when(focused, (el) => el.gap(10)
          .child(hint("↵", "resume")).child(hint("n", "new")).child(hint("r", "rename"))
          .child(hint("x", this.showArchived ? "unarchive" : "archive")).child(hint("h/l", "tabs"))))
      .child(v_flex().flex_1().min_h(0).px(4).pt(2)
        .when(!v, (el) => el.child(div().p(8).text_color(C.overlay0).child("Not in a vault.")))
        .when(Boolean(v) && !this.loaded, (el) => el.child(div().p(8).text_color(C.overlay1).child("Loading sessions…")))
        .when(Boolean(v) && this.loaded && !list.length, (el) => el.child(div().p(8).text_color(C.overlay0).child(this.showArchived ? "Nothing archived." : "No sessions yet: n starts one.")))
        .children(list.slice(this.top, this.top + VIS).map((x, j) => row(x, this.top + j))));
  }

  // ---- list: sidebar section in the code layout ----
  renderList() {
    const row = (v) => h_flex().id(`vl-${v.name}`).h(30).px(8).gap(9).items_center().rounded(9).cursor_pointer()
      .hover((s) => s.bg(C.hover))
      .on_click(() => show(v, layoutName()))
      .child(div().flex_none().size(20).rounded(6).bg(`${v.color}26`).flex().items_center().justify_center()
        .child(svg(ICON("book")).size(12).text_color(v.color)))
      .child(div().flex_1().truncate().text_color(C.subtext0).text_size(13).child(v.name))
      .child(this.agentMark(vaultTerminal(v.path).agent));
    return v_flex().size_full().bg(C.mantle).px(8).pb(6)
      .child(h_flex().h(30).px(8).items_center().child(div().text_size(10.5).font_weight(600).text_color(C.overlay1).child("VAULTS")))
      .children(this.vaults.map(row));
  }

  // The vault agent's state, like the agents list: spinner, needs-you, done, idle.
  agentMark(a) {
    if (!a) return div().flex_none();
    if (a.status === "working") return pulse(12, false);
    if (a.status === "blocked") return div().flex_none().h(16).px(6).rounded(8).bg(`${C.red}26`).text_size(10).font_weight(700).text_color(C.red).flex().items_center().child("Needs you");
    if (a.status === "done") return div().flex_none().size(7).rounded(4).bg(C.green);
    return div().flex_none().size(7).rounded(4).border_1().border_color(C.overlay1).tooltip("Agent idle");
  }

  // ---- bar: vault switcher + back ----
  renderBar() {
    this.trackSwapFocus();
    const cur = this.vault();
    // Vault tabs like the code layout's tab row: the active vault is a tab in
    // the note card's colour, joined to the card below by two curved feet.
    const TAB_H = 35;
    const foot = (side) => svg(`mods/dx-vault/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(C.base);
    const tab = (v) => {
      const on = cur?.path === v.path;
      const body = h_flex().id(`vb-${v.name}`).h(TAB_H).px(13).gap(7).items_center().rounded_t(9).cursor_pointer()
        .text_color(on ? C.text : C.overlay1)
        .when(on, (el) => el.bg(C.base))
        .when(!on, (el) => el.hover((s) => s.bg(C.hover).text_color(C.subtext1)))
        .on_click(() => show(v, VAULT_LAYOUT))
        .child(svg(ICON("book")).size(14).text_color(on ? v.color : C.overlay1))
        .child(div().font_weight(on ? 600 : 500).child(v.name))
        .child(this.agentMark(vaultTerminal(v.path).agent));
      return h_flex().id(`vb-slot-${v.name}`).relative().h(TAB_H).items_start().flex_none().px(9)
        .child(body)
        .when(on, (el) => el.child(foot("left").left(0)).child(foot("right").right(0)));
    };
    // Right side: quiet icons, like the code layout's panel switcher.
    const icon = (id, svgName, tip, onClick, accent = false) => div().id(id).h(28).px(7).flex().items_center().rounded(6).cursor_pointer()
      .text_color(accent ? C.subtext1 : C.overlay1).hover((s) => s.text_color(C.text).bg(C.hover)).tooltip(tip)
      .on_click(onClick).child(svg(ICON(svgName)).size(15));
    const note = cur ? openNote(cur) : null;
    return h_flex().size_full().pl(8).pr(12).gap(2).items_end().bg(C.mantle).text_size(12.5)
      .child(h_flex().h(TAB_H).items_end().children(this.vaults.map(tab)))
      .child(div().flex_1())
      .child(h_flex().h(38).gap(2).items_center()
        .when(Boolean(cur && note), (el) => el.child(icon("vb-obs", "external", "Open this note in Obsidian (O)", () => open(obsidianUri(cur, note)))))
        .when(Boolean(cur), (el) => el.child(icon("vb-sessions", "clock", "Agent sessions (S)", () => run("dx-vault.focus-part:sessions"))))
        .child(div().w(1).h(16).mx(4).bg(C.surface1))
        .child(icon("vb-back", "arrow-left", "Back to your code (⌃␣ w c)", () => leaveVault(), true)));
  }

  // ---- browser: recent + tree ----
  // Rebuilt only when the index or the folds change.
  rows() {
    const v = this.vault();
    if (!v) return [];
    const c = this.rowsCache;
    if (c && c.notes === this.notes && c.ver === this.foldVer && c.path === v.path) return c.rows;
    const out = [];
    const recent = [...this.notes].sort((a, b) => b.mtime - a.mtime).slice(0, 5);
    if (recent.length) {
      out.push({ kind: "head", label: "RECENT" });
      for (const n of recent) out.push({ kind: "note", note: n, depth: 0, recent: true });
      out.push({ kind: "head", label: "NOTES" });
    }
    // Folders first, then notes, alphabetical; folded folders hide their insides.
    const tree = { dirs: {}, notes: [] };
    for (const n of this.notes) {
      const parts = n.rel.split("/");
      let node = tree;
      for (const p of parts.slice(0, -1)) node = node.dirs[p] ??= { dirs: {}, notes: [] };
      node.notes.push(n);
    }
    const walk = (node, prefix, depth) => {
      for (const name of Object.keys(node.dirs).sort((a, b) => a.localeCompare(b))) {
        const key = `${v.path}/${prefix}${name}`;
        const open = !this.folded.has(key);
        out.push({ kind: "dir", name, key, depth, open });
        if (open) walk(node.dirs[name], `${prefix}${name}/`, depth + 1);
      }
      for (const n of node.notes.sort((a, b) => a.name.localeCompare(b.name))) out.push({ kind: "note", note: n, depth });
    };
    walk(tree, "", 0);
    this.rowsCache = { notes: this.notes, ver: this.foldVer, path: v.path, rows: out };
    return out;
  }

  saveFolds() {
    this.foldVer++;
    try { localStorage.setItem("folded", JSON.stringify([...this.folded])); } catch {}
  }

  toggle(key) {
    this.folded.has(key) ? this.folded.delete(key) : this.folded.add(key);
    this.saveFolds();
  }

  fold(mode, r) {
    const v = this.vault();
    if (!v || !r || r.kind === "head") return;
    const dirs = new Set();
    for (const n of this.notes) { const parts = n.rel.split("/").slice(0, -1); for (let i = 1; i <= parts.length; i++) dirs.add(`${v.path}/${parts.slice(0, i).join("/")}`); }
    const keyOf = r.kind === "dir" ? r.key : r.note.rel.includes("/") ? `${v.path}/${r.note.rel.slice(0, r.note.rel.lastIndexOf("/"))}` : null;
    let target = keyOf;
    if (mode === "all") {
      for (const d of dirs) this.folded.add(d);
      target = keyOf && `${v.path}/${keyOf.slice(v.path.length + 1).split("/")[0]}`;
    } else if (keyOf) {
      const below = [...dirs].filter((d) => d === keyOf || d.startsWith(`${keyOf}/`));
      const closing = !this.folded.has(keyOf);
      for (const d of below) closing ? this.folded.add(d) : this.folded.delete(d);
    }
    this.saveFolds();
    if (target) { const i = this.rows().findIndex((x) => x.kind === "dir" && x.key === target); if (i >= 0) this.sel = i; }
  }

  activate(r) {
    const v = this.vault();
    if (!r || !v) return;
    if (r.kind === "dir") this.toggle(r.key);
    else if (r.kind === "note") setOpenNote(v, r.note.rel);
  }

  browserKey(e, cx, rows) {
    const k = e.keystroke;
    const pick = rows.map((r, i) => (r.kind === "head" ? -1 : i)).filter((i) => i >= 0);
    const at = pick.indexOf(this.sel);
    const done = () => { cx.stop_propagation(); cx.notify(); };
    if (k === "j" || k === "down") { this.sel = pick[Math.min(pick.length - 1, at + 1)] ?? this.sel; return done(); }
    if (k === "k" || k === "up") { this.sel = pick[Math.max(0, at - 1)] ?? this.sel; return done(); }
    if (k === "g") { this.sel = pick[0] ?? 0; return done(); }
    if (k === "shift-g" || e.key_char === "G") { this.sel = pick.at(-1) ?? 0; return done(); }
    const r = rows[this.sel];
    if (k === "enter" || k === "o") { this.activate(r); return done(); }
    // z: close every folder (cursor to its top-level folder); Z: open/close the
    // folder under the cursor (a note: its folder) with everything below it.
    if (k === "z" || k === "shift-z" || e.key_char === "Z") { this.fold(k === "z" ? "all" : "subtree", r); return done(); }
    if ((k === "l" || k === "right") && r?.kind === "dir" && !r.open) { this.toggle(r.key); return done(); }
    if ((k === "l" || k === "right") && r?.kind === "note") { this.activate(r); return done(); }
    if ((k === "h" || k === "left") && r?.kind === "dir" && r.open) { this.toggle(r.key); return done(); }
    if ((k === "h" || k === "left") && r && !r.recent && r.depth > 0) {
      // Up to the parent folder: the nearest dir row above with less depth.
      for (let i = this.sel - 1; i >= 0; i--) if (rows[i].kind === "dir" && rows[i].depth < r.depth) { this.sel = i; break; }
      return done();
    }
    if (k === "c") { run("dx-vault.scratch:code"); return done(); }
    if (k === "`" || e.key_char === "`") { run("dx-vault.scratch:shell"); return done(); }
    if (k === "ctrl-l" || k === "escape") { run("dx-nav.edge:right@browser"); return done(); }
  }

  renderBrowser() {
    const v = this.vault();
    const active = this.handle.is_focused();
    const rows = this.rows();
    if (rows[this.sel]?.kind === "head" || this.sel >= rows.length) this.sel = rows.findIndex((r) => r.kind !== "head");
    const ROW = 26;
    const room = Math.max(1, Math.floor((this.height - 60) / ROW));
    if (this.sel < this.top) this.top = this.sel;
    if (this.sel >= this.top + room) this.top = this.sel - room + 1;
    this.top = Math.max(0, Math.min(this.top, Math.max(0, rows.length - room)));
    const cur = v ? openNote(v) : null;
    // The wheel scrolls the list and drags the cursor along (render keeps the cursor in view).
    const wheel = (e, cx) => {
      const d = e.delta_lines?.y ?? e.delta.y / ROW;
      if (Math.abs(d) < 0.3) return;
      this.top = Math.max(0, Math.min(this.top + (d < 0 ? 2 : -2), Math.max(0, rows.length - room)));
      const pick = rows.map((r, i) => (r.kind === "head" ? -1 : i)).filter((i) => i >= 0);
      if (this.sel < this.top) this.sel = pick.find((i) => i >= this.top) ?? this.sel;
      else if (this.sel >= this.top + room) this.sel = [...pick].reverse().find((i) => i < this.top + room) ?? this.sel;
      cx.notify();
    };
    const row = (r, i) => {
      if (r.kind === "head") return h_flex().id(`h-${i}`).h(ROW).px(8).items_end().pb(4).child(div().text_size(10.5).font_weight(600).text_color(C.overlay1).child(r.label));
      const at = i === this.sel;
      const isOpen = r.kind === "note" && r.note.rel === cur;
      const base = h_flex().id(`r-${i}`).h(ROW).pl(8 + r.depth * 14).pr(8).gap(7).items_center().rounded(8).cursor_pointer()
        .bg(isOpen ? C.surface0 : T)
        .border_1().border_color(at && active ? `${C.mauve}80` : T)
        .hover((s) => s.bg(C.hover))
        .on_click((_e, cx) => { this.sel = i; this.activate(r); cx.notify(); });
      if (r.kind === "dir") return base
        .child(svg(ICON(r.open ? "chevron-down" : "chevron-right")).size(11).flex_none().text_color(C.overlay1))
        .child(svg(ICON(r.open ? "folder-open" : "folder")).size(13).flex_none().text_color(v?.color ?? C.blue))
        .child(div().flex_1().truncate().text_color(C.subtext1).font_weight(500).child(r.name));
      return base
        .child(svg(ICON(r.recent ? "clock" : "note")).size(13).flex_none().text_color(isOpen ? C.mauve : C.overlay1))
        .child(div().flex_1().truncate().text_color(isOpen ? C.text : C.subtext0).when(isOpen, (el) => el.font_weight(600)).child(r.note.name))
        .when(Boolean(r.recent), (el) => el.child(div().flex_none().text_size(10.5).text_color(C.overlay0).child(ago(r.note.mtime))));
    };
    return v_flex().id("browser").size_full().bg(C.mantle).text_size(12.5).text_color(C.text)
      .on_size_change((size, cx) => { if (Math.abs(size.height - this.height) > 1) { this.height = size.height; cx.notify(); } })
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.browserKey(e, cx, rows))
      .on_scroll_wheel(wheel)
      .child(h_flex().h(36).px(16).gap(8).items_center().flex_none()
        .child(svg(ICON("book")).size(14).text_color(v?.color ?? C.mauve))
        .child(div().flex_1().truncate().font_weight(700).text_size(13).child(v?.name ?? "No vault"))
        .child(div().text_size(10.5).text_color(C.overlay1).child(this.notes.length ? `${this.notes.length} notes` : "")))
      .child(v_flex().flex_1().min_h(0).px(8).overflow_hidden().children(rows.slice(this.top, this.top + room).map((r, j) => row(r, this.top + j))))
      .child(h_flex().flex_none().flex_wrap().mx(6).mb(6).px(10).py(7).gap_x(12).gap_y(5).rounded(9).bg(C.surface0).text_size(10.5)
        .when(active, (el) => el.child(hint("j/k", "move")).child(hint("l/↵", "open")).child(hint("h", "close / up")).child(hint("z", "close all")).child(hint("Z", "fold tree")))
        .when(!active, (el) => el.child(hint("⌃h", "focus", false)).child(div().text_color(C.overlay0).child("or click"))));
  }

  // ---- note view ----
  loadNote(cx, v, rel) {
    const key = `${v.path}/${rel}`;
    if (this.noteKey === key && this.noteText != null) return;
    if (this.noteKey !== key) { this.scroll = 0; this.history = [...(this.history ?? []), this.noteKey].filter(Boolean).slice(-30); }
    this.noteKey = key;
    this.noteText = null;
    cx.spawn(async (cx) => {
      let text;
      try { text = (await readTextFile(key)) ?? "*This note is empty.*"; } catch (e) { text = `*Couldn't read this note: ${e}*`; }
      if (this.noteKey !== key) return; // moved on meanwhile
      this.noteText = text;
      cx.notify();
    });
  }

  follow(url) {
    const v = this.vault();
    if (!v) return;
    if (url.startsWith(LINK_HOST)) {
      const n = resolveLink(decodeURIComponent(url.slice(LINK_HOST.length)), this.notes);
      if (n) setOpenNote(v, n.rel);
    } else if (/^(https?|mailto|obsidian):/i.test(url)) open(url);
  }

  scrollBy(dy) {
    const max = Math.max(0, (this.contentH ?? 0) - (this.viewH ?? 0));
    this.scroll = Math.max(0, Math.min(max, this.scroll + dy));
  }

  // Backspace / ctrl-o: the previous note of this vault (others' entries are dropped).
  back(v) {
    while (this.history?.length) {
      const prev = this.history.pop();
      if (!prev.startsWith(`${v.path}/`)) continue;
      this.noteKey = null; // so loadNote doesn't push the note we're leaving
      setOpenNote(v, prev.slice(v.path.length + 1));
      return;
    }
  }

  noteKey_(e, cx) {
    const k = e.keystroke;
    const v = this.vault();
    const page = Math.max(120, (this.viewH ?? 400) - 80);
    const done = () => { cx.stop_propagation(); cx.notify(); };
    if (k === "j" || k === "down") { this.scrollBy(48); return done(); }
    if (k === "k" || k === "up") { this.scrollBy(-48); return done(); }
    if (k === "d" || k === "ctrl-d") { this.scrollBy(page / 2); return done(); }
    if (k === "u" || k === "ctrl-u") { this.scrollBy(-page / 2); return done(); }
    if (k === "g") { this.scroll = 0; return done(); }
    if (k === "shift-g" || e.key_char === "G") { this.scrollBy(1e9); return done(); }
    if ((k === "shift-o" || e.key_char === "O") && v) { const rel = openNote(v); if (rel) open(obsidianUri(v, rel)); return done(); }
    if ((k === "backspace" || k === "ctrl-o") && v) { this.back(v); return done(); }
    if ((k === "shift-s" || e.key_char === "S") && v) { run("dx-vault.focus-part:sessions"); return done(); }
    if (k === "a" && v) { const rel = openNote(v); if (rel) askAbout(v, rel); return done(); }
    if (k === "e" && v) { const rel = openNote(v); if (rel) run(`dx-vault.edit:${encodeURIComponent(`${v.path}/${rel}`)}`); return done(); }
    if (k === "c") { run("dx-vault.scratch:code"); return done(); }
    if (k === "`" || e.key_char === "`") { run("dx-vault.scratch:shell"); return done(); }
    if (k === "ctrl-h") { run("dx-nav.edge:left@note"); return done(); }
    if (k === "ctrl-l" || k === "escape") { run("dx-nav.edge:right@note"); return done(); }
  }

  renderNote(cx) {
    const v = this.vault();
    const rel = v ? openNote(v) : null;
    const active = this.handle.is_focused();
    const frame = v_flex().id("note").size_full().bg(C.base).rounded(9).border_1().border_color(active ? `${C.mauve}59` : C.base).text_color(C.text) // base, not mantle: no seam under the joined vault tab
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.noteKey_(e, cx));
    if (!v) return frame.child(div().p(20).text_color(C.overlay1).child("Open a vault from the sidebar."));
    if (!rel) return frame.child(div().p(20).text_color(C.overlay1).child(this.notes.length ? "Pick a note on the left." : "Loading notes…"));
    this.loadNote(cx, v, rel);
    const meta = this.notes.find((n) => n.rel === rel);
    const crumbs = rel.split("/").slice(0, -1);
    const fm = this.noteText != null ? parsed(this, this.noteText).props : null;
    const content = v_flex().id("note-content").gap(14).px(28).pt(18).pb(28).mt(-this.scroll)
      .on_size_change((size, cx) => { if (Math.abs(size.height - (this.contentH ?? 0)) > 1) { this.contentH = size.height; cx.notify(); } })
      .child(v_flex().gap(6)
        .when(crumbs.length > 0, (el) => el.child(div().text_size(11).text_color(C.overlay1).child(crumbs.join(" › "))))
        .child(div().text_size(22).font_weight(700).text_color(C.text).child(meta?.name ?? noteName(rel)))
        .when(Boolean(meta), (el) => el.child(div().text_size(11).text_color(C.overlay0).child(`edited ${ago(meta.mtime)}`))))
      .when(Boolean(fm?.length), (el) => el.child(h_flex().flex_wrap().gap(6).children(fm.slice(0, 12).map(([k2, val], i) =>
        h_flex().id(`fm-${i}`).h(22).px(8).gap(6).items_center().rounded(11).bg(C.surface0).text_size(11)
          .child(div().text_color(C.overlay1).child(k2)).child(div().max_w(220).truncate().text_color(C.subtext1).child(val))))))
      .child(this.noteText == null
        ? div().text_color(C.overlay1).child("Loading…")
        : renderBody(this, cx, v, rel, this.noteText));
    const more = (this.contentH ?? 0) - (this.viewH ?? 0) - this.scroll > 4;
    return frame
      .child(v_flex().id("note-view").flex_1().min_h(0).overflow_hidden().relative()
        .on_size_change((size, cx) => { if (Math.abs(size.height - (this.viewH ?? 0)) > 1 || Math.abs(size.width - (this.viewW ?? 0)) > 1) { this.viewH = size.height; this.viewW = size.width; cx.notify(); } })
        .on_scroll_wheel((e, cx) => { this.scrollBy(-(e.delta_lines ? e.delta_lines.y * 40 : e.delta.y)); cx.notify(); })
        .child(content)
        .when(more, (el) => el.child(div().absolute().bottom(8).right(10).h(20).px(8).rounded(10).bg(C.surface1).text_size(10.5).text_color(C.subtext1).flex().items_center().child("j ↓ more"))))
      .child(h_flex().flex_none().h(34).px(14).gap(14).items_center().border_t(1).border_color(C.mantle).text_size(10.5)
        .child(hint("j/k", "scroll", active)).child(hint("e", "edit in nvim", active)).child(hint("c", "code", active)).child(hint("`", "shell", active)).child(hint("a", "ask agent", active)).child(hint("S", "sessions", active)).child(hint("⌫", "back", active)).child(hint("O", "Obsidian", active))
        .child(div().flex_1())
        .child(div().text_color(C.overlay0).child(rel)));
  }
}
