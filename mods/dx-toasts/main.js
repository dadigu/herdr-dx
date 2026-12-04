// Notifications: a stack of cards at the top centre, newest on top. Click runs
// the card's action (e.g. go to the agent); × dismisses; a ring around the ×
// empties as the card times out; hovering a card pauses it.
// Two roles, one mod (told apart by props):
//  - relay: the layout's root `"toast": "dx-toasts"` — Herdr opens a copy per
//    notification with {title, body, level, icon, action, timeout, overlay}. It
//    appends the card to shared "dx-toasts.list", (re)opens the window and closes itself.
//  - window: opened by place() (lib.js) with {stack: true}, or any copy
//    without notification props. Draws the stack; animations are
//    native transitions, and one timer wakes it only for the next thing to change.
// `herdr-app do dx-statusline.toast-test` posts a sample.
// Talks to: shared dx-toasts.list / dx-toasts.width / dx-toasts.window (own); command `dx-toasts.open:<n>` (statusline ⌘O / ⌘⇧O);
// runs each card's action. See AGENTS.md › Contracts.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, props, shared, setShared, closeOverlay, nextCommand } from "herdr";
import { C, isMac } from "./kit.js";
import { live, openable, place, CARD, GAP, PAD, MAX, IN, OUT, SETTLE } from "./lib.js";

const LEVEL = { info: ["blue", "i"], success: ["green", "✓"], warning: ["yellow", "!"], error: ["red", "✕"] };
// The keys install.sh binds: ⌘ on macOS, Alt elsewhere.
const KEYS = () => (isMac() ? ["⌘O", "⌘⇧O"] : ["Alt O", "Alt ⇧O"]);
const RING = 48; // ring/00..48.svg: the countdown arc, pre-drawn
const ringFrame = (left) => `mods/dx-toasts/ring/${String(Math.round(left * RING)).padStart(2, "0")}.svg`;
const dur = (t) => t.dur ?? t.until - t.at;
const list = () => shared("dx-toasts.list") ?? [];
const update = (id, fn) => setShared("dx-toasts.list", list().map((t) => (t.id === id ? fn(t) : t)));
// When a card starts fading out (Infinity while held), and is removed OUT later.
const end = (t) => t.gone ?? (t.held ? Infinity : t.until);
// Unpause: push the clock on by the time it was held.
const release = (t, now) => { const { held, ...rest } = t; return held && !t.gone ? { ...rest, until: t.until + (now - held) } : rest; };

export default class Toasts extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.relay = !p.stack && [p.title, p.body, p.level].some((v) => v != null);
    if (this.relay) return;
    this.drawn = new Map(); // id -> when first drawn (hidden), so the next frame slides it in
    setShared("dx-toasts.window", p.overlay);
    // A hold left by a replaced window copy can't be released by its hover-out.
    const now = Date.now();
    if (list().some((t) => t.held)) setShared("dx-toasts.list", list().map((t) => release(t, now)));
    cx.spawn(async (_cx) => {
      for (;;) {
        const m = /open:(\d+)$/.exec(String(await nextCommand()));
        if (m) this.open(Number(m[1]));
      }
    });
  }

  // ── relay ──
  // In render: the main window's width is only readable there.
  relayRender(cx) {
    if (this.sent) return div();
    this.sent = true;
    const p = props() ?? {};
    let width = 1200;
    try { width = window.viewport_size().width; } catch {}
    const now = Date.now();
    const cards = [...live(list(), now), {
      id: `${now}-${Math.random().toString(36).slice(2, 6)}`, title: p.title ?? "", body: p.body ?? "", level: p.level ?? "info",
      icon: p.icon ?? null, action: p.action ?? null, at: now, until: now + (Number(p.timeout) > 0 ? Number(p.timeout) : 6000),
    }].slice(-MAX);
    setShared("dx-toasts.list", cards);
    setShared("dx-toasts.width", width);
    place(cards.length, width);
    cx.timer.after(1, () => closeOverlay(p.overlay));
    return div();
  }

  // ── window ──
  // ⌘O: run the n-th openable card's action and dismiss it.
  open(n) {
    const now = Date.now(), pick = openable(list(), now)[n - 1];
    if (!pick) return;
    update(pick.id, (t) => ({ ...t, gone: now }));
    run(pick.action.name, pick.action.args ?? {});
  }

  dismiss(id) { update(id, (t) => ({ ...t, gone: Date.now() })); }

  // Drop finished cards (then shrink or close the window), else just redraw.
  wake(cx) {
    const now = Date.now(), all = list();
    const keep = all.filter((t) => now < end(t) + OUT);
    if (keep.length === all.length) return cx.notify();
    setShared("dx-toasts.list", keep);
    place(keep.length, shared("dx-toasts.width") ?? 1200);
  }

  // One timer for the next change: a slide-in to start, a ⌘O chip to appear,
  // a fade-out to start or end, or the countdown ring's next frame (only while
  // an un-held card is counting down).
  schedule(cx, all, now) {
    let next = Infinity;
    const at = (ms) => { if (ms < next) next = ms; };
    for (const t of all) {
      const drawn = this.drawn.get(t.id);
      if (drawn !== undefined && now - drawn < 16) at(drawn + 16);
      if (now < t.at + SETTLE) at(t.at + SETTLE);
      const e = end(t);
      if (now < e) at(e); else at(Math.max(now, e + OUT));
      if (!t.gone && !t.held && now < t.until) at(now + Math.max(120, dur(t) / RING));
    }
    if (this.timer && this.wakeAt <= next) return; // an earlier wake reschedules anyway
    this.timer?.cancel();
    this.timer = null;
    if (next === Infinity) return;
    this.wakeAt = next;
    this.timer = cx.timer.after(Math.max(1, next - now), (cx) => { this.timer = null; this.wake(cx); });
  }

  card(t, now, chip, alone) {
    const [col, glyph] = LEVEL[t.level] ?? LEVEL.info;
    const color = C[col];
    // First draw hidden (opacity 0, 14px up); the next frame transitions it in.
    if (!this.drawn.has(t.id)) this.drawn.set(t.id, now);
    const shown = now - this.drawn.get(t.id) >= 16 || now - t.at >= IN;
    const leaving = now >= end(t);
    const held = Boolean(t.held) && !t.gone;
    const left = leaving ? 0 : Math.max(0, Math.min(1, (t.until - (held ? t.held : now)) / dur(t)));
    const motion = { duration: leaving ? OUT : IN, easing: "ease-out" };
    const tile = div().flex_none().size(30).rounded_full().bg(`${color}1f`).flex().items_center().justify_center()
      .child(t.icon ? image(t.icon).size(15) : div().text_size(13).font_weight(800).text_color(color).child(glyph));
    // × inside a thin ring that empties toward the timeout.
    const close = div().id(`toast-x-${t.id}`).relative().flex_none().size(22).rounded_full().cursor_pointer()
      .flex().items_center().justify_center().text_color(C.overlay1)
      .hover((s) => s.bg(C.surface0).text_color(C.text))
      .on_click((_e, cx) => { cx.stop_propagation(); this.dismiss(t.id); })
      .child(svg("mods/dx-toasts/ring/track.svg").absolute().left(0).top(0).size(22).text_color(`${C.overlay1}33`))
      .child(svg(ringFrame(left)).absolute().left(0).top(0).size(22).text_color(held ? C.overlay1 : `${color}cc`))
      .child(svg("mods/dx-toasts/ring/x.svg").size(11));
    const card = v_flex().id(`toast-${t.id}`).flex_none().h(CARD).w_full().relative()
      .top(leaving ? -8 : shown ? 0 : -14).transition("top", motion)
      .opacity(leaving || !shown ? 0 : 1).transition("opacity", motion)
      .rounded(14).overflow_hidden().cursor_pointer()
      .bg(held ? C.base : C.mantle).border_1().border_color(held ? `${color}55` : C.surface0).shadow_lg()
      .on_hover((h, _cx) => {
        // Pause on hover: one write in, one out.
        const now = Date.now(), cur = list().find((c) => c.id === t.id);
        if (!cur || cur.gone) return;
        if (h && !cur.held && now < cur.until) update(t.id, (c) => ({ ...c, held: now, dur: dur(c) }));
        else if (!h && cur.held) update(t.id, (c) => release(c, now));
      })
      .on_click(() => { if (t.action?.name) run(t.action.name, t.action.args ?? {}); this.dismiss(t.id); })
      .child(h_flex().flex_1().pl(12).pr(10).gap(11).items_center()
        .child(tile)
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(13).font_weight(600).text_color(C.text).child(t.title))
          .when(Boolean(t.body), (el) => el.child(div().truncate().text_size(11.5).text_color(C.subtext0).child(t.body))))
        .when(Boolean(t.action?.name), (el) => el.child(div().flex_none().px(7).h(20).rounded(10).flex().items_center()
          .bg(`${color}1a`).text_size(10.5).font_weight(600).text_color(color).child(chip ?? "Open")))
        .child(close));
    // Its slot opens up as it slides in, pushing the older cards down (not
    // needed when it's the only one: the window was just sized for it).
    return div().id(`toast-slot-${t.id}`).flex_none().w_full().h(shown || alone ? CARD + GAP : 0).transition("height", { duration: IN, easing: "ease-out" })
      .when(now - t.at < SETTLE, (el) => el.overflow_hidden())
      .child(card);
  }

  render(cx) {
    if (this.relay) return this.relayRender(cx);
    const now = Date.now(), all = list();
    for (const id of this.drawn.keys()) if (!all.some((t) => t.id === id)) this.drawn.delete(id);
    const chips = new Map(openable(all, now).slice(0, 2).map((t, i) => [t.id, KEYS()[i]]));
    const cards = [...all].reverse(); // newest on top
    const view = v_flex().id("toasts").size_full().pt(PAD).px(PAD)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // clicks, never a window drag
      .children(cards.map((t) => this.card(t, now, chips.get(t.id), cards.length === 1)));
    this.schedule(cx, all, now);
    return view;
  }
}
