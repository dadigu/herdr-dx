// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// A viewed done agent stays in Done until left.

// Talks to: reads+writes shared "agents.sort"; via the kit, "sidebar.width";
// runs pane.focus / terminal.pin / terminal.peek; setAgentOrder; opens its own
// sort popup (props.sortMenu). See AGENTS.md › Contracts.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, exec, readTextFile, home, window } from "herdr";
import { C, pulse, paneIcon, narrow, toggleSidebar, isVaultFolder } from "./kit.js";

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks. (From shipped agents 0.1.17.)
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Pixel critter per agent type (sprites/<kind>-<state>.svg, multi-colour so drawn as image).
// Codex is its own critter: a little robot whose visor shows its state (>_ / ! / ✓).
// Catppuccin colour names, looked up in C when drawn (themes apply live).
const KIND_COLOR = { claude: "peach", codex: "sapphire", gemini: "blue", opencode: "green", pi: "yellow", agent: "mauve" };
function kindOf(a) {
  const k = `${a.app ?? ""} ${a.program?.key ?? ""} ${a.program?.name ?? ""}`.toLowerCase();
  for (const name of ["claude", "codex", "gemini", "opencode"]) if (k.includes(name)) return name;
  if (/\bpi\b/.test(k)) return "pi";
  return "agent";
}
// Accessories that vanish on Codex's blue body / black visor get recoloured copies (acc/codex-<acc>.svg).
const CODEX_ACC = new Set(["cap", "headphones", "shades"]);
const accPath = (kind, acc) => `mods/dx-agents/sprites/acc/${kind === "codex" && CODEX_ACC.has(acc) ? `codex-${acc}` : acc}.svg`;

// Claude Code subagents (its Task/Agent tool) have no terminal, so Herdr doesn't
// list them. Each agent's session comes from the status line hand-off
// (~/.cache/herdr-claude/<terminal>.json, extras/claude-statusline.sh); next to
// the session's transcript, subagents/agent-<id>.meta.json says what each one is
// and gets "finished" when it's done. A transcript untouched for 30 minutes
// counts as gone (a crashed or killed session never says finished).
// Args: "<terminal>\t<subagents dir>"; prints "<terminal>\t<id>\t<meta json>".
const HELPERS_SH = `for a; do t=\${a%%"	"*}; d=\${a#*"	"}; [ -d "$d" ] || continue
  find "$d" -maxdepth 1 -name 'agent-*.jsonl' -mmin -30 2>/dev/null | while IFS= read -r f; do
    m=\${f%.jsonl}.meta.json; [ -f "$m" ] || continue
    id=\${f##*/agent-}; printf '%s\t%s\t%s\n' "$t" "\${id%.jsonl}" "$(tr -d '\n' < "$m")"
  done
done`;
// "general-purpose" says nothing; other types ("Explore", "Plan", a plugin's "x:reviewer") do.
const helperType = (h) => (h.type && h.type !== "general-purpose" ? h.type.split(":").pop() : "");

// Personas: each open agent gets its own (no two alike), picked from its
// terminal address so it stays the same while the terminal lives.
// acc: accessory sprite (sprites/acc/<acc>.svg, "propeller" spins),
// hop: working hop period (ms, lower = more energetic), think: thinking bubble frames.
const PERSONAS = [
  { name: "Pip", acc: "propeller", hop: 380, think: ["!", "?", "!?", "✷"], line: "Pip: zooms around, half the ideas are good" },
  { name: "Mochi", acc: "beanie", hop: 600, think: ["·", "··", "···", "☕"], line: "Mochi: cosy, careful, runs on coffee" },
  { name: "Sir Byte", acc: "tophat", hop: 640, think: ["✎", "✎·", "✎··", "⁂"], line: "Sir Byte: writes everything down, twice" },
  { name: "Ziggy", acc: "shades", hop: 420, think: ["♪", "♫", "♪♫", " "], line: "Ziggy: too cool to read the docs (reads them anyway)" },
  { name: "Queenie", acc: "crown", hop: 560, think: ["♛", "✦", "♛", "✧"], line: "Queenie: rules the repo with a firm hand" },
  { name: "Juno", acc: "headphones", hop: 480, think: ["♪", "♩", "♫", "♬"], line: "Juno: codes to lo-fi beats" },
  { name: "Daisy", acc: "flower", hop: 540, think: ["✿", "❀", "✿", "·"], line: "Daisy: optimistic about every refactor" },
  { name: "Bow", acc: "bow", hop: 500, think: ["♡", "♥", "♡", "·"], line: "Bow: leaves the code nicer than it found it" },
  { name: "Scout", acc: "cap", hop: 440, think: ["⌕", "⌕·", "⌕··", "!"], line: "Scout: greps first, asks later" },
  { name: "Woolly", acc: "scarf", hop: 620, think: ["~", "~~", "~~~", " "], line: "Woolly: slow and steady, never breaks the build" },
  { name: "Professor", acc: "monocle", hop: 660, think: ["∑", "∫", "λ", "π"], line: "Professor: has opinions about naming" },
];
function hashOf(str) { let h = 2166136261; for (const ch of str) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
// Unique personas for the agents on screen: each takes its hash's slot, or the next free one.
function assignPersonas(list) {
  const taken = new Set(), out = new Map();
  for (const a of [...list].sort((x, y) => x.address.localeCompare(y.address))) {
    let i = hashOf(a.address) % PERSONAS.length;
    for (let n = 0; n < PERSONAS.length && taken.has(i); n++) i = (i + 1) % PERSONAS.length;
    taken.add(i);
    out.set(a.address, PERSONAS[i]);
  }
  return out;
}

// What the agent says it's doing: its terminal title, minus spinner glyphs and
// anything that's just a path or the program's own name.
function activity(a) {
  const live = clean(a.title);
  if (!live || /^[~/]/.test(live) || live === a.program?.name || live.toLowerCase() === a.program?.key) return null;
  return live;
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}") ?? {}; } catch { this.changed = {}; }
    // Fun mode: pixel critters instead of icons (toggle in the header).
    this.fun = localStorage.getItem("fun") === "1";
    // The "5m" labels: a minute is their resolution; nothing to update on the
    // rail (no labels) or with no agents.
    cx.timer.every(60000, (cx) => { if (!narrow() && agents().length) cx.notify(); });
    // Running subagents per agent address, and when each was first seen.
    this.helpers = new Map();
    this.helperSeen = new Map();
    this.helperKey = "";
    const poll = (cx) => cx.spawn(async (cx) => this.pollHelpers(cx));
    poll(cx);
    cx.timer.every(3000, poll);
  }

  async pollHelpers(cx) {
    if (this.helperBusy || window()?.visible === false) return;
    const claude = agents().filter((a) => kindOf(a) === "claude" && !a.address.includes("/"));
    this.helperBusy = true;
    try {
      const dirs = [];
      for (const a of claude) {
        let path = null;
        try { path = JSON.parse((await readTextFile(`${home()}/.cache/herdr-claude/${a.address}.json`)) ?? "null")?.transcript_path; } catch {}
        if (typeof path === "string" && path.endsWith(".jsonl")) dirs.push(`${a.address}\t${path.slice(0, -6)}/subagents`);
      }
      const out = dirs.length ? (await exec("sh", ["-c", HELPERS_SH, "sh", ...dirs], { timeout: 5000 })).stdout ?? "" : "";
      const now = Date.now(), next = new Map(), seen = new Map();
      for (const line of out.split("\n")) {
        const [term, id, json] = line.split("\t");
        let meta;
        try { meta = JSON.parse(json); } catch { continue; }
        if (!id || meta.finished) continue;
        const since = this.helperSeen.get(id) ?? now;
        seen.set(id, since);
        if (!next.has(term)) next.set(term, []);
        next.get(term).push({ id, description: meta.description || "Subagent", type: meta.agentType ?? "", since });
      }
      for (const list of next.values()) list.sort((x, y) => x.since - y.since || x.id.localeCompare(y.id));
      this.helperSeen = seen;
      const key = JSON.stringify([...next].map(([k, l]) => [k, l.map((h) => h.id)]));
      if (key !== this.helperKey) { this.helperKey = key; this.helpers = next; cx.notify(); }
    } catch (e) {
      console.log(`dx-agents: subagents: ${e}`);
    } finally {
      this.helperBusy = false;
    }
  }

  toggleFun() {
    this.fun = !this.fun;
    try { localStorage.setItem("fun", this.fun ? "1" : "0"); } catch {}
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Looking at a done agent makes it idle; it stays with Done until you leave
  // it rather than drop away under you. Any other change moves it at once.
  hold(list) {
    const cur = list.find((a) => a.focused);
    const same = cur && cur.address === this.held?.address;
    // Arriving, or any change but done turning idle, sets what it was.
    if (!same || cur.status !== "idle") this.held = cur ? { address: cur.address, rank: RANK[cur.status] ?? 0 } : null;
  }

  rank(a) {
    const sawDone = a.address === this.held?.address && this.held.rank === RANK.done && a.status === "idle";
    return sawDone ? RANK.done : RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of
  // it. this.kids (parent address -> live children) is built once per render.
  tree(addr, lead = []) {
    const kids = this.kids.get(addr) ?? [];
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = paneIcon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(9)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(C.surface0))
      .hover((s) => s.bg(`${C.surface0}99`))
      // A kept sub-agent has a pane: go there. Others can only be peeked at.
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : run("terminal.peek", { terminal: k.address })))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // A running Claude subagent under its agent: tree line, a live mark (fun: a tiny
  // hopping critter of the agent's kind), what it's doing, its type and age.
  helperRow(t, a, h, i, last, now) {
    const kind = kindOf(a);
    const mark = this.fun
      ? div().relative().size(14).flex_none().child(div().absolute().left(0).top(2)
        .child(image(`mods/dx-agents/sprites/${kind}-working.svg`).w(13).h(13))
        .loop("top", { from: 3, to: 0, period: 420 + (i % 3) * 90, easing: "ease-out" }))
      : div().size(14).flex_none().flex().items_center().justify_center().child(pulse(10));
    const type = helperType(h);
    return h_flex()
      .id(`helper-${h.id}`)
      .pl(39)
      .pr(8)
      .h(24)
      .flex_none()
      .items_center()
      .text_size(12)
      .tooltip(`${h.description}${h.type ? ` (${h.type})` : ""}`)
      // Tree line: an elbow, and for all but the last a line on down to the next row.
      .child(div().relative().self_start().w(9).h(24).mr(5).flex_none()
        .child(div().absolute().left(0).top(-4).w(9).h(16).border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input))
        .when(!last, (el) => el.child(div().absolute().left(0).top(0).w(0).h(24).border_l(1.5).border_color(t.input))))
      .child(mark)
      .child(div().flex_1().min_w(0).ml(7).truncate().text_color(t.muted).child(h.description))
      .when(Boolean(type), (el) => el.child(div().flex_none().ml(6).px(5).h(15).rounded(4).bg(`${C.surface0}`).text_size(10).text_color(t.dim).flex().items_center().child(type)))
      .child(div().flex_none().ml(6).text_size(10.5).text_color(t.dim).child(duration(now - h.since)));
  }

  // "⑂ 2" on an agent's second line while it has subagents running.
  helperChip(t, n) {
    return h_flex()
      .id("helper-chip")
      .flex_none()
      .gap(3)
      .px(5)
      .h(15)
      .rounded(8)
      .items_center()
      .bg(`${t.working ?? C.mauve}22`)
      .text_color(t.working ?? C.mauve)
      .text_size(10)
      .font_semibold()
      .tooltip(this.fun ? `${n} little helper${n > 1 ? "s" : ""} at work` : `${n} subagent${n > 1 ? "s" : ""} running`)
      .child(svg("mods/dx-agents/subagents.svg").size(10).flex_none())
      .child(String(n));
  }

  // Fun mode lead: the agent's critter (type colour) wearing its persona's
  // accessory, in a 34px tile, moving by state.
  critter(a, t, helpers = 0) {
    const kind = kindOf(a);
    const st = RANK[a.status] ? a.status : "idle";
    const color = C[KIND_COLOR[kind]];
    const who = this.personas?.get(a.address) ?? PERSONAS[0];
    const body = image(`mods/dx-agents/sprites/${kind}-${st}.svg`).w(24).h(24);
    const acc = who.acc === "propeller"
      ? div().absolute().left(0).top(0).size(24)
        .child(image(accPath(kind, "cap")).w(24).h(24))
        .child(div().absolute().left(6).top(-5).child(svg("mods/dx-agents/sprites/acc/propeller.svg").size(12).text_color(C.yellow).when(st !== "idle", (el) => el.spin(st === "working" ? 260 : 600))))
      : div().absolute().left(0).top(0).child(image(accPath(kind, who.acc)).w(24).h(24));
    // The body and accessory move together.
    let sprite = div().absolute().left(5).top(6).size(24).child(body).child(acc);
    const bubbles = [];
    if (st === "working") {
      sprite = sprite.loop("top", { from: 7, to: 2, period: who.hop, easing: "ease-out" });
      bubbles.push(div().text_color(color).frames(who.think, Math.round(who.hop / 1.6)));
    } else if (st === "blocked") {
      // Jumps and shakes: look at me!
      sprite = sprite.loop("top", { from: 8, to: 0, period: 340, easing: "ease-out" }).loop("left", { from: 3, to: 7, period: 140 });
      bubbles.push(div().text_color(t.blocked).font_bold().child("!").loop("opacity", { from: 0.3, to: 1, period: 450 }));
    } else if (st === "done") {
      // A happy bob and confetti in every colour.
      sprite = sprite.loop("top", { from: 6, to: 4, period: 900, easing: "ease-in-out" });
      [C.pink, C.yellow, C.blue].forEach((c, n) => { bubbles.push(div().text_color(c).frames(["✦", "·", "✧", " ", "✶", "·"].slice(n).concat(["✦", "·"].slice(0, n)), 220 + n * 70)); });
    } else {
      // Sinks a little and snoozes. Static: an animation here would repaint the
      // window forever while any agent is idle.
      sprite = sprite.top(7).opacity(0.7);
      bubbles.push(div().text_color(t.dim).child("zZ"));
    }
    // Its subagents tag along: up to three tiny copies hopping at its feet.
    const babies = Math.min(helpers, 3);
    return div().id(`critter-${a.address}`).relative().size(34).flex_none().rounded(10).bg(`${color}1f`).tooltip(who.line)
      .child(sprite)
      .when(babies > 0, (el) => el.child(h_flex().absolute().right(-5).bottom(-4).gap(0)
        .children(Array.from({ length: babies }, (_, n) => div().relative().w(9).h(11)
          .child(div().absolute().left(0).top(2).child(image(`mods/dx-agents/sprites/${kind}-working.svg`).w(9).h(9))
            .loop("top", { from: 2, to: 0, period: 360 + n * 110, easing: "ease-out" }))))))
      .child(h_flex().absolute().right(-4).top(-6).gap(1).text_size(10).font_bold().children(bubbles));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return pulse(12, false).mx(1);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(9).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(_cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    // Vault agents show on their vault (VAULTS section / vault bar), not here.
    const vaultSpaces = new Set(spaces().filter((s) => isVaultFolder(s.folder)).map((s) => s.id));
    let list = agents().filter((a) => !vaultSpaces.has(a.space));
    this.personas = assignPersonas(list);
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    this.kids = new Map();
    for (const k of terminals()) {
      if (!k.parent || k.state !== "live") continue;
      if (!this.kids.has(k.parent)) this.kids.set(k.parent, []);
      this.kids.get(k.parent).push(k);
    }
    const subsOf = new Map(); // address -> its tree, read once per render
    const subs = (addr) => { if (!subsOf.has(addr)) subsOf.set(addr, this.tree(addr)); return subsOf.get(addr); };
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    this.hold(list);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => subs(a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, this.listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...subs(a.address).map((s) => kidRank(s.t)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const helpersOf = (a) => this.helpers.get(a.address) ?? [];
    const withKids = (a, i) => {
      const kids = collapsed ? [] : subs(a.address);
      const hs = collapsed ? [] : helpersOf(a);
      const r = row(a, i, kids, hs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...kids.map((s) => this.subRow(t, s, shown, byPriority)), ...hs.map((h, n) => this.helperRow(t, a, h, n, n === hs.length - 1, now))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs, hs = []) => {
      const sts = [...subs.map((s) => kidStatus(s.t, this.listed)), ...hs.map(() => "working")];
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(sts.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    // Two agents in one tab: each goes by its own title, not the tab's.
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = [], hs = []) => {
      const folds = subs.length + hs.length > 0;
      const pic = paneIcon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      // Two lines: name + time/status, then what it's doing (or where it is).
      const doing = activity(a);
      const sub0 = doing ?? (full && more ? more : a.program?.name ?? "");
      const who = this.fun ? this.personas?.get(a.address) : null;
      const sub = who ? `${who.name} · ${sub0}` : sub0;
      const lead = this.fun ? this.critter(a, t, hs.length) : div().id(`agent-fold-${a.address}`).size(28).flex_none().rounded(8).bg(C.surface0).flex().items_center().justify_center()
        .when(folds, el => el.on_click((_e, cx) => {
          cx.stop_propagation();
          this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
          cx.notify();
        })).when(Boolean(pic), el => el.child(pic));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(this.fun ? 50 : 44)
        .flex_none()
        .rounded(9)
        .items_center()
        .gap(10)
        .when(a.focused, (el) => el.bg(C.surface0))
        .cursor_pointer()
        .hover((s) => s.bg(`${C.surface0}99`))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .child(lead)
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(idle ? t.muted : t.foreground).when(a.focused, el => el.font_semibold()).child(name))
            .when(Boolean(machine), el => el.child(div().flex_none().text_size(10).text_color(t.dim).child(machine)))
            .when(folds, el => el.child(fold(a, subs, hs)))
            .when(this.hovered === a.address, el => el.child(pin))
            .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(duration(now - when))))
            .child(this.status(t, a, byPriority && !isPinned)))
          .child(h_flex().min_w(0).gap(6).items_center()
            .when(hs.length > 0, (el) => el.child(this.helperChip(t, hs.length)))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(sub || " "))));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_semibold()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    // Sits on the bottom of its block, next to Vaults: the heading and rows
    // grow upward as agents arrive, leaving the free space above.
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .pb(10)
      .child(div().id("ag-top-space").flex_1().min_h(0))
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .gap(10)
            .child(div().flex_1().text_size(10.5).font_semibold().text_color(C.overlay1).child("AGENTS"))
            .child(
              div()
                .id("ag-fun")
                .text_color(this.fun ? C.mauve : t.dim)
                .hover((s) => s.text_color(t.foreground))
                .tooltip(this.fun ? "Clean mode" : "Fun mode")
                .on_click((_e, cx) => { this.toggleFun(); cx.notify(); })
                .child(svg("mods/dx-agents/sparkles.svg").size(14)),
            )
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "dx-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      // The list is as tall as its rows (measured), shrinking and scrolling when they don't fit.
      .child(v_flex().id("ag-list").min_h(0).when(this.rowsH != null, (el) => el.h(this.rowsH))
        .px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always")
        .child(v_flex().id("ag-rows").flex_none().w_full()
          .on_size_change(({ height }, cx) => { if (height !== this.rowsH) { this.rowsH = height; cx.notify(); } })
          .children(rows)))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
