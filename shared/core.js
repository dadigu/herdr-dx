// Shared helpers for our custom mods. SOURCE OF TRUTH — edit here, then run
// `shared/sync.sh` to copy it into every mod listed in shared/manifest (mods
// can't import across folders, so each gets a generated ./kit.js).
// See AGENTS.md › Contracts for the shared keys / commands mods use to talk.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, setShared, run, layout, window, exec, theme, readTextFile, home } from "herdr";

// ── Layout names ───────────────────────────────────────────────────────────
// The dx suite's layouts. Mods compare shared("layout") against these.
export const LAYOUT = { main: "dx-main", vault: "dx-vault", zen: "dx-zen" };

// ── Colours ────────────────────────────────────────────────────────────────
// The active dx theme's palette: shared "dx.colors" (set by the statusline
// theme switcher, ⌃␣ T; persisted in shared.json), falling back to Catppuccin
// Macchiato. Every theme fills these Catppuccin slot names.
// Read `C.x` at render time, not in module-level constants, so colours follow
// a theme switch live.
export const MACCHIATO = {"rosewater": "#f4dbd6", "flamingo": "#f0c6c6", "pink": "#f5bde6", "mauve": "#c6a0f6", "red": "#ed8796", "maroon": "#ee99a0", "peach": "#f5a97f", "yellow": "#eed49f", "green": "#a6da95", "teal": "#8bd5ca", "sky": "#91d7e3", "sapphire": "#7dc4e4", "blue": "#8aadf4", "lavender": "#b7bdf8", "text": "#cad3f5", "subtext1": "#b8c0e0", "subtext0": "#a5adcb", "overlay2": "#939ab7", "overlay1": "#8087a2", "overlay0": "#6e738d", "surface2": "#5b6078", "surface1": "#494d64", "surface0": "#363a4f", "base": "#24273a", "mantle": "#1e2030", "crust": "#181926", "hover": "#363a4f99"};
export const C = new Proxy(MACCHIATO, { get: (t, k) => { try { return (shared("dx.colors") ?? {})[k] ?? t[k]; } catch { return t[k]; } } });
// The UI kit rejects the name "transparent".
export const T = "#00000000";

// This mod's own icon: ICON("x") -> "mods/<this mod>/x.svg". MOD is injected by sync.sh.
export const ICON = (n) => `mods/${MOD}/${n}.svg`;

// ── Small UI pieces ────────────────────────────────────────────────────────
// "Thinking" indicator: three bars pulsing at different speeds. Native loops
// only (no timers), so it costs nothing idle. loading=true: greys.
export function pulse(size = 12, loading = false) {
  const colors = loading ? [C.overlay0, C.overlay1, C.overlay0] : [C.mauve, C.pink, C.blue];
  const bar = (c, period) => div().w(Math.max(2, Math.round(size / 5))).rounded(2).bg(c)
    .loop("height", { from: Math.round(size * 0.3), to: size, period, easing: "ease-in-out" });
  return h_flex().flex_none().w(size).h(size).gap(Math.max(1, Math.round(size / 8))).items_center().justify_center()
    .child(bar(colors[0], 640)).child(bar(colors[1], 820)).child(bar(colors[2], 560));
}

// A pane/agent icon from live data ({icon, tint}): tinted svg or full-colour image.
export function paneIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// ── Layout tree ────────────────────────────────────────────────────────────
// Node with `id` in a layout tree (default: the shown layout).
export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Sidebar collapsed to the rail? (layout id "sidebar")
export const narrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the
// width it had (shared "sidebar.width").
export function toggleSidebar() {
  const wasNarrow = narrow();
  if (!wasNarrow) setShared("sidebar.width", findNode(layout(), "sidebar")?.size?.px);
  run("layout.resize", { id: "sidebar", px: wasNarrow ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// ── State ──────────────────────────────────────────────────────────────────
// setShared redraws the whole window; skip it when the value is unchanged.
export function setSharedIfChanged(key, value) {
  try { if (JSON.stringify(shared(key)) === JSON.stringify(value)) return false; } catch {}
  setShared(key, value);
  return true;
}

// ── Text / time ────────────────────────────────────────────────────────────
// Relative age of an ISO string or ms timestamp: "now", "5m", "3h", "2d", "1w".
// opts.now: label under a minute ("now"); opts.date: after 30 days show the
// date (YYYY-MM-DD) instead of weeks.
export function ago(t, { now = "now", date = false } = {}) {
  const ms = typeof t === "number" ? t : Date.parse(t);
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return now;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (date && s >= 86400 * 30) return new Date(ms).toISOString().slice(0, 10);
  if (date || s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 7))}w`;
}

// ── Obsidian vaults ────────────────────────────────────────────────────────
// Vault roots come from Obsidian's own obsidian.json; dx-vault publishes them
// as shared "dx-vault.roots" [{name, path}]. Until it has, a folder in iCloud's
// Obsidian container counts as a vault too.
const ICLOUD_VAULT = /^(.*\/iCloud~md~obsidian\/Documents\/([^/]+))(?:\/(.*))?$/;
// path -> {name, root, rel} (rel "" for the root itself), or null.
export function vaultOf(path) {
  if (!path) return null;
  for (const r of shared("dx-vault.roots") ?? []) {
    if (path === r.path || path.startsWith(`${r.path}/`)) return { name: r.name, root: r.path, rel: path.slice(r.path.length + 1) };
  }
  const m = ICLOUD_VAULT.exec(path);
  return m ? { name: m[2], root: m[1], rel: m[3] ?? "" } : null;
}
export const isVaultFolder = (folder) => Boolean(vaultOf(folder));

// True when a program isn't on Herdr's PATH. A found program is remembered
// for the session; a missing one is looked for again on the next call.
const toolFound = new Set();
export async function missing(name) {
  if (toolFound.has(name)) return false;
  const r = await exec("sh", ["-c", 'command -v "$1"', "sh", name]).catch(() => ({ code: 1 }));
  if (r.code === 0) toolFound.add(name);
  return r.code !== 0;
}

// "~/x" -> "<home>/x".
export const expandHome = (p, homeDir) => (p?.startsWith("~/") ? `${homeDir}${p.slice(1)}` : p === "~" ? homeDir : p);

// ── Platform (macOS and Linux) ─────────────────────────────────────────────
// Shell snippets get values as "$1"…, never spliced in.
export const isMac = () => (window()?.platform ?? "macos") === "macos";

// Copy text to the clipboard: pbcopy, wl-copy, xclip or xsel. False if none worked.
const COPY_SH = 'if command -v pbcopy >/dev/null; then c=pbcopy; elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then c=wl-copy; ' +
  'elif command -v xclip >/dev/null; then c="xclip -selection clipboard"; elif command -v xsel >/dev/null; then c="xsel -b -i"; else exit 3; fi; printf %s "$1" | $c';
export const copyText = (text) => exec("sh", ["-c", COPY_SH, "sh", String(text)]).then((r) => r.code === 0, () => false);

// Open a link or file with the system's opener (open / xdg-open). Links from
// outside (calendar invites, notes, APIs) go through openUrl: web and mail only.
const OPEN_SH = 'if [ "$(uname)" = Darwin ]; then exec open "$1"; else exec xdg-open "$1" >/dev/null 2>&1; fi';
export const openPath = (target) => exec("sh", ["-c", OPEN_SH, "sh", String(target)]).then((r) => r.code === 0, () => false);
export const openUrl = (url) => (/^(https?|mailto):/i.test(String(url ?? "")) ? openPath(url) : Promise.resolve(false));

// argv for a terminal running `script` in the person's login shell (their PATH,
// aliases' tools), with args as $1…. A shell that isn't POSIX (fish, nu) gets
// a login sh instead.
const LOGIN_SH = 'case "${SHELL##*/}" in bash|zsh|ksh|dash|sh) s=$SHELL ;; *) s=/bin/sh ;; esac; exec "$s" -lc "$0" "$@"';
export const loginArgv = (script, ...args) => ["sh", "-c", LOGIN_SH, script, "sh", ...args.map(String)];
// argv for an interactive login shell (scratch shells).
export const shellArgv = () => ["sh", "-c", 'exec "${SHELL:-/bin/sh}" -l'];

// Prefix for scripts that print "<mtime seconds> <path>" with `stat $SF "$SFMT"`
// (GNU stat -c, BSD stat -f).
export const STAT_SH = 'if stat -c %Y / >/dev/null 2>&1; then SF=-c SFMT="%Y %n"; else SF=-f SFMT="%m %N"; fi; ';

// Obsidian's own vault list (obsidian.json): macOS, Linux, Flatpak and Snap installs.
export async function obsidianConfig() {
  const h = home();
  for (const p of [`${h}/Library/Application Support/obsidian/obsidian.json`, `${h}/.config/obsidian/obsidian.json`,
    `${h}/.var/app/md.obsidian.Obsidian/config/obsidian/obsidian.json`, `${h}/snap/obsidian/current/.config/obsidian/obsidian.json`]) {
    const raw = await readTextFile(p).catch(() => null);
    if (raw) { try { return JSON.parse(raw); } catch { return {}; } }
  }
  return null;
}

// Wait without spawning `sleep`: await sleep(cx, 200).
export const sleep = (cx, ms) => new Promise((r) => cx.timer.after(ms, () => r()));

// ── Side panel focus ───────────────────────────────────────────────────────
// Focus look for side panels: while focused the panel becomes a card like a
// focused pane (pane background + accent border, same radius); otherwise it
// sits flat on the chrome. The 1px border is always there (transparent when
// unfocused) so nothing shifts. Use on the root: panelCard(v_flex()..., active).
export function panelCard(el, active) {
  const t = theme();
  return el.rounded(11).border_1()
    .border_color(active ? (t.accent ?? C.mauve) : T)
    .bg(active ? (t.background ?? C.base) : C.mantle);
}

// GPUI has no blur event for a script's focus handle, so a panel drawn as
// focused wouldn't redraw when the keyboard leaves. While it's focused, check
// every 150ms and redraw once it isn't (stops itself; nothing runs otherwise).
export function watchBlur(view, cx, active) {
  if (!active || view.blurWatch) return;
  view.blurWatch = true;
  const tick = (cx) => {
    if (view.handle.is_focused()) return cx.timer.after(150, tick);
    view.blurWatch = false;
    cx.notify();
  };
  cx.timer.after(150, tick);
}
