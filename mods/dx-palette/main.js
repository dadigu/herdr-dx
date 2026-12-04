// Command palette: one fuzzy search over everything in this setup: prefix
// actions, spaces, tabs, agents, pull requests, notifications, agenda events,
// vault notes and layouts. Opened as a popup (mod.json overlay) with
// ⌃␣ space or ⌘⇧P.
//
// Data comes from the other mods (shared "dx-prs.index", "dx-inbox.index",
// "dx-agenda.events") plus live Herdr state; actions go back through their
// commands (dx-statusline.exec, dx-prs.preview, dx-vault.note, …).
// Keys: type to filter · ↑/↓ or ctrl-n/ctrl-p move · ↵ run · esc close.
//
// Talks to (see AGENTS.md › Contracts): reads shared dx-prs.index, dx-inbox.index,
// dx-agenda.events, layout, and dx-statusline.keymap; runs dx-statusline.exec:<json>,
// dx-prs.preview:<id>, dx-vault.open:<name>, dx-vault.note:<vault>|<rel>.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { spaces, agents, layouts, run, exec, shared, props, closeOverlay, readTextFile, appHome, home } from "herdr";
import { C, T, isVaultFolder, vaultOf, LAYOUT, obsidianConfig, openPath, openUrl, isMac } from "./kit.js";

// kind -> [label, icon path, colour] (a function: colours follow a theme switch live)
const KIND = () => ({
  action: ["Action", "mods/dx-palette/action.svg", C.mauve],
  space: ["Space", "mods/dx-palette/space.svg", C.green],
  tab: ["Tab", "mods/dx-palette/tab.svg", C.blue],
  agent: ["Agent", "mods/dx-palette/agent.svg", C.peach],
  pr: ["PR", "mods/dx-prs/pr.svg", C.green],
  inbox: ["Inbox", "mods/dx-inbox/bell.svg", C.yellow],
  event: ["Agenda", "mods/dx-agenda/calendar.svg", C.sky],
  note: ["Note", "mods/dx-vault/note.svg", C.lavender],
  layout: ["Layout", "mods/dx-palette/layout.svg", C.teal],
});
const KINDS = Object.keys(KIND());
const KIND_LABEL = Object.fromEntries(Object.entries(KIND()).map(([k, v]) => [k, v[0]]));
const ROW = 46, VISIBLE = 8, MAX = 60;

// Fuzzy score: every query char in order; bonus for word starts and runs.
function score(q, text) {
  if (!q) return 1;
  const t = text.toLowerCase();
  let ti = 0, s = 0, run = 0;
  for (const ch of q) {
    const i = t.indexOf(ch, ti);
    if (i < 0) return 0;
    const start = i === 0 || /[\s/\-_.·:#]/.test(t[i - 1]);
    run = i === ti ? run + 1 : 0;
    s += 1 + (start ? 3 : 0) + run * 2 - Math.min(3, (i - ti) * 0.1);
    ti = i + 1;
  }
  return s + (t.startsWith(q) ? 10 : 0) + (t.includes(q) ? 6 : 0);
}

const time = (ms) => new Date(ms).toTimeString().slice(0, 5);
const statusline = (action) => run(`dx-statusline.exec:${encodeURIComponent(JSON.stringify(action))}`);

export default class Palette extends View {
  init(_props, cx) {
    this.query = "";
    this.sel = 0;
    this.groups = [];
    this.notes = [];
    this.input = InputState.new({ placeholder: "Search actions, spaces, PRs, notes, meetings…" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.sel = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.runSelected(cx));
    this.input.focus();
    cx.timer.after(200, () => this.input.focus());
    cx.spawn(async (cx) => {
      // The statusline's merged map (defaults + dx.toml); the defaults if it hasn't published yet.
      this.groups = shared("dx-statusline.keymap") ?? [];
      if (!this.groups.length) try { this.groups = JSON.parse((await readTextFile(`${appHome()}/mods/dx-statusline/keymap.json`)) ?? "{}").groups ?? []; } catch {}
      cx.notify();
      // Vault notes (all vaults), indexed once per open.
      try {
        // dx-vault's list (honours dx.toml [vaults] hide); Obsidian's own until it has published one.
        const roots = shared("dx-vault.roots") ?? Object.values((await obsidianConfig())?.vaults ?? {}).map((v) => ({ path: v.path.replace(/\/+$/, ""), name: v.path.replace(/\/+$/, "").split("/").pop() }));
        const script = 'cd "$1" && find . \\( -name .obsidian -o -name .trash -o -name .git \\) -prune -o -type f -name "*.md" -print';
        for (const v of roots) {
          const name = v.name;
          const r = await exec("sh", ["-c", script, "sh", v.path]);
          for (const line of r.stdout.split("\n").filter(Boolean)) {
            const rel = line.replace(/^\.\//, "");
            this.notes.push({ vault: name, rel, title: rel.split("/").pop().replace(/\.md$/, "") });
          }
        }
      } catch {}
      cx.notify();
    });
  }

  // Not close(): that name is the View lifecycle hook.
  dismiss() { closeOverlay(props().overlay); }

  // Prefix actions + vault notes: the big, slow-changing part, rebuilt only
  // when the key map, the note index or the code/vault mode change.
  staticItems() {
    const here = shared("layout") === LAYOUT.vault ? "vault" : "code";
    const key = [this.groups, this.notes.length, here];
    if (this.staticCache && key.every((v, i) => v === this.staticCache.key[i])) return this.staticCache.items;
    const out = [];
    // Prefix leaves, with their key path, filtered like the statusline does:
    // entries with "in" only in that mode, "vaultLabel" in vault mode.
    // Sub-layer actions are named by their top layer: "tabs › create".
    const walk = (entries, path, group, layer) => {
      for (const e of entries) {
        if (e.in && e.in !== here) continue;
        const label = here === "vault" && e.vaultLabel ? e.vaultLabel : e.label;
        const keys = [...path, e.key];
        if (e.keys) walk(e.keys, keys, group, layer ?? String(label).replace(/^\+/, ""));
        else if (e.do !== undefined) out.push({ kind: "action", title: layer ? `${layer} › ${label}` : label, sub: group, keys: ["⌃␣", ...keys.map(fmtKey)].join(" "), act: () => statusline(e.do) });
      }
    };
    for (const g of this.groups) walk(g.keys ?? [], [], g.name, null);
    for (const n of this.notes) out.push({ kind: "note", title: n.title, sub: `${n.vault} · ${n.rel}`, act: () => run(`dx-vault.note:${n.vault}|${n.rel}`) });
    this.staticCache = { key, items: out };
    return out;
  }

  // Everything, as { kind, title, sub, keys?, color?, act }. The live part
  // (spaces, agents, PRs, inbox, agenda, layouts) is small; the item list is
  // reused while none of it changes.
  items() {
    const sources = [spaces(), agents(), shared("dx-prs.index"), shared("dx-inbox.index"), shared("dx-agenda.events"), layouts(), shared("layout")];
    const sig = JSON.stringify(sources);
    const stat = this.staticItems();
    if (this.itemCache?.sig === sig && this.itemCache.stat === stat) return this.itemCache.items;
    const [sp, ags, prs, inbox, events, lays, curLayout] = sources;
    const actions = stat.filter((x) => x.kind === "action"), notes = stat.filter((x) => x.kind === "note");
    const out = [...actions];
    for (const s of sp) {
      const vault = isVaultFolder(s.folder);
      out.push({ kind: "space", title: s.name, sub: vault ? "vault" : s.branch ?? (s.folder ?? "").replace(home(), "~"), act: () => (vault ? run(`dx-vault.open:${vaultOf(s.folder)?.name ?? s.name}`) : run("space.select", { id: s.id })) });
      if (s.active) for (const t of s.tabs ?? []) out.push({ kind: "tab", title: t.name, sub: `${s.name} · tab ${t.index}`, act: () => run("tab.select", { id: t.id }) });
    }
    for (const a of ags) {
      const status = { working: "working", blocked: "needs you", done: "done", idle: "idle" }[a.status] ?? a.status;
      out.push({ kind: "agent", title: `${a.program?.name ?? "agent"} · ${a.space_name}`, sub: `${status}${a.title ? ` · ${a.title}` : ""}`, color: a.status === "blocked" ? C.red : undefined, urgent: a.status === "blocked", act: () => run("agent.focus", { terminal: a.address }) });
    }
    for (const p of prs ?? []) out.push({ kind: "pr", title: p.title, sub: `${p.repo}#${p.number} · ${p.state}`, color: p.color, urgent: p.urgent ?? (p.state === "Your review"), act: () => run(`dx-prs.preview:${p.id}`) });
    for (const n of inbox ?? []) out.push({ kind: "inbox", title: n.title, sub: `${n.where} · ${n.label}`, dim: !n.unseen, act: () => openUrl(n.url) });
    for (const e of events ?? []) {
      const soon = !e.allDay && e.start - Date.now() < 15 * 60000 && e.end > Date.now();
      out.push({ kind: "event", title: e.title, sub: `${e.allDay ? "all day" : `${time(e.start)}–${time(e.end)}`} · ${e.calendar}${e.call ? " · join" : ""}`, color: e.color, urgent: soon, act: () => (e.call ? openUrl(e.call) : isMac() && openPath("/System/Applications/Calendar.app")) });
    }
    out.push(...notes);
    for (const l of lays) out.push({ kind: "layout", title: l, sub: curLayout === l ? "current" : "switch layout", act: () => run("layout.switch", { name: l }) });
    this.itemCache = { sig, stat, items: out };
    return out;
  }

  // Memoized per query and item list (render and ↵ both ask).
  results() {
    const items = this.items();
    if (this.resultCache?.query === this.query && this.resultCache.items === items) return this.resultCache.res;
    const res = this.compute(items);
    this.resultCache = { query: this.query, items, res };
    return res;
  }

  compute(items) {
    const q = this.query.trim().toLowerCase();
    // A leading "kind:" narrows: "pr: login", "note: standup".
    const m = /^(\w+):\s*(.*)$/.exec(q);
    const kinds = KINDS.filter((k) => m && (k.startsWith(m[1]) || KIND_LABEL[k].toLowerCase().startsWith(m[1])));
    const query = kinds.length ? m[2] : q;
    let list = items.filter((x) => !kinds.length || kinds.includes(x.kind));
    if (!query) {
      // Nothing typed: what's urgent first, then actions and spaces.
      const order = { agent: 1, pr: 2, event: 3, space: 4, action: 5 };
      return list.filter((x) => x.urgent || x.kind === "space" || x.kind === "action" || kinds.length)
        .sort((a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) || (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
        .slice(0, MAX);
    }
    return list.map((x) => ({ x, s: Math.max(score(query, x.title), score(query, `${x.title} ${x.sub ?? ""}`) * 0.6) + (x.urgent ? 2 : 0) }))
      .filter((r) => r.s > 0).sort((a, b) => b.s - a.s).slice(0, MAX).map((r) => r.x);
  }

  runSelected() {
    const r = this.results()[this.sel];
    if (!r) return;
    this.dismiss();
    r.act();
  }

  render(_cx) {
    const res = this.results();
    this.sel = Math.max(0, Math.min(this.sel, res.length - 1));
    this.top = this.top ?? 0;
    if (this.sel < this.top) this.top = this.sel;
    if (this.sel >= this.top + VISIBLE) this.top = this.sel - VISIBLE + 1;
    this.top = Math.max(0, Math.min(this.top, Math.max(0, res.length - VISIBLE)));
    const empty = !this.query.trim();
    const kind = KIND();
    const row = (r, i) => {
      const [label, icon, kc] = kind[r.kind];
      const on = i === this.sel;
      const tint = r.color ?? kc;
      return h_flex().id(`pal-${i}`).h(ROW - 4).my(2).flex_none().pl(8).pr(12).gap(12).items_center().rounded(10).cursor_pointer()
        .bg(on ? C.surface0 : T)
        .hover((s) => s.bg(`${C.surface0}88`))
        .on_click((_e, cx) => { this.sel = i; this.runSelected(cx); })
        // Selection marker: a short mauve bar on the left edge.
        .child(div().flex_none().w(3).h(18).rounded(2).bg(on ? C.mauve : T))
        .child(div().flex_none().size(30).rounded(9).bg(`${tint}${on ? "33" : "1f"}`).flex().items_center().justify_center()
          .child(svg(icon).size(14).text_color(tint)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(6).items_center().min_w(0)
            .child(div().min_w(0).truncate().text_size(13).font_weight(on ? 600 : 500).text_color(r.dim ? C.subtext0 : C.text).child(r.title || "(untitled)"))
            .when(Boolean(r.urgent), (el) => el.child(div().flex_none().size(6).rounded(3).bg(C.red).loop("opacity", { from: 0.4, to: 1, period: 1000 }))))
          .when(Boolean(r.sub), (el) => el.child(div().truncate().text_size(11).text_color(C.overlay1).child(r.sub))))
        .when(Boolean(r.keys), (el) => el.child(h_flex().flex_none().gap(3).children(r.keys.split(" ").map((k, n) =>
          div().id(`k-${i}-${n}`).h(18).min_w(18).px(5).rounded(5).bg(on ? C.surface1 : C.base).text_size(10.5).font_weight(700).text_color(C.subtext1).flex().items_center().justify_center().child(k)))))
        .child(div().flex_none().h(18).px(7).rounded(9).bg(`${kc}1a`).text_size(10).font_weight(600).text_color(kc).flex().items_center().child(label));
    };
    const key = (k, label) => h_flex().gap(5).items_center().child(div().h(16).px(5).rounded(4).bg(C.base).text_size(10).font_weight(700).text_color(C.mauve).flex().items_center().child(k)).child(div().child(label));
    return v_flex().id("palette").size_full().bg(C.mantle).text_color(C.text)
      .on_key_down((e, cx) => {
        const k = e.keystroke;
        if (k === "escape") { this.dismiss(); cx.stop_propagation(); return; }
        if (k === "down" || k === "ctrl-n" || k === "ctrl-j") { this.sel = Math.min(res.length - 1, this.sel + 1); cx.stop_propagation(); cx.notify(); }
        else if (k === "up" || k === "ctrl-p" || k === "ctrl-k") { this.sel = Math.max(0, this.sel - 1); cx.stop_propagation(); cx.notify(); }
      })
      // Search field: big, borderless, on its own band.
      .child(h_flex().flex_none().h(58).px(20).gap(12).items_center().border_b(1).border_color(C.surface0)
        .child(svg("mods/dx-palette/search.svg").size(17).flex_none().text_color(C.mauve))
        .child(Input.new(this.input).flex_1().h_full().text_size(15).text_color(C.text))
        .when(Boolean(this.query), (el) => el.child(div().flex_none().text_size(11).text_color(C.overlay1).child(`${res.length}${res.length === MAX ? "+" : ""}`))))
      .child(div().flex_none().px(20).pt(10).pb(4).text_size(10.5).font_weight(600).text_color(C.overlay1).child(empty ? "SUGGESTED" : "RESULTS"))
      .child(v_flex().id("pal-list").flex_none().h(VISIBLE * ROW).px(8).overflow_hidden()
        .when(res.length === 0, (el) => el.child(div().p(14).text_size(12.5).text_color(C.overlay0).child("Nothing matches.")))
        .children(res.slice(this.top, this.top + VISIBLE).map((r, j) => row(r, this.top + j))))
      .child(div().flex_1())
      .child(h_flex().flex_none().h(40).px(20).gap(16).items_center().border_t(1).border_color(C.surface0).text_size(11).text_color(C.overlay1)
        .child(key("↑↓", "move")).child(key("↵", "run")).child(key("esc", "close"))
        .child(div().flex_1())
        .child(h_flex().gap(5).items_center().child(div().text_color(C.overlay0).child("narrow with")).child(div().font_weight(600).text_color(C.subtext0).child("pr:  note:  space:  action:"))));
  }
}

// "shift-x" -> "X", "shift-/" -> "?", "shift-3" -> "⇧3", "enter" -> "↵".
// Same as statusline's fmtKey (as the which-key list shows them).
const SHIFTED = { "/": "?", ".": ">", ",": "<", ";": ":", "'": "\"", "[": "{", "]": "}", "-": "_", "=": "+", "`": "~", "\\": "|" };
function fmtKey(k) {
  const m = /^shift-(.+)$/.exec(k);
  const named = { enter: "↵", space: "␣", tab: "⇥", escape: "esc", backspace: "⌫", left: "←", right: "→", up: "↑", down: "↓" };
  if (m) {
    const b = m[1];
    if (/^[a-z]$/.test(b)) return b.toUpperCase();
    if (SHIFTED[b]) return SHIFTED[b];
    return `⇧${named[b] ?? b}`;
  }
  return named[k] ?? k;
}
