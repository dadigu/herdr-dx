// Title bar of the scratch-shell dialog (⌃␣ enter, opened by statusline's
// toggleScratch). The dialog is a layout overlay: this bar + the terminal.
// ⌃␣ enter again only hides it (statusline sets `hiding`; the shell keeps running).
// `exit` ends the shell and Herdr closes the dialog; ✕ closes it and kills the
// shell. Props: { terminal, overlay }.
// Talks to (see AGENTS.md › Contracts): reads/writes shared "scratch" (owned by statusline).

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { terminals, theme, props, closeOverlay, run, shared, setShared, home } from "herdr";

export default class ScratchBar extends View {
  render() {
    const t = theme();
    const { terminal, overlay } = props() ?? {};
    const cwd = terminals().find((k) => k.address === terminal)?.cwd ?? "";
    const h = home();
    return h_flex()
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .child(div().flex_none().font_semibold().text_color(t.accent).child("scratch"))
      .child(div().truncate().text_color(t.dim).child(h && cwd.startsWith(h) ? `~${cwd.slice(h.length)}` : cwd))
      .child(div().flex_1())
      .child(div().flex_none().text_color(t.dim).child("⌃␣ ⏎ hide · exit / ✕ end"))
      .child(
        div().id("close").px(8).py(2).rounded(5).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => closeOverlay(overlay))
          .child("✕"),
      );
  }

  async close(_cx) {
    const { terminal } = props() ?? {};
    const s = shared("dx-scratch");
    if (s?.terminal === terminal && s.hiding) return; // hidden, keep it running
    if (s?.terminal === terminal) setShared("dx-scratch", null);
    if (terminal) run("terminal.kill", { terminal });
  }
}
