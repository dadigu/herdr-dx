// The note view's body: Obsidian Markdown split into blocks. Plain Markdown
// goes to TextView; the Obsidian-only parts are drawn here:
//   callouts (> [!type] title, foldable with +/-), tasks (click toggles, saved
//   to the file), ![[note]] / ![[note#Heading]] embeds, ![[image.png|300]] and
//   ![](local.png) images, ```dataview LIST/TABLE/TASK``` queries, ```base```
//   blocks (Obsidian Bases, read-only table: filters, columns, sort, limit), footnotes,
//   ==highlight== and #tags.
// Slow things (images, embedded notes, the vault's frontmatter index for
// Dataview) load once into view.assets and redraw when ready.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { exec, readTextFile, writeTextFile, appHome } from "herdr";
import { C, T, resolveLink, setOpenNote, noteName } from "./lib.js";
import { mdCode, mdCodeState } from "./kit-markdown.js";

export const LINK_HOST = "https://vault.note/";
const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

// ---- text ----

export function frontmatter(text) {
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!fm) return { props: null, body: text, offset: 0 };
  const props = fm[1].split("\n").map((l) => /^([\w-]+):\s*(.*)$/.exec(l)).filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^\[|\]$/g, "")]).filter(([, v]) => v);
  return { props, body: text.slice(fm[0].length), offset: fm[0].split("\n").length - 1 };
}

const SUP = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
const sup = (s) => (/^\d+$/.test(s) ? [...s].map((c) => SUP[c]).join("") : `^${s}`);

// Obsidian inline syntax -> Markdown TextView understands (not inside `code`).
function inline(md) {
  return md.split(/(`[^`\n]*`)/).map((part, i) => {
    if (i % 2) return part;
    return part
      .replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g, (_m, name) => `*↪ ${name.trim()}*`)
      .replace(/\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_m, name, _h, alias) => `[${(alias ?? name).trim()}](${LINK_HOST}${encodeURIComponent(name.trim())})`)
      .replace(/==([^=\n]+)==/g, "**$1**")
      .replace(/(^|[\s(])#([A-Za-z][\w/-]*)/g, "$1`#$2`")
      .replace(/\[\^(\w+)\](?!:)/g, (_m, id) => sup(id));
  }).join("");
}

// ---- blocks ----

// A note's frontmatter + blocks, parsed once per text (render runs on every
// scroll tick). Small cache on the view, keyed by the text itself.
export function parsed(view, text) {
  view.parsed ??= new Map();
  let p = view.parsed.get(text);
  if (!p) {
    const fm = frontmatter(text);
    p = { props: fm.props, ...parse(fm.body, fm.offset) };
    if (view.parsed.size > 40) view.parsed.clear();
    view.parsed.set(text, p);
  }
  return p;
}

// [{type: "md"|"callout"|"tasks"|"embed"|"image"|"dataview", ...}], plus footnotes.
function parse(body, offset) {
  const lines = body.split("\n");
  const out = [];
  const notes = [];
  let md = [];
  const flush = () => { if (md.join("").trim()) out.push({ type: "md", text: md.join("\n") }); md = []; };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^(\s*)(```+|~~~+)\s*(\w*)/.exec(l);
    if (fence) {
      const close = fence[2];
      const start = i;
      while (++i < lines.length && !lines[i].trim().startsWith(close));
      const lang = fence[3].toLowerCase();
      if (lang === "dataview") { flush(); out.push({ type: "dataview", query: lines.slice(start + 1, i).join("\n") }); }
      else if (lang === "base") { flush(); out.push({ type: "base", src: lines.slice(start + 1, i).join("\n") }); }
      else { flush(); out.push({ type: "code", lang, code: lines.slice(start + 1, i).join("\n") }); }
      continue;
    }
    const co = /^>\s*\[!([\w-]+)\]([+-]?)\s*(.*)$/.exec(l);
    if (co) {
      flush();
      const bodyLines = [];
      while (i + 1 < lines.length && /^>/.test(lines[i + 1])) bodyLines.push(lines[++i].replace(/^>\s?/, ""));
      out.push({ type: "callout", kind: co[1].toLowerCase(), fold: co[2], title: co[3], body: bodyLines.join("\n"), line: offset + i });
      continue;
    }
    const task = /^(\s*)[-*+] \[([ xX/-])\] (.*)$/.exec(l);
    if (task) {
      flush();
      const last = out[out.length - 1];
      const item = { indent: task[1].replace(/\t/g, "    ").length, done: task[2] !== " ", text: task[3], line: offset + i };
      if (last?.type === "tasks" && last.end === i - 1) { last.items.push(item); last.end = i; }
      else out.push({ type: "tasks", items: [item], end: i });
      continue;
    }
    const emb = /^\s*!\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]\s*$/.exec(l);
    if (emb) {
      flush();
      const name = emb[1].trim();
      out.push(IMG.test(name) ? { type: "image", name, width: Number(emb[3]) || null } : { type: "embed", name, section: emb[2]?.slice(1) ?? null });
      continue;
    }
    const mdImg = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(l);
    if (mdImg && !/^https?:/.test(mdImg[2]) && IMG.test(mdImg[2])) {
      flush();
      out.push({ type: "image", name: decodeURIComponent(mdImg[2]), width: Number(/\|(\d+)$/.exec(mdImg[1])?.[1]) || null });
      continue;
    }
    const fn = /^\[\^(\w+)\]:\s*(.*)$/.exec(l);
    if (fn) { notes.push({ id: fn[1], text: fn[2] }); continue; }
    md.push(l);
  }
  flush();
  return { blocks: out, notes };
}

// ---- assets: load once, redraw when ready ----

function asset(view, cx, key, load) {
  view.assets ??= new Map();
  const a = view.assets.get(key);
  if (a) return a.value;
  view.assets.set(key, { value: undefined });
  cx.spawn(async (cx) => {
    let value = null;
    try { value = await load(); } catch (e) { value = { error: String(e.message ?? e) }; }
    view.assets.set(key, { value });
    cx.notify();
  });
  return undefined;
}

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// Finds an image the way Obsidian does (relative to the note, the vault root,
// else by file name anywhere), copies it under the app folder (image() only
// reads from there) and measures it.
async function loadImage(v, rel, name) {
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ".";
  // $4: the file name with find's glob characters escaped ([, ], *, ?, \\).
  const pattern = name.split("/").pop().replace(/[[\]*?\\]/g, "\\$&");
  const script = `cd "$1" || exit 1
for p in "$2/$3" "$3"; do [ -f "$p" ] && { echo "$PWD/$p"; exit 0; }; done
find "$PWD" \\( -name .obsidian -o -name .trash \\) -prune -o -type f -name "$4" -print | head -1`;
  const found = (await exec("sh", ["-c", script, "sh", v.path, dir, name, pattern])).stdout.trim();
  if (!found) return { error: `not found: ${name}` };
  const ext = found.split(".").pop().toLowerCase();
  const rel2 = `data/dx-vault/img/${hash(found)}.${ext}`;
  const dest = `${appHome()}/${rel2}`;
  const r = await exec("sh", ["-c", `mkdir -p "$(dirname "$2")" && cp -p "$1" "$2" && { if command -v sips >/dev/null; then sips -g pixelWidth -g pixelHeight "$2" 2>/dev/null | awk '/pixel/ {print $2}'; elif command -v magick >/dev/null; then magick identify -format '%w\\n%h\\n' "$2[0]" 2>/dev/null; elif command -v identify >/dev/null; then identify -format '%w\\n%h\\n' "$2[0]" 2>/dev/null; fi; }; find "$(dirname "$2")" -type f -mtime +30 -delete 2>/dev/null; :`, "sh", found, dest]);
  const [w, h] = r.stdout.trim().split("\n").map(Number);
  return { src: rel2, w: w || 600, h: h || 400, path: found };
}

// ---- dataview ----

async function loadMeta(v) {
  const r = await exec("python3", [`${appHome()}/mods/dx-vault/meta.py`, v.path]);
  return r.stdout.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function parseQuery(q) {
  const s = q.replace(/\s+/g, " ").trim();
  const m = /^(LIST|TABLE|TASK)\b\s*(WITHOUT ID\s*)?(.*?)(?:\s*\bFROM\s+(.*?))?(?:\s+WHERE\s+(.*?))?(?:\s+SORT\s+(.*?))?(?:\s+LIMIT\s+(\d+))?$/i.exec(s);
  if (!m) return null;
  const fields = m[3].trim() ? m[3].split(/,(?![^(]*\))/).map((f) => {
    const as = /^(.*?)\s+AS\s+"?([^"]+)"?$/i.exec(f.trim());
    return as ? { expr: as[1].trim(), label: as[2] } : { expr: f.trim(), label: f.trim() };
  }) : [];
  return { type: m[1].toUpperCase(), noId: Boolean(m[2]), fields, from: m[4]?.trim() ?? "", where: m[5]?.trim() ?? "", sort: m[6]?.trim() ?? "", limit: m[7] ? Number(m[7]) : null };
}

function field(n, expr) {
  const f = expr.trim();
  switch (f) {
    case "file.name": case "file.link": return noteName(n.rel);
    case "file.path": return n.rel;
    case "file.folder": return n.rel.includes("/") ? n.rel.slice(0, n.rel.lastIndexOf("/")) : "";
    case "file.mtime": case "file.mday": return new Date(n.mtime);
    case "file.ctime": case "file.cday": return new Date(n.ctime ?? n.mtime);
    case "file.tags": case "tags": return n.tags.map((t) => `#${t}`);
  }
  const k = Object.keys(n.fm).find((x) => x.toLowerCase() === f.toLowerCase());
  return k ? n.fm[k] : null;
}

function literal(s) {
  const t = s.trim();
  if (/^".*"$/.test(t)) return t.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^(true|false)$/i.test(t)) return t.toLowerCase() === "true";
  const d = /^date\((.+)\)$/i.exec(t);
  if (d) {
    const a = d[1].trim().toLowerCase();
    const now = new Date();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (a === "today") return day;
    if (a === "now") return now;
    if (a === "yesterday") return new Date(day - 864e5);
    if (a === "tomorrow") return new Date(+day + 864e5);
    return localDate(a);
  }
  return t;
}

function localDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str).trim());
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(str);
}
const comparable = (x, like) => (like instanceof Date && typeof x === "string" ? localDate(x) : x);
function cmp(a, b) {
  if (a instanceof Date || b instanceof Date) return +a - +b;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a ?? "").localeCompare(String(b ?? ""));
}

function condition(n, c) {
  const t = c.trim().replace(/^\((.*)\)$/, "$1");
  const contains = /^(!)?\s*contains\(\s*([\w.]+)\s*,\s*(.+)\)$/i.exec(t);
  if (contains) {
    const val = field(n, contains[2]), lit = String(literal(contains[3]));
    const hit = Array.isArray(val) ? val.some((x) => String(x).replace(/^#/, "") === lit.replace(/^#/, "")) : String(val ?? "").includes(lit);
    return contains[1] ? !hit : hit;
  }
  const op = /^([\w.]+)\s*(!=|<=|>=|=|<|>)\s*(.+)$/.exec(t);
  if (op) {
    const lit = literal(op[3]);
    let val = field(n, op[1]);
    if (Array.isArray(val)) val = val.join(", ");
    val = comparable(val, lit);
    if (val == null) return op[2] === "!=";
    const d = cmp(val, lit);
    return { "=": d === 0, "!=": d !== 0, "<": d < 0, ">": d > 0, "<=": d <= 0, ">=": d >= 0 }[op[2]];
  }
  const neg = /^!\s*([\w.]+)$/.exec(t);
  const v = field(n, neg ? neg[1] : t);
  const truthy = Array.isArray(v) ? v.length > 0 : Boolean(v);
  return neg ? !truthy : truthy;
}

// "a and b or c", left to right (enough for everyday queries).
function boolChain(text, test) {
  const parts = text.split(/\s+(and|or)\s+/i);
  let acc = test(parts[0]);
  for (let i = 1; i < parts.length; i += 2) acc = parts[i].toLowerCase() === "and" ? acc && test(parts[i + 1]) : acc || test(parts[i + 1]);
  return acc;
}

function source(n, s) {
  const neg = s.trim().startsWith("-");
  const t = s.trim().replace(/^-/, "");
  let hit;
  if (t.startsWith("#")) { const tag = t.slice(1); hit = n.tags.some((x) => x === tag || x.startsWith(`${tag}/`)); }
  else { const f = t.replace(/^"|"$/g, "").replace(/\/$/, ""); hit = n.rel === `${f}.md` || n.rel.startsWith(`${f}/`); }
  return neg ? !hit : hit;
}

// The frontmatter index with each note's mtime from the live note index.
function withMtime(meta, notes) {
  const mt = new Map(notes.map((n) => [n.rel, n.mtime]));
  return meta.map((m) => ({ ...m, mtime: mt.get(m.rel) ?? m.ctime }));
}

function runQuery(q, meta, notes) {
  let rows = withMtime(meta, notes);
  if (q.from) rows = rows.filter((n) => boolChain(q.from, (s) => source(n, s)));
  if (q.where) rows = rows.filter((n) => boolChain(q.where, (c) => condition(n, c)));
  const sorts = q.sort ? q.sort.split(",").map((s) => { const m = /^(.*?)(?:\s+(ASC|DESC|ASCENDING|DESCENDING))?$/i.exec(s.trim()); return { f: m[1], desc: /^desc/i.test(m[2] ?? "") }; }) : [{ f: "file.name", desc: false }];
  rows.sort((a, b) => {
    for (const s of sorts) { const d = cmp(field(a, s.f), field(b, s.f)); if (d) return s.desc ? -d : d; }
    return 0;
  });
  return q.limit ? rows.slice(0, q.limit) : rows;
}

const fmtDate = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const show = (x) => (x == null ? "–" : x instanceof Date ? fmtDate(x) : Array.isArray(x) ? x.join(", ") : String(x));

// ---- Dataview TASK ----

// Tasks of the notes a TASK query reads, shaped like notes so condition()/field()
// work: fm holds text, status, completed and inline fields ([key:: value] / (key:: value)).
const TASK_LINE = /^(\s*)[-*+] \[(.)\] (.*)$/;
const INLINE_FIELD = /[[(]([\w-]+)::\s*([^\])]*)[\])]/g;
async function loadTasks(v, files) {
  const out = [];
  for (const rel of files.slice(0, 60)) {
    let text;
    try { text = await readTextFile(`${v.path}/${rel}`); } catch { continue; }
    frontmatter(text).body.split("\n").forEach((l) => {
      const m = TASK_LINE.exec(l);
      if (!m) return;
      const fm = { status: m[2], completed: /[xX]/.test(m[2]), text: m[3] };
      for (const f of m[3].matchAll(INLINE_FIELD)) fm[f[1]] = f[2].trim();
      out.push({ rel, fm, tags: [], task: true });
    });
  }
  return out;
}

// ---- Obsidian Bases (```base``` blocks) ----

// Just enough YAML for a base: nested maps and lists, scalars, "quoted" strings.
function yaml(src) {
  const lines = src.split("\n").filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => ({ ind: l.search(/\S/), t: l.trim() }));
  let i = 0;
  const scalar = (x) => {
    const t = x.trim();
    if (/^".*"$|^'.*'$/.test(t)) return t.slice(1, -1);
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (t === "true" || t === "false") return t === "true";
    return t;
  };
  const block = (ind) => {
    if (i >= lines.length) return null;
    if (lines[i].t.startsWith("- ") || lines[i].t === "-") {
      const arr = [];
      while (i < lines.length && lines[i].ind === ind && (lines[i].t.startsWith("- ") || lines[i].t === "-")) {
        const rest = lines[i].t.slice(1).trim();
        if (/^[\w.-]+:(\s|$)/.test(rest) && !/^\w+\(/.test(rest)) {
          // "- key: v" starts a map whose other keys sit at ind + 2
          lines[i] = { ind: ind + 2, t: rest };
          arr.push(block(ind + 2));
        } else {
          i++;
          arr.push(rest ? scalar(rest) : block(lines[i]?.ind ?? ind + 2));
        }
      }
      return arr;
    }
    const obj = {};
    while (i < lines.length && lines[i].ind === ind && !lines[i].t.startsWith("- ")) {
      const m = /^([^:]+):\s*(.*)$/.exec(lines[i].t);
      i++;
      if (!m) continue;
      if (m[2]) obj[m[1].trim()] = scalar(m[2]);
      else obj[m[1].trim()] = i < lines.length && lines[i].ind >= ind ? (lines[i].ind > ind || lines[i].t.startsWith("- ") ? block(lines[i].ind) : null) : null;
    }
    return obj;
  };
  return block(lines[0]?.ind ?? 0) ?? {};
}

// Bases names: note.x / x = frontmatter, file.* = file facts.
const baseProp = (p) => String(p).trim().replace(/^note\./, "");
function baseExpr(n, e) {
  const t = String(e).trim();
  const neg = /^!\s*(.*)$/.exec(t);
  if (neg) return !baseExpr(n, neg[1]);
  const fn = /^file\.(inFolder|hasTag|hasLink)\(\s*"([^"]*)"\s*\)$/.exec(t);
  if (fn) {
    if (fn[1] === "inFolder") { const f = fn[2].replace(/\/$/, ""); return n.rel.startsWith(`${f}/`); }
    if (fn[1] === "hasTag") return n.tags.some((x) => x === fn[2].replace(/^#/, "") || x.startsWith(`${fn[2].replace(/^#/, "")}/`));
    return false;
  }
  const has = /^([\w.]+)\.contains\(\s*(.+)\)$/.exec(t);
  if (has) return condition(n, `contains(${baseProp(has[1])}, ${has[2]})`);
  const op = /^([\w.]+)\s*(==|!=|<=|>=|<|>)\s*(.+)$/.exec(t);
  if (op) return condition(n, `${baseProp(op[1])} ${op[2] === "==" ? "=" : op[2]} ${op[3]}`);
  return condition(n, baseProp(t));
}
function baseFilter(n, f) {
  if (f == null) return true;
  if (typeof f !== "object") return baseExpr(n, f);
  if (Array.isArray(f)) return f.every((x) => baseFilter(n, x));
  if (f.and) return f.and.every((x) => baseFilter(n, x));
  if (f.or) return f.or.some((x) => baseFilter(n, x));
  if (f.not) return !f.not.some((x) => baseFilter(n, x));
  return true;
}
function runBase(base, meta, notes) {
  const view = (base.views ?? [])[0] ?? {};
  let rows = withMtime(meta, notes).filter((n) => baseFilter(n, base.filters) && baseFilter(n, view.filters));
  const sorts = (view.sort ?? []).map((s) => ({ f: baseProp(s.property ?? s), desc: /^desc/i.test(s.direction ?? "") }));
  if (!sorts.length) sorts.push({ f: "file.name", desc: false });
  // Empty values (incl. unrendered template placeholders like {{date}}) sort last either way, as in Obsidian.
  const empty = (x) => x == null || x === "" || (Array.isArray(x) && !x.length) || /^\{\{.*\}\}$/.test(String(x));
  rows.sort((a, b) => {
    for (const s of sorts) {
      const x = field(a, s.f), y = field(b, s.f);
      if (empty(x) || empty(y)) { if (empty(x) !== empty(y)) return empty(x) ? 1 : -1; continue; }
      const d = cmp(x, y); if (d) return s.desc ? -d : d;
    }
    return 0;
  });
  const cols = (view.order ?? ["file.name"]).map(baseProp);
  return { rows: view.limit ? rows.slice(0, view.limit) : rows, cols, name: view.name ?? "Base", type: view.type ?? "table" };
}
const BASE_LABEL = { "file.name": "file name", "file.mtime": "modified time", "file.ctime": "created time", "file.path": "path", "file.folder": "folder", "file.tags": "tags" };
const fmtDateTime = (d) => `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${(d.getHours() % 12) || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;

// ---- drawing ----

const CALLOUT = {
  note: ["blue", "✎"], info: ["blue", "ℹ"], todo: ["blue", "☐"],
  abstract: ["teal", "≡"], summary: ["teal", "≡"], tldr: ["teal", "≡"],
  tip: ["teal", "✦"], hint: ["teal", "✦"], important: ["teal", "✦"],
  success: ["green", "✓"], check: ["green", "✓"], done: ["green", "✓"],
  question: ["peach", "?"], help: ["peach", "?"], faq: ["peach", "?"],
  warning: ["yellow", "⚠"], caution: ["yellow", "⚠"], attention: ["yellow", "⚠"],
  failure: ["red", "✕"], fail: ["red", "✕"], missing: ["red", "✕"],
  danger: ["red", "⚡"], error: ["red", "⚡"], bug: ["red", "⚡"],
  example: ["mauve", "☰"], quote: ["overlay2", "❝"], cite: ["overlay2", "❝"],
};

// The vault's frontmatter index (shared by Dataview and Bases), reloaded when the note list changes.
function vaultMeta(view, cx, v) {
  view.dvMeta ??= new Map();
  const m = view.dvMeta.get(v.path);
  if ((!m || m.notes !== view.notes) && !m?.loading) {
    const notesRef = view.notes;
    view.dvMeta.set(v.path, { ...(m ?? {}), loading: true });
    cx.spawn(async (cx) => {
      const list = await loadMeta(v).catch(() => []);
      view.dvMeta.set(v.path, { list, notes: notesRef, loading: false, tasks: new Map() });
      cx.notify();
    });
  }
  return m?.list ? m : null;
}

const link = (label, onClick, id) => div().id(id).text_color(C.blue).cursor_pointer().hover((s) => s.text_color(C.sapphire)).on_click(onClick).child(label);

export function renderBody(view, cx, v, rel, text, depth = 0) {
  const { blocks, notes } = parsed(view, text);
  const key = `${rel}:${depth}`;
  const md = (b, i) => TextView.markdown(`md-${key}-${i}`, b.inl ??= inline(b.text)).selectable(true).on_link_click((url, cx) => { view.follow(url); cx.notify(); });
  const open = (r) => () => setOpenNote(v, r);
  const out = blocks.map((b, i) => {
    if (b.type === "md") return md(b, i);

    // Fenced code: highlighted by the shared kit's code view. Its state can't
    // be made during render, so it's made on a timer tick (kept per code
    // text); plain lines until then.
    if (b.type === "code") {
      view.codeStates ??= new Map();
      const ck = hash(`${b.lang}\n${b.code}`);
      if (!view.codeStates.has(ck)) {
        view.codeStates.set(ck, null);
        cx.timer.after(0, (cx) => { try { view.codeStates.set(ck, mdCodeState(b.lang, b.code)); } catch { /* stays plain */ } cx.notify(); });
      }
      return mdCode(`code-${key}-${i}`, b.lang, b.code, view.codeStates.get(ck));
    }

    if (b.type === "callout") {
      const [col, icon] = CALLOUT[b.kind] ?? CALLOUT.note;
      const color = C[col];
      view.folds ??= new Map();
      const fk = `${key}:${i}`;
      const folded = view.folds.has(fk) ? view.folds.get(fk) : b.fold === "-";
      const title = b.title || b.kind[0].toUpperCase() + b.kind.slice(1);
      return v_flex().id(`co-${key}-${i}`).rounded(8).bg(`${color}14`).border_l(3).border_color(color).px(12).py(9).gap(6)
        .child(h_flex().id(`cot-${key}-${i}`).gap(8).items_center().when(Boolean(b.fold), (el) => el.cursor_pointer().on_click((_e, cx) => { view.folds.set(fk, !folded); cx.notify(); }))
          .child(div().flex_none().w(14).text_color(color).font_weight(700).child(icon))
          .child(div().flex_1().font_weight(700).text_color(color).child(title))
          .when(Boolean(b.fold), (el) => el.child(div().flex_none().text_color(C.overlay1).child(folded ? "›" : "⌄"))))
        .when(!folded && b.body.trim().length > 0, (el) => el.child(renderBody(view, cx, v, `${rel}#co${i}`, b.body, depth + 1)));
    }

    if (b.type === "tasks") {
      return v_flex().gap(3).children(b.items.map((t, j) => {
        const box = div().flex_none().mt(3).size(14).rounded(4).border_1().border_color(t.done ? C.green : C.overlay0)
          .bg(t.done ? C.green : T).flex().items_center().justify_center()
          .when(t.done, (el) => el.child(div().text_size(10).font_weight(800).text_color(C.base).child("✓")));
        return h_flex().id(`tk-${key}-${i}-${j}`).gap(8).items_start().pl(t.indent * 5)
          .child(depth === 0 ? div().id(`tkb-${key}-${i}-${j}`).cursor_pointer().on_click((_e, cx) => toggleTask(view, cx, v, rel, t.line)).child(box) : box)
          .child(div().flex_1().min_w(0).when(t.done, (el) => el.opacity(0.55)).child(TextView.markdown(`tkt-${key}-${i}-${j}`, inline(t.done ? `~~${t.text}~~` : t.text)).on_link_click((url, cx) => { view.follow(url); cx.notify(); })));
      }));
    }

    if (b.type === "image") {
      const img = asset(view, cx, `img:${v.path}:${rel}:${b.name}`, () => loadImage(v, rel, b.name));
      if (img === undefined) return div().h(40).text_color(C.overlay1).child(`Loading ${b.name}…`);
      if (!img || img.error) return div().text_color(C.overlay0).child(`🖼 ${b.name} (${img?.error ?? "missing"})`);
      const maxW = Math.max(120, (view.viewW ?? 720) - 56 - depth * 26);
      const w = Math.min(b.width ?? img.w, img.w, maxW);
      return div().rounded(8).overflow_hidden().w(w).h(Math.round((w * img.h) / img.w)).child(image(img.src).size_full());
    }

    if (b.type === "embed") {
      const target = resolveLink(b.name, view.notes ?? []);
      const head = h_flex().id(`emh-${key}-${i}`).gap(6).items_center().text_size(11).cursor_pointer().on_click(target ? open(target.rel) : () => {})
        .child(div().text_color(C.mauve).child("↪")).child(div().text_color(C.subtext0).font_weight(600).child(`${b.name}${b.section ? ` › ${b.section}` : ""}`));
      const frame = v_flex().rounded(8).bg(C.mantle).border_l(3).border_color(`${C.mauve}99`).px(12).py(9).gap(6).child(head);
      if (!target) return frame.child(div().text_color(C.overlay0).child("Note not found."));
      if (depth > 1) return frame;
      const t = asset(view, cx, `note:${target.path}`, () => readTextFile(target.path));
      if (t === undefined) return frame.child(div().text_color(C.overlay1).child("Loading…"));
      let inner = t?.error ? `*${t.error}*` : frontmatter(t ?? "").body;
      if (b.section) inner = section(inner, b.section) ?? `*No heading “${b.section}”.*`;
      return frame.child(renderBody(view, cx, v, target.rel, inner, depth + 1));
    }

    // [[links]] inside values become clickable; other text stays plain.
    const valueCell = (x, id, blank = false) => {
      const s = blank && (x == null || (Array.isArray(x) && !x.length)) ? "" : show(x);
      if (!/\[\[/.test(s)) return div().truncate().text_color(C.subtext0).child(s);
      const parts = s.split(/(\[\[[^\]]+\]\])/).filter(Boolean);
      return h_flex().min_w(0).overflow_hidden().children(parts.map((p, k) => {
        const w = /^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]$/.exec(p);
        if (!w) return div().flex_none().text_color(C.subtext0).child(p);
        const target = resolveLink(w[1].trim(), view.notes ?? []);
        return target ? div().flex_none().child(link((w[2] ?? w[1]).trim(), open(target.rel), `${id}-${k}`)) : div().flex_none().text_color(C.subtext0).child((w[2] ?? w[1]).trim());
      }));
    };

    if (b.type === "base") {
      const frame = v_flex().rounded(8).bg(C.mantle).px(12).py(10).gap(6);
      let base;
      try { base = yaml(b.src); } catch { base = null; }
      if (!base || typeof base !== "object") return frame.child(div().text_size(11).text_color(C.overlay1).child("Couldn't read this base: O opens Obsidian."));
      const m = vaultMeta(view, cx, v);
      if (!m) return frame.child(div().text_color(C.overlay1).child("Running query…"));
      const r = runBase(base, m.list, view.notes ?? []);
      const caption = h_flex().gap(8).items_center().text_size(10.5)
        .child(div().text_color(C.subtext1).font_weight(700).child(r.name))
        .child(div().text_color(C.overlay1).child(`${r.rows.length} result${r.rows.length === 1 ? "" : "s"}`));
      if (!r.rows.length) return frame.child(caption).child(div().text_color(C.overlay0).child("No results."));
      const disp = base.properties ?? {};
      const head = (c) => disp[c]?.displayName ?? disp[`note.${c}`]?.displayName ?? BASE_LABEL[c] ?? c;
      const cell = (child, first) => div().flex_1().min_w(0).when(first, (el) => el.flex_grow(1.6)).child(child);
      const val = (n, c) => {
        if (c === "file.name") return null;
        const x = field(n, c);
        return x instanceof Date && /mtime|ctime/.test(c) ? fmtDateTime(x) : x;
      };
      return frame.child(caption)
        .child(h_flex().gap(10).pb(4).border_b(1).border_color(C.surface0).text_size(11).font_weight(700).text_color(C.subtext1)
          .children(r.cols.map((c, j) => cell(div().truncate().child(head(c)), j === 0))))
        .children(r.rows.map((n, j) => h_flex().gap(10).py(3).border_b(1).border_color(`${C.surface0}88`)
          .children(r.cols.map((c, k) => cell(c === "file.name" ? link(noteName(n.rel), open(n.rel), `bs-${key}-${i}-${j}`) : valueCell(val(n, c), `bsv-${key}-${i}-${j}-${k}`, true), k === 0)))));
    }

    if (b.type === "dataview") {
      const frame = v_flex().rounded(8).bg(C.mantle).px(12).py(10).gap(6);
      const q = parseQuery(b.query);
      if (!q) return frame.child(div().text_size(11).text_color(C.overlay1).child("Couldn't read this Dataview query.")).child(div().text_size(11).font_family("monospace").text_color(C.overlay0).child(b.query));
      const m = vaultMeta(view, cx, v);
      if (!m) return frame.child(div().text_color(C.overlay1).child("Running query…"));

      if (q.type === "TASK") {
        // Read-only: tick tasks in their own note (or Obsidian).
        const files = m.list.filter((n) => !q.from || boolChain(q.from, (s) => source(n, s))).map((n) => n.rel);
        const tk = `${q.from}`;
        if (!m.tasks.has(tk)) {
          m.tasks.set(tk, null);
          cx.spawn(async (cx) => { m.tasks.set(tk, await loadTasks(v, files).catch(() => [])); cx.notify(); });
        }
        const all = m.tasks.get(tk);
        if (!all) return frame.child(div().text_color(C.overlay1).child("Running query…"));
        const rows = runQuery({ ...q, from: "" }, all, []);
        if (!rows.length) return frame.child(div().text_color(C.overlay0).child("No tasks."));
        const pill = (k, val) => h_flex().flex_none().gap(3).items_center().text_size(10)
          .child(div().text_color(C.overlay0).child(`${k}:`))
          .child(div().px(5).rounded(4).bg(C.surface0).text_color(C.subtext0).child(val));
        return v_flex().gap(6).children(rows.map((t, j) => {
          const fields = Object.entries(t.fm).filter(([k]) => !["status", "completed", "text"].includes(k));
          const text = t.fm.text.replace(INLINE_FIELD, "").replace(/\s+$/, "");
          const done = t.fm.completed;
          return h_flex().id(`dvk-${key}-${i}-${j}`).gap(8).items_start()
            .child(div().flex_none().mt(3).size(14).rounded(4).border_1().border_color(done ? C.green : C.red).bg(done ? C.green : T))
            .child(v_flex().flex_1().min_w(0).gap(3)
              .child(TextView.markdown(`dvkt-${key}-${i}-${j}`, inline(text)).on_link_click((url, cx) => { view.follow(url); cx.notify(); }))
              .when(fields.length > 0, (el) => el.child(h_flex().gap(8).flex_wrap().children(fields.map(([k, val]) => pill(k, val))))));
        }));
      }

      const rows = runQuery(q, m.list, view.notes ?? []);
      const caption = div().text_size(10.5).text_color(C.overlay1).child(`Dataview · ${rows.length} result${rows.length === 1 ? "" : "s"}`);
      if (!rows.length) return frame.child(caption).child(div().text_color(C.overlay0).child("No results."));
      if (q.type === "LIST") {
        return frame.child(caption).children(rows.map((n, j) => h_flex().gap(8).items_center()
          .child(div().text_color(C.overlay1).child("•"))
          .child(link(noteName(n.rel), open(n.rel), `dvl-${key}-${i}-${j}`))
          .when(q.fields.length > 0, (el) => el.child(div().text_color(C.subtext0).child(`: ${show(field(n, q.fields[0].expr))}`)))));
      }
      const cols = [...(q.noId ? [] : [{ label: "File" }]), ...q.fields];
      const cell = (child, first) => div().flex_1().min_w(0).truncate().when(first, (el) => el.flex_grow(1.4)).child(child);
      return frame.child(caption)
        .child(h_flex().gap(10).pb(4).border_b(1).border_color(C.surface0).text_size(11).font_weight(700).text_color(C.subtext1)
          .children(cols.map((c, j) => cell(c.label, j === 0 && !q.noId))))
        .children(rows.map((n, j) => h_flex().gap(10).py(3).border_b(1).border_color(`${C.surface0}88`)
          .when(!q.noId, (el) => el.child(cell(link(noteName(n.rel), open(n.rel), `dvt-${key}-${i}-${j}`), true)))
          .children(q.fields.map((f, k) => cell(valueCell(field(n, f.expr), `dvv-${key}-${i}-${j}-${k}`), false)))));
    }
    return div();
  });
  if (notes.length) {
    out.push(v_flex().gap(4).pt(10).border_t(1).border_color(C.surface0).text_size(12)
      .children(notes.map((n, j) => h_flex().gap(8).items_start()
        .child(div().flex_none().w(18).text_color(C.mauve).font_weight(700).child(sup(n.id)))
        .child(div().flex_1().min_w(0).child(TextView.markdown(`fn-${key}-${j}`, inline(n.text)).on_link_click((url, cx) => { view.follow(url); cx.notify(); }))))));
  }
  return v_flex().gap(12).children(out);
}

// The lines under `heading` up to the next heading of the same or higher level.
function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => { const m = /^(#+)\s+(.*)$/.exec(l); return m && m[2].trim().toLowerCase() === heading.trim().toLowerCase(); });
  if (start < 0) return null;
  const level = /^(#+)/.exec(lines[start])[1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { const m = /^(#+)\s/.exec(lines[i]); if (m && m[1].length <= level) { end = i; break; } }
  return lines.slice(start + 1, end).join("\n");
}

function toggleTask(view, cx, v, rel, line) {
  const path = `${v.path}/${rel}`;
  const old = view.noteText;
  if (old == null) return;
  const lines = old.split("\n");
  const l = lines[line];
  if (l == null) return;
  lines[line] = l.replace(/\[([ xX/-])\]/, (_m, c) => (c === " " ? "[x]" : "[ ]"));
  const next = lines.join("\n");
  view.noteText = next;
  cx.notify();
  writeTextFile(path, next, old).catch(() => { view.noteText = old; cx.notify(); });
}
