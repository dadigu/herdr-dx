// Cmd/Ctrl-click a file path in any terminal (agent output, test failures,
// grep results) to open it in Neovim, at its :line:column when given.
//   - nvim already running in the clicked space (same tab preferred): the file
//     opens there over its socket (~/.cache/herdr-nvim/<terminal>.sock, opened
//     by nvim/lua/config/keymaps.lua) and that pane takes focus.
//   - no nvim in the space: a new pane to the right runs `nvim +line file`.
//   - a vault note (.md) clicked in vault mode: shown in the vault's note view.
//   - images (macOS): Quick Look, raised to the front so Esc closes it (qlmanage never
//     takes focus by itself; same trick as the `ql` zsh function).
//   - PDFs, archives, media, folders, other machines: "pass", so
//     Herdr's usual opener handles them.
import { panes, spaces, run, exec, home, shared, window } from "herdr";

const IMAGE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp|svg)$/i;
const BINARY = /\.(png|jpe?g|gif|webp|svg|ico|icns|pdf|zip|gz|tgz|xz|dmg|pkg|mp4|mov|webm|mp3|wav|woff2?|ttf|otf)$/i;

// Vim command-line escape for a file name (spaces, %, #, |, etc.).
const fnameescape = (p) => p.replace(/[ \\%#|"'!<>$*?[\]{}`]/g, (c) => "\\" + c);

// Detached qlmanage, then activate it by pid (works under any window manager).
const QUICK_LOOK = `qlmanage -p "$1" >/dev/null 2>&1 &
osascript -l JavaScript -e 'function run(argv) {
  ObjC.import("AppKit"); const pid = Number(argv[0]);
  for (let i = 0; i < 40; i++) {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (app && !app.isNil()) {
      app.activateWithOptions(3);
      if ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid) return;
    }
    delay(0.05);
  }
}' $! >/dev/null 2>&1`;

// Without Neovim, every click goes to Herdr's usual opener. Checked once.
let hasNvim = null;

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || !link.path || source.machine) return "pass";
  if (hasNvim === null) hasNvim = await exec("sh", ["-c", "command -v nvim"]).then((r) => r.code === 0, () => false);
  const path = link.path;
  if (IMAGE.test(path) && window()?.platform === "macos") {
    const r = await exec("sh", ["-c", QUICK_LOOK, "sh", path]).catch(() => null);
    return r ? "handled" : "pass";
  }
  if (BINARY.test(path)) return "pass";
  const isFile = await exec("test", ["-f", path]).then((r) => r.code === 0).catch(() => false);
  if (!isFile) return "pass";

  // A note in an Obsidian vault, clicked while in vault mode: show it in the
  // note view (vault mod's "note" command) instead of an editor.
  // Vault roots: shared "dx-vault.roots" (from Obsidian's config), else iCloud's Obsidian folder.
  const root = (shared("dx-vault.roots") ?? []).find((r) => path.startsWith(`${r.path}/`));
  const vm = root ? [null, root.name, path.slice(root.path.length + 1)] : path.match(/\/iCloud~md~obsidian\/Documents\/([^/]+)\/(.+)$/);
  if (vm && /\.md$/i.test(path) && shared("layout") === "dx-vault") {
    run(`dx-vault.note:${vm[1]}|${vm[2]}`);
    return "handled";
  }

  if (!hasNvim) return "pass";
  const line = link.line ?? null, col = link.column ?? null;
  const space = spaces().find((s) => s.id === source.space);
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const nvims = panes().filter((p) => p.terminal && p.program?.key === "nvim" && tabs.has(p.tab));
  const target = nvims.find((p) => p.tab === source.tab && p.focused)
    ?? nvims.find((p) => p.tab === source.tab)
    ?? nvims[0];

  if (target) {
    const sock = `${home()}/.cache/herdr-nvim/${target.terminal}.sock`;
    // Leave any mode, open (or jump to) the file, then place the cursor.
    let keys = `<C-\\><C-N>:drop ${fnameescape(path)}<CR>`;
    if (line) keys += `:call cursor(${line}, ${col ?? 1})<CR>zz`;
    const r = await exec("sh", ["-c", '[ -S "$1" ] && exec nvim --server "$1" --remote-send "$2"', "sh", sock, keys]).catch(() => null);
    if (r && r.code === 0) {
      run("pane.focus", { pane: target.pane });
      return "handled";
    }
    // Socket missing (nvim started outside Herdr's env): fall through to a new pane.
  }

  if (source.pane) run("pane.focus", { pane: source.pane });
  const argv = ["nvim", ...(line ? [`+call cursor(${line}, ${col ?? 1})`] : []), path];
  run("terminal.open", { argv, folder: source.cwd ?? undefined, place: "right" });
  return "handled";
}
