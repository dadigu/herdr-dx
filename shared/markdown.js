// ── Markdown with highlighted code blocks ──────────────────────────────────
// TextView.markdown has no syntax highlighting, so fenced code blocks are cut
// out and drawn with a read-only Editor (the Files panel's code view) in
// Catppuccin colours; the prose between them stays TextView.
//
//   const doc = mdPrepare(markdown, old)   // outside render (EditorState needs
//                                          // a live host call); reuses old's
//                                          // states when the text is unchanged
//   mdRender(id, doc, { selectable })      // in render
//   mdRelease(doc)                         // when the doc is dropped
//
// `mdSplit(markdown)` is the splitter alone, for renderers (the vault) that
// handle their own blocks and only want `mdCode(...)` for the code ones.
import { div } from "gpui-kit";
import { h_flex, v_flex, TextView, Editor, EditorState } from "gpui-base";
import { settings } from "herdr";
import { C, copyText } from "./kit.js";

// Fence info string -> the Editor's language name.
const LANG = {
  ts: "js", tsx: "js", typescript: "js", javascript: "js", jsx: "js", mjs: "js", cjs: "js", vue: "html", svelte: "html",
  sh: "bash", shell: "bash", zsh: "bash", console: "bash", yml: "yaml", toml: "yaml", jsonc: "json", py: "python", rs: "rust", golang: "go",
};
const SYNTAX = () => ({
  keyword: C.mauve, string: C.green, comment: C.overlay1, function: C.blue, type: C.yellow, number: C.peach,
  constant: C.peach, boolean: C.peach, variable: C.text, operator: C.sky, punctuation: C.overlay2, "string.escape": C.pink,
});

// [{ kind: "md", text } | { kind: "code", lang, code }]
export function mdSplit(md) {
  const out = [];
  let prose = [], code = null;
  const flush = () => { if (prose.join("\n").trim()) out.push({ kind: "md", text: prose.join("\n") }); prose = []; };
  for (const line of (md ?? "").replace(/\r\n/g, "\n").split("\n")) {
    if (code) {
      if (line.trim().startsWith(code.fence) && !line.trim().slice(code.fence.length).trim()) { out.push({ kind: "code", lang: code.lang, code: code.lines.join("\n") }); code = null; }
      else code.lines.push(line);
      continue;
    }
    const m = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
    if (m) { flush(); code = { fence: m[1], lang: m[2].toLowerCase(), lines: [] }; continue; }
    prose.push(line);
  }
  if (code) out.push({ kind: "code", lang: code.lang, code: code.lines.join("\n") }); // unclosed fence
  flush();
  return out;
}

// A read-only code view for one block (outside render).
export function mdCodeState(lang, code) {
  return EditorState.new({
    language: LANG[lang] ?? (lang || "text"), value: code, readonly: true,
    line_numbers: false, folding: false, soft_wrap: false, syntax: SYNTAX(),
  });
}

// The Editor has no diff grammar: diff/patch blocks are drawn line by line.
const isDiff = (lang) => lang === "diff" || lang === "patch";

export function mdPrepare(md, old) {
  if (old && old.source === md) return old;
  mdRelease(old);
  const blocks = mdSplit(md).map((b) => (b.kind === "code" && !isDiff(b.lang) ? { ...b, state: mdCodeState(b.lang, b.code) } : b));
  return { source: md, blocks };
}

export function mdRelease(doc) {
  for (const b of doc?.blocks ?? []) b.state?.release();
}

// One code block: language label + copy over the highlighted code. The code
// view gets its height from the line count (it would otherwise scroll).
export function mdCode(id, lang, code, state) {
  const s = settings() ?? {};
  const size = Math.max(11, Math.round((s.font_size ?? 14) - 2));
  const lines = code.split("\n").length;
  const copied = mdCode.copied === id;
  return v_flex().id(id).flex_none().rounded(8).bg(C.crust).overflow_hidden()
    .child(h_flex().h(26).px(10).gap(8).items_center().text_size(10.5)
      .child(div().flex_1().text_color(C.overlay1).child(lang || "code"))
      .child(div().id(`${id}-copy`).px(6).h(18).rounded(4).flex().items_center().cursor_pointer()
        .text_color(copied ? C.green : C.overlay1).hover((st) => st.bg(C.surface0).text_color(C.text))
        .on_click((_e, cx) => { copyText(code); mdCode.copied = id; cx.timer.after(1500, (cx) => { if (mdCode.copied === id) { mdCode.copied = null; cx.notify(); } }); cx.notify(); })
        .child(copied ? "copied" : "copy")))
    .child(isDiff(lang) || !state
      ? v_flex().pb(8).font_family(s.font_family ?? "monospace").text_size(size).children(code.split("\n").map((l, i) => {
        // Plain lines while a code view is still being prepared; diff colours only for diffs.
        const c = !isDiff(lang) ? null : l[0] === "+" ? C.green : l[0] === "-" ? C.red : l[0] === "@" ? C.sky : null;
        return div().id(`${id}-l${i}`).px(12).min_h(Math.round(size * 1.45)).text_color(c ?? C.subtext1)
          .when(Boolean(c && c !== C.sky), (el) => el.bg(`${c}14`)).child(l || " ");
      }))
      : div().px(4).pb(8).h(Math.ceil(lines * size * 1.75) + 8)
        .child(Editor.new(state).font_family(s.font_family ?? "monospace").text_size(size).size_full()));
}

export function mdRender(id, doc, { selectable = true } = {}) {
  return v_flex().gap(10).children((doc?.blocks ?? []).map((b, i) => b.kind === "code"
    ? mdCode(`${id}-c${i}`, b.lang, b.code, b.state)
    : TextView.markdown(`${id}-t${i}`, b.text).selectable(selectable)));
}
