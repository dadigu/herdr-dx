// The dx suite's status bar with a tmux/herdr-TUI style prefix mode.
//
// keys.json binds `ctrl-space` to `dx-statusline.prefix`. That arms prefix mode:
// this copy takes the keyboard, the bar turns peach and shows the prefix hints,
// and the next key runs its action from keymap.json, then the keyboard goes
// back to the pane that had it. Esc (or ctrl-space again) cancels.
// If no key comes within WHICHKEY_MS, a which-key list floats in at the
// bottom right (a floating block in the layout); it never takes the keyboard.
//
// Normal mode: folder + git, the focused Claude session, and a few common
// hints on the right.
//
// Talks to (see AGENTS.md › Contracts): produces shared dx-statusline.{prefix,whichkey,
// path,copy,resizing,sidesizes}, dx.colors, dx.theme, dx-scratch, dx.zen.back,
// dx-vault.back; reads layout, dx-vault.focused, dx-vault.back, dx-agenda.next; runs
// dx-vault.{nth,focus-part}, dx-toasts.open:<n>, <mod>.focus; opens the scratch mod; handles
// dx-statusline.<cmd> (keys.json, keymap.json, palette's dx-statusline.exec:<json>).
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { CopyMode } from "./copy.js";
import { C, findNode, isVaultFolder, vaultOf, sleep, LAYOUT, setSharedIfChanged, shellArgv } from "./kit.js";
import { config, CONFIG_FILE } from "./kit-config.js";
import { spaces, agents, panes, terminals, layout, layoutOptions, focused, home, exec, appHome, writeTextFile, run, commands, readTextFile, props, shared, setShared, nextCommand, notify, openOverlay, closeOverlay, hc, checking, window } from "herdr";

// A prefix group's colour (read live, so a theme switch applies at once).
const groupColor = (name) => ({ Panes: C.blue, Layers: C.peach, Navigate: C.green, App: C.pink })[name] ?? C.text;
const WHICHKEY_MS = 700;
const MODIFIER_KEYS = new Set(["shift", "control", "ctrl", "alt", "option", "cmd", "platform", "function", "fn", "capslock"]);

// "shift-x" -> "X", "shift-/" -> "?", "shift-3" -> "⇧3", "enter" -> "↵".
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

// GPUI can spell a shifted key several ways ("shift-/", "shift-?", "?"), so
// fall back to comparing what the key types: "shift-/" and "?" both type "?".
function sameKey(key, e) {
  const typed = e.key_char;
  const bare = e.keystroke.replace(/^shift-/, "");
  if (key === bare && !/^shift-/.test(key) && !e.modifiers?.shift) return true;
  if (!typed) return false;
  return key === typed || fmtKey(key) === typed || (e.modifiers?.shift && key === `shift-${e.key}`);
}

// {"panel": "files"}: show that view of the right panel, or close the panel
// when it's already showing it (what the tab bar's Files/Changes buttons do).
// focus: also hand that view's mod the keyboard ("<mod>.focus").
function togglePanel(child, focus) {
  const root = layout();
  const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  if (!panel) return;
  if (!panel.hidden && body?.active === child) return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child });
  run("layout.show", { id: "panel" });
  const mod = findNode(root, child)?.content?.mod;
  if (focus && mod) run(`${mod}.focus`);
}

// {"panelCycle": 1 | -1}: the next/previous view of the right panel (in
// panel-body's order, wrapping), opening the panel if it's closed. Views that
// take the keyboard (Inbox, PRs) get it.
function cyclePanel(step) {
  const root = layout();
  const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  const ids = (body?.children ?? []).filter((c) => !c.hidden).map((c) => c.id);
  if (!panel || !ids.length) return;
  const at = Math.max(0, ids.indexOf(body.active));
  const next = panel.hidden ? ids[at] : ids[(at + step + ids.length) % ids.length];
  run("layout.select", { stack: "panel-body", child: next });
  run("layout.show", { id: "panel" });
  const mod = findNode(root, next)?.content?.mod;
  if (mod?.startsWith("dx-")) run(`${mod}.focus`);
}

// Runs a keys.json-style action: "cmd", "cmd:value", "<mod>.<cmd>", or {command, args}.
function perform(action) {
  if (action && typeof action === "object" && action.panel) return togglePanel(action.panel, action.focus);
  if (action && typeof action === "object" && action.panelCycle) return cyclePanel(action.panelCycle);
  if (action && typeof action === "object") return run(action.command, action.args ?? {});
  const s = String(action);
  const i = s.indexOf(":");
  const name = i < 0 ? s : s.slice(0, i);
  const value = i < 0 ? undefined : s.slice(i + 1);
  const cmd = commands().find((c) => c.name === name);
  if (!cmd) return run(s); // a mod's own command
  const args = {};
  if (value !== undefined && cmd.args[0]) args[cmd.args[0].name] = /^\d+$/.test(value) ? Number(value) : value;
  return run(name, args);
}

// Consecutive entries with the same label collapse: 1..9 "tab" -> "1–9 tab".
function hints(entries) {
  const out = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.label === e.label) { last.to = fmtKey(e.key); continue; }
    out.push({ from: fmtKey(e.key), to: null, label: e.label });
  }
  return out.map((h) => ({ key: h.to ? `${h.from}–${h.to.replace(/^⇧/, "")}` : h.from, label: h.label }));
}

// Drawn git/claude facts only (not timestamps), to decide whether to redraw.
function drawnFacts(git, claude) {
  const d = claude?.data;
  return JSON.stringify([git && { ...git, at: 0 }, d && [claude.terminal, d.model?.display_name ?? d.model?.id, d.effort?.level, d.context_window?.used_percentage, d.rate_limits]]);
}

// ── Theme ───────────────────────────────────────────────────────────────────
// themes.json: theme -> variants keyed by tier (darkest/dark/dim/light), each
// {id, label, palette}. A theme has only the tiers it ships; asking for a
// missing one gives the nearest (ties go darker). shared "dx.theme" =
// {theme, variant, id} on now; shared "dx.colors" = its palette (kit.js C).
let themeBusy = false;
const TIERS = ["darkest", "dark", "dim", "light"];
const tierAt = (t) => (TIERS.includes(t) ? TIERS.indexOf(t) : 1);
function nearestVariant(fam, tier) {
  const have = TIERS.filter((t) => fam.variants[t]);
  return have.sort((a, b) => Math.abs(tierAt(a) - tierAt(tier)) - Math.abs(tierAt(b) - tierAt(tier)) || tierAt(a) - tierAt(b))[0];
}
const loadThemes = async () => JSON.parse((await readTextFile(`${appHome()}/mods/dx-statusline/themes.json`)) ?? "{}");

// "<theme>", "<theme>/<tier>", "<tier>", "next" (theme) or "next-variant" -> {theme, variant}.
function resolveTheme(all, name, cur) {
  const names = Object.keys(all);
  const curTheme = all[cur?.theme] ? cur.theme : names[0];
  const curTier = cur?.variant ?? "dark";
  let theme = curTheme, tier = curTier;
  if (name === "next") theme = names[(names.indexOf(curTheme) + 1) % names.length];
  else if (name === "next-variant") {
    const have = TIERS.filter((t) => all[curTheme].variants[t]);
    tier = have[(have.indexOf(curTier) + 1) % have.length];
  } else if (TIERS.includes(name)) tier = name;
  else {
    const [t, v] = String(name).split("/");
    if (!all[t]) return null;
    theme = t; if (v) tier = v;
  }
  return { theme, variant: nearestVariant(all[theme], tier) };
}

// Settings › Look on dx-main lists only the chosen theme's variants, under
// their own names (Mocha, Storm, Dawn…). Values stay the generic tiers.
async function syncVariantOption(all, theme) {
  const path = `${appHome()}/layouts/${LAYOUT.main}.json`;
  const text = await readTextFile(path);
  const doc = text && JSON.parse(text);
  const opt = doc?.options?.variant;
  if (!opt || !all[theme]) return;
  const choices = TIERS.filter((t) => all[theme].variants[t]).map((t) => ({ value: t, label: all[theme].variants[t].label }));
  if (JSON.stringify(opt.choices) === JSON.stringify(choices)) return;
  opt.choices = choices;
  await writeTextFile(path, JSON.stringify(doc, null, 2) + "\n", text);
}

// ── Key map ──────────────────────────────────────────────────────────────────
// Defaults: keymap.json {groups: the ⌃␣ prefix map, resize: resize mode}.
// dx.toml changes them:
//   [keys.prefix]  prefix keys; sub-tables are groups ([keys.prefix.o] = ⌃␣ o …)
//   [keys.vault]   prefix keys in dx-vault; there they win over [keys.prefix]
//   [keys.resize]  resize mode
// A value is an action, { do = <action>, label = "…" }, or "" to unbind. A new
// top-level prefix key joins the App group; a new group can set _label.
const BINDING = ["do", "label", "panel", "command", "panelCycle", "in"];
const isBinding = (v) => typeof v === "string" || (v && typeof v === "object" && !Array.isArray(v) && BINDING.some((f) => f in v));
const asFields = (v) => (typeof v === "string" ? { do: v } : "do" in v || "label" in v ? v : { do: v });

function applyKeyTable(groups, table, where) {
  const pick = (list, key) => {
    const here = list.filter((e) => e.key === key);
    return where === "vault" ? here.find((e) => e.in === "vault") ?? here.find((e) => !e.in) : here.find((e) => e.in !== "vault");
  };
  const set = (list, key, v) => {
    const match = pick(list, key);
    if (!isBinding(v)) { // a group of keys
      let g = match;
      if (!g) { g = { key, label: v._label ?? `+${key}`, keys: [], ...(where ? { in: where } : {}) }; list.push(g); }
      if (!g.keys) { console.log(`${CONFIG_FILE}: ${key} is a key, not a group`); return; }
      for (const [k, x] of Object.entries(v)) if (k !== "_label") set(g.keys, k, x);
      return;
    }
    // [keys.vault] changing a key shared by both modes splits it: the
    // original stays for code, the changed copy is vault-only.
    const split = match && where === "vault" && !match.in;
    if (v === "") { if (split) match.in = "code"; else if (match) list.splice(list.indexOf(match), 1); return; }
    const f = asFields(v);
    if (split) { match.in = "code"; list.push({ ...match, in: "vault", ...f }); }
    else if (match) Object.assign(match, f);
    else list.push({ key, label: f.label ?? (typeof f.do === "string" ? f.do : key), ...(where ? { in: where } : {}), ...f });
  };
  for (const [key, v] of Object.entries(table ?? {})) {
    const home = groups.find((g) => pick(g.keys, key)) ?? groups.find((g) => g.name === "App") ?? groups.at(-1);
    if (home) set(home.keys, key, v);
  }
  return groups;
}

// Resize mode's key -> action ("border:<dir>[:big]", "sidebar:grow|shrink",
// "panel:grow|shrink", "reset", "exit").
const resizeMap = (defaults, changes) => Object.fromEntries(Object.entries({ ...defaults, ...(changes ?? {}) }).filter(([, a]) => a));

export default class Statusline extends View {
  init(_props, cx) {
    this.whichkey = Boolean(props()?.whichkey);
    this.pill = Boolean(props()?.pill); // zen mode's floating pill: display only
    this.allGroups = [];
    this.handle = cx.focus_handle();
    this.load(cx);
    this.watchConfig(cx);
    // The pill's "meeting in Xm" countdown only moves on a redraw.
    if (this.pill) cx.timer.every(30000, (cx) => { if (shared("dx-agenda.next")) cx.notify(); });
    if (this.whichkey || this.pill) return; // display-only copies; the bar keeps the keyboard
    this.armed = false;
    // Copy mode: keys queue here and run in order on this loop (moves are async).
    this.copy = new CopyMode();
    this.copyKeys = [];
    setShared("dx-statusline.copy", null);
    cx.spawn(async (cx) => {
      for (;;) {
        await new Promise((r) => (this.copyWake = r));
        while (this.copyKeys.length) { try { await this.copy.key(this.copyKeys.shift()); } catch (e) { console.log(`copy: ${e}`); } }
        cx.notify();
      }
    });
    // The focused pane's git state and (for Claude) its session facts: only
    // the modern bar draws them.
    this.git = null;
    this.claude = null;
    if (props()?.variant === "modern") {
      // git status every 2s is heavy in big repos: only while the window shows.
      if (!checking()) this.pollPane(cx);
      cx.timer.every(2000, (cx) => { if (!checking() && window()?.visible !== false) this.pollPane(cx); });
    }
    // A leftover flag from a reload or crash must not leave the bar peach.
    setShared("dx-statusline.prefix", false);
    setShared("dx-statusline.whichkey", false);
    setShared("dx-statusline.path", []);
    this.path = [];
    cx.spawn(async (cx) => {
      for (;;) {
        const raw = String(await nextCommand());
        try { await this.command(raw, cx); } catch (e) { console.log(`statusline ${raw}: ${e}`); }
        cx.notify();
      }
    });
  }

  // "<name>[:<arg>]", with "tab-3" / "space-next" / "toast-open-1" read as name + arg.
  async command(raw, cx) {
    const s = raw.replace(/^statusline\./, "");
    const i = s.indexOf(":");
    let name = i < 0 ? s : s.slice(0, i), arg = i < 0 ? undefined : s.slice(i + 1);
    const m = /^(tab|space|toast-open)-(\w+)$/.exec(name);
    if (m) [name, arg] = [m[1], m[2]];
    const handlers = {
      prefix: () => (this.armed ? this.disarm() : this.arm(cx)),
      resize: () => this.enterResize(),
      copy: () => this.enterCopy(cx),
      zen: () => this.toggleZen(),
      scratch: () => this.toggleScratch(),
      "vault-max": () => this.vaultMax(cx),
      theme: () => this.setTheme(arg, cx),
      exec: () => perform(JSON.parse(decodeURIComponent(arg))),
      // ⌘1-9: the nth tab, or in vault mode the nth vault (the bar there looks like tabs).
      tab: () => (shared("layout") === LAYOUT.vault ? run(`dx-vault.nth:${arg}`) : perform(`tab.select:${arg}`)),
      space: () => this.cycleSpace(arg),
      // H / L inside a side panel: the previous / next panel.
      panel: () => cyclePanel(Number(arg) || 1),
      // ⌘O / ⌘⇧O: the toasts mod opens its n-th openable card.
      "toast-open": () => run(`dx-toasts.open:${arg}`),
      "toast-test": () => notify({ title: "Agent finished", body: "my-project · notifications show at the top", level: ["success", "info", "warning", "error"][Math.floor(Math.random() * 4)], timeout: 6000 }),
    };
    await handlers[name]?.();
  }

  // keymap.json entries can say where they work: "in": "code" or "in": "vault".
  // Everything (which-key, bar hints, dispatch) reads this filtered view.
  get groups() {
    const here = shared("layout") === LAYOUT.vault ? "vault" : "code";
    const roots = shared("dx-vault.roots") ?? [];
    const keep = (list) => list.filter((e) => (!e.in || e.in === here) && (!e.vault || roots[e.vault - 1]))
      .map((e) => (e.vault ? { ...e, label: roots[e.vault - 1].name } : e))
      .map((e) => (here === "vault" && e.vaultLabel ? { ...e, label: e.vaultLabel } : e))
      .map((e) => (e.keys ? { ...e, keys: keep(e.keys) } : e));
    return this.allGroups.map((g) => ({ ...g, keys: keep(g.keys) })).filter((g) => g.keys.length);
  }

  // Keys: keymap.json defaults + dx.toml changes. Reloaded when dx.toml is saved
  // (checked every 2s); the merged prefix map is shared for the palette.
  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const defaults = JSON.parse((await readTextFile(`${appHome()}/mods/dx-statusline/keymap.json`)) ?? "{}");
        const keys = (await config()).keys ?? {};
        const groups = applyKeyTable(applyKeyTable(defaults.groups ?? [], keys.prefix), keys.vault, "vault");
        this.allGroups = groups;
        this.resizeKeys = resizeMap(defaults.resize, keys.resize);
        setSharedIfChanged("dx-statusline.keymap", groups);
        this.error = null;
      } catch (e) {
        this.error = `keymap: ${e}`;
        console.log(`statusline: ${this.error}`);
      }
      cx.notify();
    });
  }

  watchConfig(cx) {
    cx.timer.every(2000, (cx) => cx.spawn(async (cx) => {
      const text = await readTextFile(`${appHome()}/${CONFIG_FILE}`).catch(() => null);
      if (text !== this.configText) { const first = this.configText === undefined; this.configText = text; if (!first) this.load(cx); }
    }));
  }

  // Facts about the focused pane, refreshed every 2s and on focus moves:
  // git (branch, ahead/behind, dirty, +/- lines) for its folder, and for a
  // Claude pane the data its status line hands over (see
  // ~/.claude/statusline-command.sh: inside Herdr it writes
  // ~/.cache/herdr-claude/<terminal>.json instead of drawing).
  pollPane(cx) {
    const f = focused();
    if (!f || this.polling) return;
    this.polling = true;
    this.polledFor = `${f.cwd}|${f.terminal}`;
    cx.spawn(async (cx) => {
      try {
        const before = drawnFacts(this.git, this.claude);
        if (f.cwd && (f.cwd !== this.git?.cwd || Date.now() - (this.git?.at ?? 0) > 5000)) {
          const r = await exec("git", ["--no-optional-locks", "status", "--porcelain=v2", "--branch"], { cwd: f.cwd });
          if (r.code !== 0) this.git = { cwd: f.cwd, at: Date.now(), repo: false };
          else {
            const g = { cwd: f.cwd, at: Date.now(), repo: true, branch: null, ahead: 0, behind: 0, dirty: false, add: 0, del: 0 };
            for (const line of r.stdout.split("\n")) {
              if (line.startsWith("# branch.head ")) g.branch = line.slice(14);
              else if (line.startsWith("# branch.ab ")) { const [a, b] = line.slice(12).split(" "); g.ahead = Math.abs(parseInt(a, 10)) || 0; g.behind = Math.abs(parseInt(b, 10)) || 0; }
              else if (line && !line.startsWith("#")) g.dirty = true;
            }
            if (g.dirty) {
              const d = (await exec("git", ["--no-optional-locks", "diff", "HEAD", "--shortstat"], { cwd: f.cwd })).stdout;
              g.add = Number(/(\d+) insertion/.exec(d)?.[1] ?? 0);
              g.del = Number(/(\d+) deletion/.exec(d)?.[1] ?? 0);
            }
            this.git = g;
          }
        }
        const pane = f.pane ? panes().find((p) => p.pane === f.pane) : null;
        const isClaude = /claude/i.test(`${pane?.program?.key ?? ""} ${pane?.program?.name ?? ""}`);
        if (f.terminal && isClaude) {
          const raw = await readTextFile(`${home()}/.cache/herdr-claude/${f.terminal}.json`);
          let data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch {}
          this.claude = data ? { terminal: f.terminal, data } : null;
        } else this.claude = null;
        if (drawnFacts(this.git, this.claude) !== before) cx.notify();
      } catch {}
      this.polling = false;
      // Focus moved while this poll ran: catch up now, not in 2s.
      const now = focused();
      if (now && `${now.cwd}|${now.terminal}` !== this.polledFor) this.pollPane(cx);
    });
  }


  // Theme for the whole dx suite (see resolveTheme for `name`). Every palette
  // fills the same slots (mauve = accent, base/mantle/crust = backgrounds, …),
  // so mods follow via kit.js C and layouts via Herdr's theme colours.
  // 1. shared "dx.colors" / "dx.theme"
  // 2. Herdr's theme (themes/<id>.json), app-wide and in settings.json, plus
  //    dx-main's Theme/Variant options kept in step
  // 3. the Variant option relabelled for this theme
  // 4. safety net: every kit mod reloaded (flavor.json), statusline last.
  setTheme(name, cx) {
    if (themeBusy) return;
    themeBusy = true;
    cx.spawn(async (_cx) => {
      try {
        const all = await loadThemes();
        const cur = shared("dx.theme");
        const to = resolveTheme(all, name, cur);
        if (!to) return;
        const v = all[to.theme].variants[to.variant];
        const same = cur?.id === v.id && shared("dx.colors");
        if (!same) {
          setShared("dx.colors", { ...v.palette, hover: `${v.palette.surface0}99` });
          setShared("dx.theme", { ...to, id: v.id });
          run("app.theme", { name: v.id });
        }
        const sPath = `${appHome()}/settings.json`, sText = await readTextFile(sPath);
        if (sText) {
          const st = JSON.parse(sText);
          const o = ((st.layouts ??= {})[LAYOUT.main] ??= {});
          if (st.theme !== v.id || o.theme !== to.theme || o.variant !== to.variant) {
            Object.assign(st, { theme: v.id }); Object.assign(o, to);
            await writeTextFile(sPath, JSON.stringify(st, null, 2) + "\n", sText);
          }
        }
        await syncVariantOption(all, to.theme);
        if (same) return;
        const r = await exec("sh", ["-c", "grep -l '^// GENERATED by shared/sync.sh' mods/*/kit.js"], { cwd: appHome() });
        const mods = r.stdout.split("\n").map((l) => /^mods\/([^/]+)\/kit\.js$/.exec(l)?.[1]).filter((m) => m && m !== "dx-statusline");
        for (const m of [...mods, "dx-statusline"]) {
          const path = `${appHome()}/mods/${m}/flavor.json`;
          const old = await readTextFile(path);
          await writeTextFile(path, JSON.stringify({ theme: v.id }) + "\n", old);
        }
      } catch (e) { console.log(`theme: ${e}`); }
      finally { themeBusy = false; }
    });
  }

  // Settings › Look on dx-main changed Theme or Variant (or nothing is set
  // yet): apply it. The Variant choices are relabelled for the new theme.
  followThemeOption(cx) {
    if (themeBusy || shared("layout") !== LAYOUT.main || props()?.whichkey || props()?.variant === "zen") return;
    const o = layoutOptions() ?? {};
    if (typeof o.theme !== "string") return;
    const cur = shared("dx.theme");
    const labels = (layout()?.options?.variant?.choices ?? []).map((c) => c.value).join();
    if (cur?.theme === o.theme && cur?.variant === o.variant && labels === this.relabelled) return;
    this.relabelled = labels;
    this.setTheme(`${o.theme}/${o.variant ?? "dark"}`, cx);
  }

  // Vault mode follows the space: switching to a code space while in vault
  // mode goes back to the code layout you came from, and selecting a vault
  // space from a code layout opens vault mode. Only reacts to space changes.
  followVaultMode() {
    const sp = spaces().find((x) => x.active);
    if (!sp || sp.id === this.lastSpace) return;
    const first = this.lastSpace === undefined;
    this.lastSpace = sp.id;
    if (first) return;
    const isVault = isVaultFolder(sp.folder);
    const cur = shared("layout");
    if (cur === LAYOUT.vault && !isVault) {
      const back = shared("dx-vault.back") ?? {};
      run("layout.switch", { name: back.layout && back.layout !== LAYOUT.vault ? back.layout : LAYOUT.main });
    } else if (isVault && cur === LAYOUT.main) {
      // Opened through the vault list/palette: that already switches and
      // remembered where you came from.
      if (Date.now() - ((shared("dx-vault.back") ?? {}).at ?? 0) < 3000) return;
      setShared("dx-vault.back", { space: null, layout: cur, at: Date.now() });
      run("layout.switch", { name: LAYOUT.vault });
    }
  }

  // ⌃␣ m in vault mode: maximise the part that has the keyboard (chat, the
  // note/code block, or sessions) by hiding the others; again shows them all.
  // Either way the keyboard goes back to that part (hiding/showing drops it).
  async vaultMax(cx) {
    const tree = layout();
    const parts = ["vault-note", "agent-col", "vault-sessions", "main"];
    const hidden = parts.filter((id) => findNode(tree, id)?.hidden);
    if (hidden.length) {
      hidden.forEach((id) => { run("layout.show", { id }); });
      await this.refocus(this.maxFocus, cx);
      return;
    }
    const f = focused();
    const block = Boolean(f?.terminal && !f?.pane); // the code/shell swap in the note block
    const part = block ? "note" : this.prevPart === "sessions" ? "sessions" : this.prevPart ? "note" : "chat";
    this.maxFocus = block ? { terminal: f.terminal } : part === "chat" ? { pane: this.prevPane ?? f?.pane } : { part };
    const hide = { chat: ["vault-note", "vault-sessions"], note: ["agent-col"], sessions: ["vault-note", "main"] }[part];
    hide.filter((id) => findNode(tree, id)).forEach((id) => { run("layout.hide", { id }); });
    await this.refocus(this.maxFocus, cx);
  }

  async refocus(to, cx) {
    if (!to) return;
    await sleep(cx, 50); // let the layout change land first
    if (to.terminal) run("pane.focus", { terminal: to.terminal });
    else if (to.pane) run("pane.focus", { pane: to.pane });
    else if (to.part) run(`dx-vault.focus-part:${to.part}`);
  }

  // Scratch shell (⌃␣ enter): your login shell in a modal dialog over any layout, in the
  // focused terminal's folder. Pressed again it only hides the dialog: the shell
  // keeps running and the next ⌃␣ enter brings the same one back. `exit` ends the
  // shell (Herdr closes the dialog); ✕ ends it too (the `scratch` mod's close()).
  async toggleScratch() {
    const cur = shared("dx-scratch");
    if (cur?.overlay) {
      setShared("dx-scratch", { terminal: cur.terminal, overlay: null, hiding: true });
      return closeOverlay(cur.overlay);
    }
    try {
      let terminal = cur?.terminal;
      if (!terminal || terminals().find((t) => t.address === terminal)?.state !== "live") {
        const dir = focused()?.cwd || home();
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--no-notify", "--rm", "--cwd", dir, ...shellArgv()]);
        terminal = JSON.parse(r.stdout).address;
        if (!terminal) throw new Error(r.stderr || "no terminal");
      }
      const overlay = openOverlay({
        kind: "dialog", modal: true, width: 0.88, height: 0.82,
        layout: { type: "column", children: [
          { type: "block", size: { px: 28 }, content: { mod: "dx-scratch", props: { terminal } } },
          { type: "block", content: { terminal } },
        ] },
      });
      setShared("dx-scratch", { overlay, terminal }); // the dialog gives its terminal the keyboard
    } catch (e) {
      notify({ title: "Scratch shell", body: String(e.message ?? e), level: "error", timeout: 5000 });
    }
  }

  // Zen mode (⌃␣ z): the focused pane alone, zoomed and centred in the dx-zen
  // layout with no chrome. Toggling again restores the layout you came from
  // and un-zooms only if zen did the zooming.
  toggleZen() {
    const cur = shared("layout");
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    if (cur !== LAYOUT.zen) {
      const zoomed = Boolean(pane?.zoomed);
      setShared("dx.zen.back", { layout: cur ?? LAYOUT.main, zoomedByZen: !zoomed && Boolean(pane) });
      if (pane && !zoomed) run("pane.zoom", { pane: pane.pane });
      run("layout.switch", { name: LAYOUT.zen });
    } else {
      const back = shared("dx.zen.back") ?? {};
      run("layout.switch", { name: back.layout && back.layout !== LAYOUT.zen ? back.layout : LAYOUT.main });
      if (back.zoomedByZen && pane?.zoomed) run("pane.zoom", { pane: pane.pane });
    }
  }

  // Copy mode (⌃␣ space): see copy.js. The bar holds the keyboard meanwhile.
  async enterCopy(cx) {
    if (this.armed) this.disarm();
    if (this.resizing) this.exitResize();
    if (this.copy.on) { this.copy.exit(); return; }
    if (!(await this.copy.enter((ms) => sleep(cx, ms)))) return;
    this.handle.focus();
    // Clicking somewhere else takes the keyboard: leave copy mode then. Runs
    // only while copy mode is on.
    this.copyWatch?.cancel();
    this.copyWatch = cx.timer.every(400, (cx) => {
      if (!this.copy.on) { this.copyWatch?.cancel(); this.copyWatch = null; return; }
      if (Date.now() - this.copy.since < 800) return;
      let mine = true;
      try { mine = this.handle.is_focused(); } catch {}
      if (!mine) { this.copy.exit(); cx.notify(); }
    });
  }

  copyKey(e, cx) {
    if (MODIFIER_KEYS.has(e.key)) return;
    cx.stop_propagation();
    this.copyKeys.push({ keystroke: e.keystroke, key_char: e.key_char, key: e.key });
    this.copyWake?.();
  }

  // The COPY capsule's label + hints, shared by the modern bar and zen's pill.
  copyHints() {
    const st = shared("dx-statusline.copy") ?? {};
    const label = st.visual === "line" ? "COPY › V-LINE" : st.visual === "cell" ? "COPY › VISUAL" : "COPY";
    const hints = [["hjkl", "move"], ["w b e", "word"], ["0 $", "line"], ["g G", "top/end"], ["v V", "select"], ["y", "copy"], ["/", "search"], ["q", "exit"]];
    if (st.msg) hints.unshift([st.msg, ""]);
    return { label, hints };
  }

  // Resize mode (⌃␣ r): h/j/k/l move the focused pane's split border, H/J/K/L
  // in bigger steps, esc/enter/q leave. Uses native pane.resize (0.1.17+).
  enterResize() {
    if (this.armed) this.disarm();
    this.resizePane = focused()?.pane ?? null;
    if (!this.resizePane) return;
    this.resizing = true;
    this.resizeTree = undefined; // the layout file, read once per resize session
    setShared("dx-statusline.resizing", true);
    this.handle.focus();
  }

  exitResize() {
    this.resizing = false;
    this.resizeTree = undefined;
    setShared("dx-statusline.resizing", false);
    if (this.resizePane) run("pane.focus", { pane: this.resizePane });
  }

  // Sidebar widths in resize mode: [ ] left sidebar, { } (shift) right panel,
  // 0 both back to the layout file's defaults. layout.resize sets px; we keep
  // the current width in shared state (per layout) since the file isn't changed.
  async sideResize(which, delta) {
    const lay = shared("layout") ?? "main";
    if (this.resizeTree === undefined || this.resizeTreeFor !== lay) {
      this.resizeTreeFor = lay;
      try { this.resizeTree = JSON.parse((await readTextFile(`${appHome()}/layouts/${lay}.json`)) ?? "null"); } catch { this.resizeTree = null; }
    }
    const sizes = { ...(shared("dx-statusline.sidesizes") ?? {}) };
    for (const id of which === "both" ? ["sidebar", "panel"] : [which]) {
      const node = findNode(this.resizeTree, id);
      if (!node) continue;
      const def = node.size?.px ?? (id === "sidebar" ? 268 : 368);
      const key = `${lay}:${id}`;
      const cur = sizes[key] ?? def;
      const px = delta === 0 ? def : Math.max(node.min ?? 44, Math.min(node.max ?? 900, cur + delta));
      sizes[key] = px;
      run("layout.resize", { id, px });
    }
    setShared("dx-statusline.sidesizes", sizes);
  }
  resizeKey(e, cx) {
    if (MODIFIER_KEYS.has(e.key)) return;
    cx.stop_propagation();
    const map = this.resizeKeys ?? {};
    const action = map[e.keystroke] ?? (e.key_char ? map[e.key_char] : undefined);
    if (!action) return;
    const [kind, arg, big] = action.split(":");
    const SIDE_STEP = 24;
    if (kind === "border") run("pane.resize", { direction: arg, pane: this.resizePane, px: big ? 120 : 40 });
    // The right panel's border is on its left: growing moves it left.
    else if (kind === "sidebar") this.sideResize("sidebar", arg === "grow" ? SIDE_STEP : -SIDE_STEP);
    else if (kind === "panel") this.sideResize("panel", arg === "grow" ? SIDE_STEP : -SIDE_STEP);
    else if (kind === "reset") this.sideResize("both", 0);
    else if (kind === "exit") { this.exitResize(); cx.notify(); }
  }

  // Resize mode's bar hints, from the live key map: the first key per action.
  resizeHints() {
    const map = this.resizeKeys ?? {};
    const keyOf = (pred) => Object.entries(map).find(([, a]) => pred(a))?.[0];
    const pair = (a, b) => [keyOf((x) => x === a), keyOf((x) => x === b)].filter(Boolean).map(fmtKey).join(" ");
    return [
      [pair("border:left", "border:right"), "border ← →"], [pair("border:down", "border:up"), "border ↓ ↑"],
      [pair("border:left:big", "border:right:big"), "bigger steps"],
      [pair("sidebar:shrink", "sidebar:grow"), "sidebar"], [pair("panel:grow", "panel:shrink"), "panel"],
      [pair("reset", "reset"), "reset"],
    ].filter(([k]) => k);
  }

  // Space switching that skips Obsidian vault spaces in the code layouts (they
  // live in vault mode), and only goes through vault spaces in vault mode.
  // which: "next" | "prev" | "<n>" (1-based among those).
  cycleSpace(which) {
    const inVault = shared("layout") === LAYOUT.vault;
    const list = spaces().filter((s) => isVaultFolder(s.folder) === inVault);
    if (!list.length) return;
    let target;
    if (/^\d+$/.test(which)) target = list[Number(which) - 1];
    else {
      const i = list.findIndex((s) => s.active);
      const step = which === "next" ? 1 : -1;
      target = list[((i < 0 ? 0 : i + step) % list.length + list.length) % list.length];
    }
    if (target) run("space.select", { id: target.id });
  }

  // The entries at a layer: the top level is every group's keys; a key path
  // walks into entries that have their own `keys` (a sub-layer).
  level(path) {
    let entries = this.groups.flatMap((g) => g.keys);
    for (const k of path) {
      const sub = entries.find((e) => e.key === k && e.keys);
      if (!sub) return [];
      entries = sub.keys;
    }
    return entries;
  }

  // The top-level group a path lives in, for its colour.
  groupOf(path) {
    return path.length ? this.groups.find((g) => g.keys.some((e) => e.key === path[0])) : null;
  }

  // "t" -> ["+tabs"] etc., for the breadcrumb.
  crumbs(path) {
    const out = [];
    for (let i = 0; i < path.length; i++) {
      const e = this.level(path.slice(0, i)).find((x) => x.key === path[i]);
      out.push(String(e?.label ?? path[i]).replace(/^\+/, ""));
    }
    return out;
  }

  // (Re)starts the wait before the which-key list shows.
  waitWhichKey(cx) {
    const token = (this.token = (this.token ?? 0) + 1);
    cx.timer.after(WHICHKEY_MS, (_cx) => {
      if (!this.armed || this.token !== token) return;
      setShared("dx-statusline.whichkey", true);
    });
  }

  arm(cx) {
    const f = focused();
    this.prevPane = f?.pane ?? null;
    // In vault mode a mod part (note, browser, sessions) may have the keyboard
    // while focused() still names the chat pane: give it back to that part.
    this.prevPart = shared("layout") === LAYOUT.vault && !(f?.terminal && !f?.pane) ? shared("dx-vault.focused") ?? null : null;
    this.armed = true;
    setShared("dx-statusline.prefix", true);
    this.path = [];
    setShared("dx-statusline.path", []);
    this.handle.focus();
    this.waitWhichKey(cx);
  }

  // Ends prefix mode and gives the keyboard back to the pane that had it.
  disarm() {
    const wasArmed = this.armed;
    this.armed = false;
    this.token = (this.token ?? 0) + 1;
    if (shared("dx-statusline.prefix")) setShared("dx-statusline.prefix", false);
    if (shared("dx-statusline.whichkey")) setShared("dx-statusline.whichkey", false);
    this.path = [];
    setShared("dx-statusline.path", []);
    if (wasArmed && this.prevPart) run(`dx-vault.focus-part:${this.prevPart}`);
    else if (wasArmed && this.prevPane) run("pane.focus", { pane: this.prevPane });
  }

  onKey(e, cx) {
    if (MODIFIER_KEYS.has(e.key)) return;
    cx.stop_propagation();
    if (e.key === "escape") return this.disarm();
    if (e.key === "backspace" && this.path.length) {
      this.path = this.path.slice(0, -1);
      setShared("dx-statusline.path", this.path);
      return cx.notify();
    }
    const entries = this.level(this.path);
    const entry = entries.find((x) => x.key === e.keystroke) ?? entries.find((x) => sameKey(x.key, e));
    if (entry?.keys) {
      // Down a layer: stay armed, the hints and which-key list follow.
      this.path = [...this.path, entry.key];
      setShared("dx-statusline.path", this.path);
      if (!shared("dx-statusline.whichkey")) this.waitWhichKey(cx);
      return cx.notify();
    }
    this.disarm();
    if (entry?.do !== undefined) perform(entry.do);
  }

  render(cx) {
    this.followThemeOption(cx);
    if (this.whichkey) return this.renderWhichKey();
    if (this.pill) return this.renderPill();
    try { this.followVaultMode(); } catch (e) { console.log(`statusline followVaultMode: ${e}`); }
    return props()?.variant === "zen" ? this.renderZenKeys() : this.renderModern(cx);
  }

  // The keyboard-holding element: routes keys to copy / resize / prefix mode.
  // Something else took the keyboard while armed (a click elsewhere): drop prefix mode.
  keyTarget(el) {
    if (this.armed && !shared("dx-statusline.prefix")) this.disarm();
    return el.track_focus(this.handle)
      .on_key_down((e, cx) => { if (this.copy?.on) this.copyKey(e, cx); else if (this.resizing) this.resizeKey(e, cx); else if (this.armed) this.onKey(e, cx); });
  }

  // Prefix-mode hints for a path: that layer's keys, or at the top every
  // group's `bar: true` keys; each in its group colour.
  quickHints(path) {
    const g = this.groupOf(path);
    return g
      ? hints(this.level(path)).map((h) => ({ ...h, color: groupColor(g.name) }))
      : this.groups.flatMap((g) => hints(g.keys.filter((e) => e.bar)).map((h) => ({ ...h, color: groupColor(g.name) })));
  }

  // "modern" variant (dx layouts): sketchybar-style capsules on
  // crust, no top border. Prefix mode is a peach capsule, not a peach bar.
  renderModern(cx) {
    const H = 22, R = 7;
    const space = spaces().find((s) => s.active);
    const cap = (id) => h_flex().id(id).h(H).flex_none().px(8).gap(6).items_center().rounded(R).bg(C.surface0);
    const key = (k, color) => div().flex_none().text_size(10.5).font_weight(700).text_color(color).child(k);

    // A mode capsule: tinted, with a pulsing dot.
    const modeCap = (color, label) => cap("mode").bg(`${color}26`).border_1().border_color(`${color}66`)
      .child(div().size(6).rounded(3).bg(color).loop("opacity", { from: 0.4, to: 1, period: 1000 }))
      .child(div().text_color(color).font_weight(700).child(label));

    // A focus moved since the last poll: refresh branch/claude now, not in 2s.
    const f = focused();
    if (f && `${f.cwd}|${f.terminal}` !== this.polledFor) this.pollPane(cx);

    const bar = this.keyTarget(h_flex().id("statusline").size_full().px(10).gap(6).items_center().overflow_hidden()
      .bg(C.mantle).text_size(11.5).text_color(C.subtext0));

    if (this.error) return bar.child(div().text_color(C.red).child(this.error));

    if (shared("dx-statusline.copy")) {
      const { label, hints: hs } = this.copyHints();
      return bar
        .child(modeCap(C.peach, label))
        .child(h_flex().flex_1().min_w(0).gap(12).pl(6).overflow_hidden().children(
          hs.map(([k, l], i) => h_flex().id(`cp${i}`).flex_none().gap(5).items_center().child(key(k, C.peach)).child(div().text_color(C.subtext0).child(l)))));
    }

    if (this.resizing) {
      const k2 = (k, label) => h_flex().flex_none().gap(5).items_center().child(key(k, C.teal)).child(div().text_color(C.subtext0).child(label));
      return bar
        .child(modeCap(C.teal, "RESIZE"))
        .child(h_flex().flex_1().min_w(0).gap(12).pl(6)
          .children(this.resizeHints().map(([k, l]) => k2(k, l))))
        .child(h_flex().flex_none().gap(5).items_center().child(key(fmtKey(Object.entries(this.resizeKeys ?? {}).find(([, a]) => a === "exit")?.[0] ?? "escape"), C.overlay2)).child(div().text_color(C.overlay1).child("done")));
    }

    if (this.armed) {
      const quick = this.quickHints(this.path);
      return bar
        .child(modeCap(C.peach, ["PREFIX", ...this.crumbs(this.path)].join(" › ")))
        .child(h_flex().flex_1().min_w(0).gap(12).pl(6).overflow_hidden().children(
          quick.map((h, i) => h_flex().id(`q${i}`).flex_none().gap(5).items_center().child(key(h.key, h.color)).child(div().text_color(C.subtext0).child(h.label)))))
        .when(this.path.length > 0, (el) => el.child(h_flex().flex_none().gap(5).items_center().child(key("⌫", C.overlay2)).child(div().text_color(C.overlay1).child("back"))))
        .child(h_flex().flex_none().gap(5).items_center().pl(8).child(key("esc", C.overlay2)).child(div().text_color(C.overlay1).child("cancel")));
    }

    const top = this.level([]);
    const common = [["b", "sidebar"], ["f", "projects"], ["shift-/", "keys"]].filter(([k]) => top.some((e) => e.key === k));
    // Where the focused pane is: folder, then git (branch, dirty, ahead/behind,
    // +/- lines) for that folder, in one capsule.
    const h = home(), cwd = f?.cwd ?? space?.folder ?? "";
    // Obsidian vaults often live deep in iCloud: show "<Vault> vault/sub/dir" instead of the path.
    const vm = vaultOf(cwd);
    const dir = vm ? `${vm.name} vault${vm.rel ? `/${vm.rel}` : ""}` : h && cwd.startsWith(h) ? "~" + cwd.slice(h.length) : cwd;
    const g = this.git?.cwd === cwd && this.git.repo ? this.git : null;
    const branch = g ? (g.branch === "(detached)" ? "HEAD" : g.branch) : space?.branch;
    const sep = () => div().flex_none().text_color(C.surface1).child("│");
    const pctColor = (p) => (p >= 90 ? C.red : p >= 70 ? C.yellow : C.green);

    // The focused Claude pane's session: model + effort, context, rate limits.
    const cd = this.claude && this.claude.terminal === f?.terminal ? this.claude.data : null;
    let claudeCap = null;
    if (cd) {
      const model = String(cd.model?.display_name ?? cd.model?.id ?? "").replace(/^Claude /, "").replace(/\s*\(.*\)$/, "");
      const effort = cd.effort?.level;
      const ctx = cd.context_window?.used_percentage;
      const limit = (name, l, warnAt) => {
        if (l?.used_percentage == null) return null;
        const p = Math.round(l.used_percentage);
        const left = l.resets_at ? Math.max(0, l.resets_at * 1000 - Date.now()) : 0;
        const fmt = left > 86400000 ? `${Math.floor(left / 86400000)}d${Math.floor(left % 86400000 / 3600000)}h` : left > 3600000 ? `${Math.floor(left / 3600000)}h${Math.floor(left % 3600000 / 60000)}m` : `${Math.floor(left / 60000)}m`;
        return h_flex().flex_none().gap(4).items_center()
          .child(div().text_color(C.overlay1).child(name))
          .child(div().text_color(pctColor(p)).font_weight(600).child(`${p}%`))
          .when(p >= warnAt && left > 0, (el) => el.child(div().text_color(C.overlay0).child(fmt)));
      };
      const five = limit("5h", cd.rate_limits?.five_hour, 50), seven = limit("7d", cd.rate_limits?.seven_day, 75);
      // Effort as signal bars: one per level, low 1 ... max 5.
      const lit = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }[effort];
      const bars = lit == null ? null : h_flex().id("effort").flex_none().h(11).gap(1.5).items_end().tooltip(`effort: ${effort}`)
        .children([3, 5, 7, 9, 11].map((hgt, i) => div().w(2.5).h(hgt).rounded(1).bg(i < lit ? C.peach : C.surface1)));
      claudeCap = cap("claude").gap(8)
        .when(Boolean(bars), (el) => el.child(bars))
        .child(div().flex_none().text_color(C.text).font_weight(600).child(model || "Claude"))
        .when(ctx != null, (el) => {
          const p = Math.round(ctx);
          return el.child(sep()).child(h_flex().flex_none().gap(6).items_center()
            .child(div().w(36).h(5).rounded(3).bg(C.surface1).child(div().h_full().w(Math.max(2, Math.min(36, 36 * p / 100))).rounded(3).bg(pctColor(p))))
            .child(div().text_color(C.subtext1).child(`${p}%`)));
        })
        .when(Boolean(five || seven), (el) => el.child(sep()).child(h_flex().flex_none().gap(10).items_center()
          .when(Boolean(five), (el) => el.child(five)).when(Boolean(seven), (el) => el.child(seven))));
    }

    return bar
      .when(Boolean(dir) || Boolean(branch), (el) => el.child(cap("where").gap(7).min_w(0).flex_shrink(1)
        .when(Boolean(dir), (el) => el
          .child(svg("mods/dx-statusline/folder.svg").size(12).flex_none().text_color(C.blue))
          .child(div().min_w(0).truncate().text_color(C.subtext1).font_weight(500).child(dir)))
        .when(Boolean(dir) && Boolean(branch), (el) => el.child(sep()))
        .when(Boolean(branch), (el) => el
          .child(svg("mods/dx-statusline/branch.svg").size(12).flex_none().text_color(C.green))
          .child(div().flex_none().max_w(220).truncate().text_color(C.text).font_weight(600).child(`${branch}${g?.dirty ? "*" : ""}`))
          .when(Boolean(g && (g.ahead || g.behind)), (el) => el.child(div().flex_none().text_color(C.teal).child(`${g.ahead ? `⇡${g.ahead}` : ""}${g.behind ? `⇣${g.behind}` : ""}`)))
          .when(Boolean(g && (g.add || g.del)), (el) => el
            .child(div().flex_none().text_color(C.green).child(`+${g.add}`))
            .child(div().flex_none().text_color(C.red).child(`−${g.del}`))))))
      .when(Boolean(space?.machine), (el) => el.child(cap("machine").child(div().text_color(C.sky).child("⇄")).child(div().text_color(C.text).child(space.machine))))
      .when(Boolean(claudeCap), (el) => el.child(claudeCap))
      .child(div().flex_1())
      .child(h_flex().flex_none().gap(12).items_center()
        .children(common.map(([k, label]) => h_flex().id(`h-${k}`).gap(5).items_center()
          .child(key(`⌃␣ ${fmtKey(k)}`, C.overlay2)).child(div().text_color(C.overlay1).child(label)))));
  }

  // Zen: the bar is an invisible 0px block that only holds the keyboard for
  // prefix/resize; what you see is the floating pill below.
  renderZenKeys() {
    return this.keyTarget(div().id("statusline").size_full());
  }

  // Zen's floating pill: draws nothing unless prefix/resize is on, an agent
  // needs you, or a meeting starts within 5 minutes (or is on).
  renderPill() {
    const key = (k, color) => div().flex_none().text_size(10.5).font_weight(700).text_color(color).child(k);
    const row = () => h_flex().h(26).px(10).gap(10).items_center().text_size(11.5).text_color(C.subtext0);
    if (shared("dx-statusline.copy")) {
      const { label, hints: hs } = this.copyHints();
      return row()
        .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(C.peach)).child(div().font_weight(700).text_color(C.peach).child(label)))
        .children(hs.slice(0, 6).map(([k, l], i) => h_flex().id(`zc${i}`).gap(5).items_center().child(key(k, C.peach)).child(div().child(l))));
    }
    if (shared("dx-statusline.resizing")) return row()
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(C.teal)).child(div().font_weight(700).text_color(C.teal).child("RESIZE")))
      .children(this.resizeHints().slice(0, 2).map(([k, l]) => h_flex().gap(5).items_center().child(key(k, C.teal)).child(div().child(l))));
    if (shared("dx-statusline.prefix")) {
      const path = shared("dx-statusline.path") ?? [];
      const list = this.quickHints(path);
      return row()
        .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(C.peach).loop("opacity", { from: 0.4, to: 1, period: 1000 }))
          .child(div().font_weight(700).text_color(C.peach).child(["PREFIX", ...this.crumbs(path)].join(" › "))))
        .children(list.slice(0, 9).map((h, i) => h_flex().id(`zp${i}`).gap(5).items_center().child(key(h.key, h.color)).child(div().child(h.label))));
    }
    const blocked = agents().filter((a) => a.status === "blocked");
    const next = shared("dx-agenda.next");
    const soon = next && next.start - Date.now() <= 5 * 60000 && next.end > Date.now();
    if (!blocked.length && !soon) return div();
    return row()
      .when(blocked.length > 0, (el) => el.child(h_flex().gap(6).items_center()
        .child(div().size(6).rounded(3).bg(C.red).loop("opacity", { from: 0.4, to: 1, period: 900 }))
        .child(div().text_color(C.red).font_weight(600).child(blocked.length === 1 ? `${blocked[0].space_name || "agent"} needs you` : `${blocked.length} agents need you`))))
      .when(Boolean(soon), (el) => el.child(h_flex().gap(6).items_center()
        .child(div().size(6).rounded(3).bg(next.start <= Date.now() ? C.green : C.peach))
        .child(div().max_w(220).truncate().text_color(C.text).child(next.title))
        .child(div().text_color(C.overlay1).child(next.start <= Date.now() ? "now" : `in ${Math.max(1, Math.round((next.start - Date.now()) / 60000))}m`))));
  }

  // which-key "helix" style: a compact list floating at the bottom right of
  // the panes (layout floating block). Draws nothing unless prefix mode has
  // waited WHICHKEY_MS, so it never covers anything otherwise.
  renderWhichKey() {
    if (!shared("dx-statusline.prefix") || !shared("dx-statusline.whichkey")) return div();
    const path = shared("dx-statusline.path") ?? [];
    // Key in its group colour (no box), label in subtext; sub-layers get a chevron.
    const rows = (id, entries, color) => hints(entries).map((h, i) => {
      const layer = String(h.label).startsWith("+");
      return h_flex().id(`${id}-${i}`).h(20).gap(10).items_center()
        .child(div().w(34).flex_none().flex().justify_end().text_size(11.5).font_weight(700).text_color(color).child(h.key))
        .child(div().flex_1().text_size(12).text_color(layer ? C.text : C.subtext0).when(layer, (el) => el.font_weight(600)).child(layer ? h.label.slice(1) : h.label))
        .when(layer, (el) => el.child(div().flex_none().text_color(color).text_size(12).child("›")));
    });
    const section = (g) => {
      const color = groupColor(g.name);
      return v_flex().id(`g-${g.name}`).gap(1)
        .child(div().pl(44).pb(3).text_color(C.overlay1).font_weight(600).text_size(10.5).child(g.name.toUpperCase()))
        .children(rows(`g-${g.name}`, g.keys, color));
    };
    const half = (names) => v_flex().w(170).gap(12).children(this.groups.filter((g) => names.includes(g.name)).map(section));
    const g = this.groupOf(path);
    const body = path.length
      ? v_flex().w(190).gap(1).children(rows("sub", this.level(path), groupColor(g?.name)))
      : h_flex().items_start().gap(10)
        .child(half(["Panes", "Layers", "App"]))
        .child(half(["Navigate"]));
    const title = ["PREFIX", ...this.crumbs(path)].join(" › ");
    return v_flex().id("whichkey").px(12).pt(10).pb(12).gap(10).text_size(12)
      .child(h_flex().h(26).px(8).gap(7).items_center().rounded(9).bg(C.surface0)
        .child(div().size(6).rounded(3).bg(C.peach))
        .child(div().flex_1().text_color(C.peach).font_weight(700).text_size(11.5).child(title))
        .when(path.length > 0, (el) => el.child(div().text_color(C.overlay1).text_size(11).child("⌫ back")))
        .child(div().text_color(C.overlay1).text_size(11).child("esc")))
      .child(body);
  }

}
