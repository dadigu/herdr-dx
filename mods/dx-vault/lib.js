// Shared bits for the vault mod: which vaults exist, which one is shown,
// the note index, and opening/leaving vault mode.
import { exec, home, readTextFile, spaces, agents, panes, run, shared, setShared, knownAgents } from "herdr";
import { C, T, ICON, ago as kitAgo, LAYOUT, obsidianConfig, STAT_SH, expandHome } from "./kit.js";
import { config, asList } from "./kit-config.js";

export { C, T, ICON };
export const VAULT_LAYOUT = LAYOUT.vault;
// Colour names (read at render time through C, so a theme switch applies live).
const COLORS = ["blue", "green", "peach", "mauve", "teal", "pink"];

// Vaults from Obsidian's own config, so new ones show up by themselves.
export async function loadVaults() {
  const cfg = (await obsidianConfig()) ?? {};
  // dx.toml [vaults] paths: plain markdown folders, vaults without Obsidian.
  const opts = (await config()).vaults ?? {};
  const folders = [...Object.values(cfg.vaults ?? {}).map((v) => v.path), ...asList(opts.paths).map((p) => expandHome(p, home()))];
  const list = [...new Set(folders.map((p) => p.replace(/\/+$/, "")))].map((path) => ({ path, name: path.split("/").pop() }));
  // dx.toml [vaults] order (these first) and hide; the rest A–Z.
  const order = asList(opts.order), hide = new Set(asList(opts.hide));
  const shown = list.filter((v) => !hide.has(v.name));
  shown.sort((a, b) => (order.indexOf(a.name) + 1 || 99) - (order.indexOf(b.name) + 1 || 99) || a.name.localeCompare(b.name));
  const roots = shown.map(({ name, path }) => ({ name, path }));
  if (JSON.stringify(shared("dx-vault.roots")) !== JSON.stringify(roots)) setShared("dx-vault.roots", roots);
  return shown.map((v, i) => ({ ...v, get color() { return C[COLORS[i % COLORS.length]]; } }));
}

// The vault the active space is in (vault spaces start in the vault's folder).
export function currentVault(vaults) {
  const sp = spaces().find((s) => s.active);
  return vaults.find((v) => sp?.folder === v.path || sp?.folder?.startsWith(`${v.path}/`)) ?? null;
}

async function claudeArgv() {
  try {
    const a = (await knownAgents()).find((x) => /claude/i.test(`${x.key ?? ""} ${x.name ?? ""}`) && x.installed);
    if (a?.run?.length) return a.run;
  } catch {}
  return ["claude"];
}

// Shows a vault: its space (made on first use, with Claude Code running in the
// vault folder) in the vault layout. Remembers where you came from.
export async function openVault(v, layoutName) {
  if (layoutName !== VAULT_LAYOUT) {
    const sp = spaces().find((s) => s.active);
    setShared("dx-vault.back", { space: sp?.id ?? null, layout: layoutName ?? LAYOUT.main, at: Date.now() });
  }
  const existing = spaces().find((s) => s.folder === v.path);
  if (existing) run("space.select", { id: existing.id });
  else run("space.new", { name: v.name, folder: v.path, argv: await claudeArgv() });
  if (layoutName !== VAULT_LAYOUT) run("layout.switch", { name: VAULT_LAYOUT });
}

export function leaveVault() {
  const back = shared("dx-vault.back") ?? {};
  run("layout.switch", { name: back.layout && back.layout !== VAULT_LAYOUT ? back.layout : LAYOUT.main });
  if (back.space && spaces().some((s) => s.id === back.space)) run("space.select", { id: back.space });
}

// "Folder/My note.md" -> "My note"
export const noteName = (rel) => rel.split("/").pop().replace(/\.md$/, "");

// Every note in a vault with its modified time: [{ rel, path, name, mtime }].
export async function indexVault(vault) {
  const script = STAT_SH + 'cd "$1" && find . \\( -name .obsidian -o -name .trash -o -name .git -o -name node_modules \\) -prune -o -type f -name "*.md" -print0 | xargs -0 stat $SF "$SFMT"';
  const r = await exec("sh", ["-c", script, "sh", vault.path]);
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const sp = line.indexOf(" ");
    const rel = line.slice(sp + 1).replace(/^\.\//, "");
    return { rel, path: `${vault.path}/${rel}`, name: noteName(rel), mtime: Number(line.slice(0, sp)) * 1000 };
  }).sort((a, b) => a.rel.localeCompare(b.rel));
}

// Lowercase lookups per note index (built once per notes array).
const linkMaps = new WeakMap();
function linkMap(notes) {
  let m = linkMaps.get(notes);
  if (!m) {
    m = { rel: new Map(), name: new Map() };
    for (const n of notes) {
      const r = n.rel.replace(/\.md$/, "").toLowerCase(), nm = n.name.toLowerCase();
      if (!m.rel.has(r)) m.rel.set(r, n);
      if (!m.name.has(nm)) m.name.set(nm, n);
    }
    linkMaps.set(notes, m);
  }
  return m;
}

// Obsidian's link resolution, roughly: exact relative path, else by file name.
export function resolveLink(target, notes) {
  const low = target.trim().replace(/\.md$/, "").toLowerCase();
  const m = linkMap(notes);
  return m.rel.get(low) ?? m.name.get(low) ?? notes.find((n) => n.rel.toLowerCase().endsWith(`/${low}.md`)) ?? null;
}

export function obsidianUri(vault, rel) {
  return `obsidian://open?vault=${encodeURIComponent(vault.name)}&file=${encodeURIComponent(rel.replace(/\.md$/, ""))}`;
}

// "5m", "3h", "12d"; after 30 days the date.
export const ago = (ms) => kitAgo(ms, { date: true });

// The open note per vault lives in shared state so every copy agrees.
export const openNote = (vault) => (shared("dx-vault.open") ?? {})[vault?.path] ?? null;
export function setOpenNote(vault, rel) {
  const all = { ...(shared("dx-vault.open") ?? {}) };
  all[vault.path] = rel;
  setShared("dx-vault.open", all);
}

// A vault's space, its agent (Claude running) and its terminal: the agent's,
// else the first shell in the space.
export function vaultTerminal(path) {
  const sp = spaces().find((s) => s.folder === path);
  if (!sp) return { space: null, agent: null };
  const agent = agents().find((a) => a.space === sp.id) ?? null;
  const tabs = new Set((sp.tabs ?? []).map((t) => t.id));
  const pane = panes().find((p) => tabs.has(p.tab) && p.terminal);
  return { space: sp, agent, terminal: agent?.address ?? pane?.terminal, pane: agent?.pane ?? pane?.pane };
}
