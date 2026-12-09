import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, updates } from "herdr";
import { C, narrow, toggleSidebar } from "./kit.js";

// Icons are the shipped workspace-chrome ones (identical files).
const WC = (n) => `mods/workspace-chrome/${n}.svg`;

export default class WorkspaceChrome extends View {
  button(id, label, action) {
    const t = theme();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }
  render() {
    const t = theme();
    const collapsed = narrow();
    // Footer: one compact row. Settings on the left, "add machine" as an icon on the right.
    if (props()?.footer) {
      const u = updates();
      // "Notify only" never downloads, so `ready` stays null: show the dot for `available` too.
      const ready = Boolean(u.app.ready || (u.mode === "notify" && u.app.available));
      const iconBtn = (id, icon, tip, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(7)
        .text_color(t.dim).hover(s => s.bg(C.surface0).text_color(t.foreground)).cursor_pointer().tooltip(tip).on_click(action)
        .child(svg(WC(icon)).size(14));
      if (collapsed) return v_flex().size_full().bg(t.chrome).items_center().justify_center().gap(2)
        .child(iconBtn("settings", "settings", "Settings", () => run("app.settings")))
        .child(iconBtn("machine", "plus", "Add machine", () => run("mod.open", { name: "machine-add" })));
      return h_flex().size_full().bg(t.chrome).px(8).gap(4).items_center().text_size(12.5)
        .child(h_flex().id("settings").flex_1().h(28).px(8).gap(8).items_center().rounded(9).text_color(t.muted)
          .hover(s => s.bg(C.surface0).text_color(t.foreground)).cursor_pointer().on_click(() => run("app.settings"))
          .child(svg(WC("settings")).size(14)).child("Settings")
          .when(ready, el => el.child(div().size(6).rounded_full().bg(t.accent))))
        .child(iconBtn("machine", "plus", "Add machine", () => run("mod.open", { name: "machine-add" })));
    }
    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(10).gap(4).items_center().text_size(13.5)
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(20).rounded(5)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg(WC("search")).size(15), () => run("mod.open", { name: "picker" }))))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && window()?.platform === "macos"), el => el.child(this.button("sidebar-toggle", svg(WC("sidebar")).size(15), toggleSidebar)));
  }
}
