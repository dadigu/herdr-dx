// Shared pieces for the right-panel list mods (prs, notifications, agenda).
// SOURCE OF TRUTH — edit here, then run `shared/sync.sh` (copied into each mod
// as ./kit-panel.js). Uses the mod's own ./kit.js (C, ICON, pulse, …).
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, run, nextCommand } from "herdr";
import { C, T, ICON, pulse, ago, copyText, panelCard, watchBlur } from "./kit.js";
export { panelCard, watchBlur };

// ── Focus ──────────────────────────────────────────────────────────────────
// Take the keyboard (view.handle), remembering the terminal pane we came from.
export function panelFocus(view) {
  const f = focused();
  if (f?.pane && f.terminal) view.prevPane = f.pane;
  view.handle.focus();
}

// Hand the keyboard back: the pane we came from, else whatever is left of us.
export function panelLeave(view) {
  if (view.prevPane) run("pane.focus", { pane: view.prevPane });
  else run("pane.go", { direction: "left" });
}

// ── Commands ───────────────────────────────────────────────────────────────
// Runs `handlers[name](arg, cx)` for each "<mod>.<name>" / "<name>:<arg>"
// command this copy gets, then redraws. Unknown commands are ignored.
export function commandLoop(cx, handlers) {
  cx.spawn(async (cx) => {
    for (;;) {
      const c = String(await nextCommand());
      const i = c.indexOf(":");
      const head = i < 0 ? c : c.slice(0, i);
      const fn = handlers[head.slice(head.lastIndexOf(".") + 1)];
      if (!fn) continue;
      try { fn(i < 0 ? undefined : c.slice(i + 1), cx); } catch (e) { console.log(`command ${c}: ${e?.message ?? e}`); }
      cx.notify();
    }
  });
}

// ── Keys ───────────────────────────────────────────────────────────────────
// The list keys every panel shares: j/k/↓/↑ move, g/G ends, r refresh,
// y copy, esc/q/⌃h leave. Returns true (and stops + redraws) when handled.
export function listKeys(e, cx, { len, sel, setSel, refresh, leave, copy }) {
  const k = e.keystroke;
  const to = (i) => setSel(Math.max(0, Math.min(len - 1, i)));
  if (k === "j" || k === "down") to(sel + 1);
  else if (k === "k" || k === "up") to(sel - 1);
  else if (k === "g") to(0);
  else if (k === "shift-g" || e.key_char === "G") to(len - 1);
  else if (k === "r" && refresh) refresh();
  else if (k === "y" && copy) copy();
  else if ((k === "escape" || k === "q" || k === "ctrl-h") && leave) leave();
  // H / L: the previous / next side panel (h/l, one level up).
  else if (k === "shift-h" || e.key_char === "H") run("dx-statusline.panel:-1");
  else if (k === "shift-l" || e.key_char === "L") run("dx-statusline.panel:1");
  else return false;
  cx.stop_propagation();
  cx.notify();
  return true;
}

// Copy text and flash `msg` in the footer for 1.5 s (view.flash).
export function copyFlash(view, cx, text, msg = "link copied") {
  if (!text) return;
  copyText(text);
  view.flash = msg;
  const t = (view.flashToken = (view.flashToken ?? 0) + 1);
  cx.timer.after(1500, (cx) => { if (t === view.flashToken) { view.flash = null; cx.notify(); } });
}

// ── Scrolling ──────────────────────────────────────────────────────────────
// Reveal child `index` of a list scrolled by `handle` (a gpui ScrollHandle)
// when `key` (what is selected) changes; a plain redraw leaves the wheel's
// position alone.
export function reveal(view, handle, key, index) {
  if (key === view.revealed) return;
  view.revealed = key;
  if (index >= 0) handle.scroll_to_item(index);
}

// ── Chrome ─────────────────────────────────────────────────────────────────
// "synced just now" / "synced 5m ago" for a ms timestamp (null when unknown).
export const syncedText = (at) => {
  if (at == null) return null;
  const a = ago(at);
  return a === "now" ? "synced just now" : `synced ${a} ago`;
};

// Panel header: icon + title, a loading pulse (or `loading` as an element),
// `right` extras, then `below` (tabs, banners).
export function panelHeader({ icon, title, loading, active = false, right = [], below = [] }) {
  const busy = loading && typeof loading === "object" ? loading : loading ? pulse(12, true) : null;
  return v_flex().flex_none().px(12).pt(12).pb(10).gap(10)
    .child(h_flex().items_center().gap(8)
      .child(svg(ICON(icon)).size(14).text_color(C.mauve))
      .child(div().flex_1().text_color(C.text).font_weight(700).text_size(13).child(title))
      .when(Boolean(busy), (el) => el.child(busy))
      .children(right.filter(Boolean)))
    .children(below.filter(Boolean));
}

// Segmented control in one capsule: segBar(seg(...), seg(...)).
export const segBar = (...segs) => h_flex().h(28).p(3).gap(2).rounded(9).bg(C.surface0).text_size(11.5).children(segs);
export function seg(id, label, { on, n = 0, icon, iconColor, onClick }) {
  return h_flex().id(id).flex_1().h(22).px(8).gap(6).items_center().justify_center().rounded(6).cursor_pointer()
    .bg(on ? C.surface1 : T).text_color(on ? C.text : C.overlay2)
    .when(!on, (el) => el.hover((s) => s.text_color(C.text)))
    .on_click(onClick)
    .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(12).text_color(on ? iconColor : C.overlay1)))
    .child(div().font_weight(on ? 600 : 500).truncate().child(label))
    .when(n > 0, (el) => el.child(div().flex_none().text_color(on ? C.mauve : C.overlay1).font_weight(700).child(String(n))));
}

// A key hint: bold key (mauve while the panel has the keyboard), dim label.
export const hint = (k, label, active) => h_flex().flex_none().gap(5).items_center()
  .child(div().font_weight(700).text_color(active ? C.mauve : C.overlay2).child(k))
  .child(div().text_color(C.overlay1).child(label));

// Footer card: the flash message, else the key hints (focused) or how to
// focus (`focusKey`, `focusText`).
export function panelFooter({ active, flash, hints, focusKey, focusText }) {
  // The full hint set is always laid out, so the footer keeps the focused
  // height and nothing above it moves; unfocused (or flashing) it's hidden
  // under the one-line message.
  const over = flash ? div().text_color(C.green).child(flash)
    : !active ? h_flex().gap(12).items_center().child(hint(focusKey, "focus", false)).child(div().text_color(C.overlay0).child(focusText))
    : null;
  return div().flex_none().relative().mx(6).mb(6).rounded(9).bg(C.surface0).text_size(10.5)
    .child(h_flex().flex_wrap().px(10).py(7).gap_x(12).gap_y(5).when(Boolean(over), (el) => el.opacity(0))
      .children(hints.map(([k, l]) => hint(k, l, true))))
    .when(Boolean(over), (el) => el.child(h_flex().absolute().left(0).right(0).top(0).bottom(0).px(10).items_center().child(over)));
}

// Error card above the list.
export const errorCard = (text) => div().flex_none().mx(6).my(4).p(8).rounded(9).bg(C.surface0).text_size(11).text_color(C.red).child(text);

// A list row's frame: selection fill, mauve ring while focused, hover. Chain
// padding, gap and children on it.
export function listRow(id, h, on, active) {
  return h_flex().id(id).h(h - 4).my(2).mx(6).flex_none().items_center().cursor_pointer().rounded(9)
    .border_1().border_color(on && active ? `${C.mauve}80` : T)
    .bg(on ? C.surface0 : T)
    .hover((s) => s.bg(`${C.surface0}99`));
}

// Empty state: an icon tile floating over a softly breathing halo with a
// badge riding along, a title, a line, and a chip ("synced …" · key action).
export function emptyState({ icon, tint, badge = "✓", badgeBg = C.green, title, sub, code, synced, keys = [] }) {
  const art = div().relative().flex_none().size(84)
    .child(div().absolute().left(0).top(0).size(84).rounded(42).bg(`${tint}12`)
      .loop("opacity", { from: 0.45, to: 1, period: 3400 }))
    .child(div().absolute().left(12).top(12).size(60).rounded(30).bg(`${tint}1c`))
    .child(div().absolute().left(22).top(22).size(44)
      .loop("top", { from: 24, to: 18, period: 2800, easing: "ease-in-out" })
      .child(div().absolute().left(0).top(0).size(40).rounded(12).bg(C.surface0).border_1().border_color(`${tint}80`)
        .flex().items_center().justify_center()
        .child(svg(ICON(icon)).size(19).text_color(tint)))
      .child(div().absolute().left(28).top(-6).size(18).rounded(9).bg(badgeBg).border_2().border_color(C.mantle)
        .flex().items_center().justify_center().text_color(C.crust).text_size(10).font_weight(800).child(badge)));

  const key = (k) => div().px(5).rounded(4).bg(C.surface1).text_color(C.text).font_weight(700).child(k);
  const chip = h_flex().flex_none().h(22).px(9).gap(6).items_center().rounded(11).bg(C.surface0).text_size(10.5).text_color(C.overlay1)
    .when(Boolean(synced), (el) => el.child(div().child(synced)).child(div().text_color(C.surface2).child("·")))
    .children(keys.flatMap(([k, l]) => [key(k), div().child(l)]));

  return v_flex().flex_1().min_h(0).items_center().justify_center().gap(14).px(24).pb(24)
    .child(art)
    .child(v_flex().items_center().gap(4)
      .child(div().text_size(14).font_weight(700).text_color(C.text).child(title))
      .child(div().text_size(11.5).text_color(C.overlay1).child(sub))
      .when(Boolean(code), (el) => el.child(div().id("setup-code").mt(8).px(10).py(5).rounded(6).bg(C.surface0).cursor_pointer()
        .font_family("monospace").text_size(11).text_color(C.text).hover((s) => s.bg(C.surface1))
        .tooltip("Copy").on_click(() => copyText(code)).child(code))))
    .child(chip);
}

// The panel needs a tool that's missing or signed out: what to do, in place
// of an error. `code` is the command to run (click copies it).
export function setupState({ icon, title, sub, code }) {
  return emptyState({ icon, tint: C.peach, badge: "!", badgeBg: C.peach, title, sub, code, keys: [["r", "check again"]] });
}
