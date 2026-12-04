// nvim-aware ctrl+h/j/k/l (like smart-splits / herdr-splits.nvim).
// keys.json sends `dx-nav.<dir>` here. A mod that handles ctrl+hjkl itself
// stops the key before that binding, so `dx-nav.<dir>` always comes from a
// terminal: if it runs nvim the key is forwarded so nvim moves between its
// splits; otherwise focus moves. Moves that must not be forwarded come as
// `dx-nav.edge:<dir>[@<part>]`: from nvim at its edge (keymaps.lua) or from a
// vault mod part (browser, note, sessions), which names itself after the @.
// Draws nothing: it lives in a 0px block of the layouts so it's always shown.
//
// Vault mode: `e` / `c` / `` ` `` swap the note block for a layout terminal block,
// published as shared "dx-vault.swap" {terminal, nvim}. Blocks aren't panes (pane.go
// fails on them), so in vault mode we route by hand: browser ↔ swap ↔ agent pane.
//
// Talks to (see AGENTS.md › Contracts): handles dx-nav.<dir> / edge:<dir>[@part]
// (keys.json, nvim keymaps.lua, vault parts); reads shared layout, dx-vault.swap;
// writes dx-vault.focused; runs dx-vault.focus-part:browser.
import { View, div } from "gpui-kit";
import { panes, terminals, focused, run, nextCommand, hc, shared, setShared, layout, exec, home } from "herdr";
import { findNode, LAYOUT } from "./kit.js";

const KEY = { left: "h", down: "j", up: "k", right: "l" };

function detectNvim(f) {
  const p = f.pane && panes().find(x => x.pane === f.pane);
  if (p) return Boolean(p.terminal && p.program?.key === "nvim");
  const t = terminals().find(x => x.address === f.terminal || x.id === f.terminal);
  return t?.program?.key === "nvim";
}

// The swap only counts while the note block really shows that terminal (the
// shared value can outlive it, e.g. when the vault mod reloads mid-swap).
function liveSwap() {
  if (shared("layout") !== LAYOUT.vault) return null;
  const swap = shared("dx-vault.swap");
  if (!swap?.terminal) return null;
  return findNode(layout(), "vault-note")?.content?.terminal === swap.terminal ? swap : null;
}

const agentPane = (f) => panes().find(x => x.tab === f?.tab && x.terminal) ?? panes().find(x => x.focused && x.terminal);

export default class SmartNav extends View {
  init(_props, cx) {
    // Touching cx each round ends this loop once a reload replaces the build
    // (otherwise an old build keeps taking commands too).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand());
        const m = /(?:^|[.:])(left|right|up|down)(?:@(\w+))?$/.exec(c);
        if (m) {
          try { this.nav(m[1], /edge:/.test(c), m[2] ?? null); }
          catch (e) { console.log(`smart-nav: ${e}`); }
        }
        cx.notify();
      }
    });
  }

  nav(dir, edge, part) {
    const f = focused();
    const swap = liveSwap();
    const inSwap = Boolean(swap && !part && f?.terminal === swap.terminal);

    // 1) From a terminal running nvim: forward (fire and forget, so keys don't queue).
    if (!edge && f?.terminal && ((inSwap && swap.nvim) || detectNvim(f))) {
      this.forward(f.terminal, KEY[dir]);
      return;
    }
    // 2) Vault mode with a swapped-in terminal: browser ↔ swap ↔ agent.
    if (swap) {
      // Moving the keyboard to a terminal: no vault mod part has it any more.
      const toSwap = () => { setShared("dx-vault.focused", null); run("pane.focus", { terminal: swap.terminal }); };
      const toAgent = () => { const p = agentPane(f); if (p) { setShared("dx-vault.focused", null); run("pane.focus", { pane: p.pane }); } };
      if (part === "browser") return dir === "right" ? toSwap() : null;
      if (part === "sessions") return dir === "left" ? toSwap() : dir === "down" ? toAgent() : null;
      if (inSwap || (!part && f?.terminal && !f?.pane)) {
        if (dir === "left") { setShared("dx-vault.focused", "browser"); return run("dx-vault.focus-part:browser"); }
        if (dir === "right") return toAgent();
        return;
      }
      if (!part && f?.pane && dir === "left") return toSwap();
    }
    // 3) Everything else.
    run("pane.go", { direction: dir });
  }

  // Straight into nvim over the socket its config opens for this terminal
  // (~/.cache/herdr-nvim/<terminal>.sock, see keymaps.lua): instant. `hc keys` is
  // only the fallback, since it waits for ~3 s of no typing before it presses.
  forward(terminal, key) {
    const sock = `${home()}/.cache/herdr-nvim/${terminal}.sock`;
    exec("sh", ["-c", '[ -S "$1" ] && exec nvim --server "$1" --remote-send "$2"', "sh", sock, `<C-${key}>`])
      .then((r) => { if (r.code !== 0) return hc(["keys", terminal, `ctrl+${key}`]); })
      .catch((e) => console.log(`smart-nav: forward: ${e}`));
  }

  render() {
    return div().size(0);
  }
}
