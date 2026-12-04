// The notification stack's shared state and window. Shared "dx-toasts.list" holds
// the cards, oldest first: {id, title, body, level, icon, action, at, until,
// dur?, held?, gone?}. One frameless window (key "toasts") at the top centre,
// as tall as the cards it holds.
import { openOverlay, closeOverlay, shared } from "herdr";

export const W = 440, CARD = 64, GAP = 8, PAD = 10, MAX = 4;
export const IN = 260, OUT = 200; // slide/fade in, fade out (ms)
export const SETTLE = 300; // a card counts for ⌘O only after it has slid in
export const height = (n) => PAD * 2 + n * CARD + Math.max(0, n - 1) * GAP;

// Cards still showing (held = hovered: its clock is paused).
export const live = (list, now) => list.filter((t) => !t.gone && (t.held || t.until > now));

// ⌘O / ⌘⇧O (`dx-toasts.open:<n>`): live cards with an action, newest first, not
// counting ones still sliding in, so a new arrival can't steal the key mid-press.
// The window's key chips use the same rule.
export const openable = (list, now) => live(list, now).filter((t) => t.action?.name && now - t.at >= SETTLE).reverse();

// (Re)opens the window for `n` cards (same key = replaced in place), or closes it.
// props.stack tells the window copy apart from the per-notification relay copy.
export function place(n, width) {
  if (!n) { const id = shared("dx-toasts.window"); if (id) closeOverlay(id); return; }
  openOverlay({ key: "toasts", mod: "dx-toasts", kind: "window", frame: "none", width: W, height: height(n),
    at: { x: Math.round((width - W) / 2), y: 4 }, props: { stack: true } });
}
