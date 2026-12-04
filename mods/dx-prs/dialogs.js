// Dialogs for the PR panel, opened as overlays of this same mod
// (props.mode = "preview" | "merge" | "approve" | "comment" | "rerun").
//
// Nothing reaches GitHub without an explicit confirm: `y` (or the button)
// in merge/approve/rerun, `⌘↵` (or the button) in comment. Esc always cancels.
// After an action (even a failed one): shared "dx-prs.changed" so the panel
// refreshes; on success a toast.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { exec, run, closeOverlay, notify, setShared, shared, appHome } from "herdr";
import * as fs from "fs/promises";
import { C, T, ICON, pulse, openUrl, isMac } from "./kit.js";
import { config } from "./kit-config.js";
import { hint } from "./kit-panel.js";
import { mdPrepare, mdRelease, mdRender } from "./kit-markdown.js";
import { BOT, gh, gql, stateOf, ciIcon, agoJust, since } from "./lib.js";

const METHODS = [
  { id: "squash", label: "Squash and merge", key: "1" },
  { id: "merge", label: "Merge commit", key: "2" },
  { id: "rebase", label: "Rebase and merge", key: "3" },
];
const REVIEW_STATE = () => ({
  APPROVED: ["approved", C.green, "check"], CHANGES_REQUESTED: ["changes requested", C.red, "x"],
  COMMENTED: ["commented", C.overlay2, "dot"], DISMISSED: ["dismissed", C.overlay1, "dot"], PENDING: ["pending", C.yellow, "dot"],
});

// ---- PR details (preview + merge), cached on disk per PR ----

const CACHE_TTL = 60_000;
const CACHE_MAX_AGE = 7 * 86400_000;
const CACHE_DIR = () => `${appHome()}/data/dx-prs/cache`;
// behindBy: commits the head is behind base (informational; GitHub only blocks
// on it with branch protection). Null when the head is a fork or gone.
const detailFields = (pr) => `
  viewerDefaultMergeMethod squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed deleteBranchOnMerge
  pullRequest(number: ${Number(pr.number)}) {
    body updatedAt createdAt mergeable mergeStateStatus reviewDecision isDraft changedFiles
    headRepositoryOwner { login }
    baseRef { compare(headRef: ${JSON.stringify(pr.head ?? "")}) { behindBy } }
    commitCount: commits { totalCount }
    labels(first: 10) { nodes { name color } }
    latestReviews(first: 20) { nodes { author { login } state } }
    reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
    files(first: 60) { nodes { path additions deletions } }
    reviewThreads(first: 100) { nodes { isResolved isOutdated path line originalLine
      comments(first: 1) { totalCount nodes { author { login } bodyText url createdAt } } } }
    comments(last: 12) { totalCount nodes { author { login } bodyText url createdAt } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 60) { nodes {
      ... on CheckRun { name conclusion status } ... on StatusContext { context state } } } } } } } }`;

async function fetchDetail(pr) {
  const [owner, name] = pr.repo.split("/");
  const d = await gql(`{ repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${detailFields(pr)} } }`,
    (path) => path.includes("compare"));
  const repo = d.repository, p = repo.pullRequest;
  let behind = p.baseRef?.compare?.behindBy ?? null;
  // A fork's head isn't a ref in the base repo: ask REST, which takes owner:branch.
  const headOwner = p.headRepositoryOwner?.login ?? owner;
  if (behind == null && headOwner !== owner) {
    try {
      const out = await gh(["api", `repos/${pr.repo}/compare/${encodeURIComponent(pr.base)}...${encodeURIComponent(`${headOwner}:${pr.head}`)}`, "-q", ".behind_by"]);
      behind = Number(out.trim());
      if (!Number.isFinite(behind)) behind = null;
    } catch { /* fork gone, branch deleted… */ }
  }
  return { repo, detail: p, behind, at: Date.now() };
}

const cacheFile = (id) => `${CACHE_DIR()}/${id.replace(/[^\w.-]/g, "_")}.json`;
async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return null; }
}
const readCache = (id) => readJson(cacheFile(id));
async function writeCache(id, data) {
  try {
    await fs.mkdir(CACHE_DIR(), { recursive: true });
    await fs.writeFile(cacheFile(id), JSON.stringify(data));
  } catch { /* cache is best effort */ }
}
const isFresh = (c) => Boolean(c && Date.now() - c.at < CACHE_TTL);
// Drop cached PRs not fetched for a week (at most once an hour).
let prunedAt = 0;
async function pruneCache() {
  if (Date.now() - prunedAt < 3600_000) return;
  prunedAt = Date.now();
  for (const f of await fs.readdir(CACHE_DIR()).catch(() => [])) {
    const c = await readJson(`${CACHE_DIR()}/${f}`);
    if (!(c?.at > Date.now() - CACHE_MAX_AGE)) await fs.unlink(`${CACHE_DIR()}/${f}`).catch(() => {});
  }
}

const firstLine = (t) => (t ?? "").split("\n").map((l) => l.trim()).find((l) => l && !/^<!--/.test(l)) ?? "";
const NOT_TICKET = /^(fix|feat|wip|hot|chore|test|docs|ci|v)$/i;
// A ticket key in the branch name links to Linear when the workspace is known:
// dx.toml [linear] workspace, else what the Inbox learned from the API.
function ticketOf(pr, body, workspace) {
  const url = /https:\/\/linear\.app\/[\w-]+\/issue\/([A-Za-z]+-\d+)[^\s)\]]*/.exec(body ?? "");
  if (url) return { key: url[1].toUpperCase(), url: url[0] };
  const m = /(?:^|[\/_-])([a-z]{2,5})-(\d{1,5})(?=$|[\/_-])/i.exec(pr.head ?? "");
  if (workspace && m && !NOT_TICKET.test(m[1])) { const key = `${m[1]}-${m[2]}`.toUpperCase(); return { key, url: `https://linear.app/${workspace}/issue/${key}` }; }
  return null;
}

// ---- small pieces ----

const kbdText = (k, color = C.overlay2) => div().flex_none().font_weight(700).text_color(color).child(k);
const hints = (list) => list.map(([k, l]) => hint(k, l, true));

function button(id, label, { primary = false, disabled = false } = {}, action) {
  const bg = disabled ? C.surface0 : primary ? C.mauve : C.surface0;
  const fg = disabled ? C.overlay0 : primary ? C.crust : C.text;
  return h_flex().id(id).flex_none().h(32).px(14).items_center().rounded(8).bg(bg).text_color(fg).text_size(12.5).font_weight(600)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action))
    .child(label);
}

// Preview actions: a quiet button with its key, or the one primary (merge).
function actBtn(id, label, key, onClick, primary = false) {
  return h_flex().id(id).flex_none().h(30).px(12).gap(8).items_center().rounded(8).cursor_pointer().text_size(12)
    .bg(primary ? C.mauve : C.surface0).text_color(primary ? C.crust : C.text).font_weight(primary ? 700 : 500)
    .hover((st) => st.bg(primary ? C.mauve : C.surface1).opacity(primary ? 0.9 : 1))
    .on_click(onClick)
    .child(label).child(div().text_size(10.5).font_weight(700).text_color(primary ? `${C.crust}99` : C.overlay1).child(key));
}
// A square icon button (close, GitHub, prev/next).
function iconBtn(id, icon, tip, onClick, { text } = {}) {
  return div().id(id).flex_none().size(28).rounded(7).flex().items_center().justify_center().cursor_pointer()
    .text_color(C.overlay1).hover((st) => st.bg(C.surface0).text_color(C.text)).tooltip(tip).on_click(onClick)
    .child(text ? div().text_size(15).child(text) : svg(ICON(icon)).size(14));
}

// A 20px chip: branch names, readiness pills, header extras, labels.
// shrink: may get narrower than its text (truncates); dot: a colour dot first.
function pill(id, text, fg, bg, { round = 6, px = 7, size, shrink = false, dot, border, onClick } = {}) {
  return h_flex().id(id).h(20).px(px).gap(5).rounded(round).items_center().bg(bg).text_color(fg)
    .when(shrink, (el) => el.flex_shrink(1).min_w(0)).when(!shrink, (el) => el.flex_none())
    .when(size != null, (el) => el.text_size(size))
    .when(Boolean(border), (el) => el.border_1().border_color(border))
    .when(Boolean(dot), (el) => el.child(div().flex_none().size(7).rounded(4).bg(dot)))
    .child(div().min_w(0).truncate().child(text))
    .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onClick));
}

// Dialog sizes [width, height] (height ≤ 1: a fraction of the window).
export const dialogSize = (mode) => (mode === "preview" ? [1000, 0.9] : MODES[mode]?.size ?? [520, 380]);

// ---- the confirm dialogs, as data ----
// title/icon/color: the header. body(dl): elements between header and footer.
// button(dl): {label, enabled}. send(dl): does it; returns the toast title.
const MODES = {
  approve: {
    size: [500, 300], title: "Approve", icon: "check", color: () => C.green, hints: [["esc", "cancel"]],
    body: (dl) => [dl.status !== "error" && dl.card("Review", div().text_color(C.subtext0).child("Submits an approving review as you."))],
    button: (dl) => ({ label: "y  Approve", enabled: dl.status === "ready" }),
    send: async ({ pr }) => { await gh(["pr", "review", String(pr.number), "--repo", pr.repo, "--approve"]); return `Approved #${pr.number}`; },
  },
  rerun: {
    size: [520, 380], title: "Re-run failed checks", icon: "dot", color: () => C.peach, hints: [["esc", "cancel"]],
    body: (dl) => [dl.status === "ready" && dl.card("Failed checks", dl.runs.length
      ? v_flex().gap(5).children(dl.failed.map((c, i) => h_flex().id(`rf-${i}`).gap(8).items_center()
        .child(div().flex_none().size(7).rounded(4).bg(C.red)).child(div().flex_1().truncate().text_color(C.subtext1).child(c.name))))
      : div().text_color(C.overlay1).child("Nothing failed, nothing to re-run."))],
    button: (dl) => ({ label: "y  Re-run", enabled: dl.status === "ready" && dl.runs?.length > 0 }),
    send: async ({ pr, runs }) => {
      for (const id of runs) await gh(["run", "rerun", id, "--failed", "--repo", pr.repo]);
      return `Re-running ${runs.length} workflow run${runs.length > 1 ? "s" : ""} on #${pr.number}`;
    },
  },
  merge: {
    size: [560, 560], title: "Merge", icon: "merge", color: () => C.green, hints: [["j/k", "move"], ["␣", "select"], ["esc", "cancel"]],
    body: (dl) => dl.mergeBody(),
    button: (dl) => {
      const can = dl.canMerge() && dl.status === "ready";
      return { label: can ? `y  Merge into ${dl.pr.base}` : "Can't merge", enabled: can };
    },
    // Runs from home so gh never touches a local checkout (--delete-branch).
    send: async ({ pr, method, deleteBranch }) => {
      await gh(["pr", "merge", String(pr.number), "--repo", pr.repo, `--${method}`, ...(deleteBranch ? ["--delete-branch"] : [])]);
      return `Merged #${pr.number} into ${pr.base}`;
    },
  },
  comment: {
    size: [600, 400], title: "Comment", icon: "pencil", color: () => C.blue, hints: [[isMac() ? "⌘↵" : "Ctrl ↵", "send"], ["esc", "cancel"]], fills: true,
    body: (dl) => [Textarea.new(dl.textarea).flex_1().min_h(120).p(12).rounded(10).bg(C.base).border_1().border_color(C.surface1).text_size(12.5).text_color(C.text)],
    button: (dl) => ({ label: "Comment", enabled: dl.status === "ready" && Boolean(dl.textarea.value().trim()) }),
    send: async ({ pr, textarea }) => {
      await gh(["pr", "comment", String(pr.number), "--repo", pr.repo, "--body", textarea.value().trim()]);
      return `Commented on #${pr.number}`;
    },
  },
};

export class Dialog {
  constructor(view, mode, p, cx) {
    this.view = view;
    this.mode = mode;
    this.pr = p.pr;
    this.overlay = p.overlay;
    this.status = "loading"; // loading | ready | busy | error
    this.err = null;
    this.method = null;
    this.deleteBranch = true;
    this.queue = p.queue ?? [];
    if (mode === "comment") {
      this.textarea = TextareaState.new({ placeholder: "Leave a comment…", rows: 6 });
      this.textarea.on("change", (_e, cx) => cx.notify());
      this.textarea.focus();
      cx.timer.after(300, () => this.textarea.focus());
      this.status = "ready";
    } else {
      view.handle.focus();
      this.load(cx);
    }
  }

  close() { mdRelease(this.md); this.md = null; closeOverlay(this.overlay); }

  // Puts fetched (or cached) details on this dialog.
  apply(c) {
    const repo = c.repo, pr = c.detail;
    this.repo = repo;
    this.detail = pr;
    this.behind = c.behind;
    this.fetchedAt = c.at;
    this.ticket = ticketOf(this.pr, pr.body, this.linearWorkspace ?? shared("dx-inbox.linearWorkspace"));
    if (this.mode === "preview") this.md = mdPrepare(pr.body?.trim() ? pr.body : "", this.md);
    this.checks = (pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []).map((x) => {
      const name = x.name ?? x.context;
      const raw = x.conclusion ?? x.state ?? x.status;
      const state = /SUCCESS|NEUTRAL|SKIPPED/.test(raw) ? "pass" : /FAIL|ERROR|CANCEL|TIMED_OUT|ACTION_REQUIRED/.test(raw) ? "fail" : "pending";
      return { name, state };
    });
    this.threads = (pr.reviewThreads?.nodes ?? []).filter((t) => !t.isResolved && t.comments.nodes[0]).map((t) => {
      const c0 = t.comments.nodes[0];
      return { kind: "thread", who: c0.author?.login ?? "ghost", text: firstLine(c0.bodyText), url: c0.url, at: c0.createdAt,
        path: t.path, line: t.line ?? t.originalLine, outdated: t.isOutdated, replies: t.comments.totalCount - 1 };
    });
    this.comments = (pr.comments?.nodes ?? []).filter((x) => x.author?.login && !BOT.test(x.author.login))
      .reverse().slice(0, 5).map((x) => ({ kind: "comment", who: x.author.login, text: firstLine(x.bodyText), url: x.url, at: x.createdAt }));
    this.methods = METHODS.filter((m) => ({ squash: repo.squashMergeAllowed, merge: repo.mergeCommitAllowed, rebase: repo.rebaseMergeAllowed })[m.id]);
    const def = (repo.viewerDefaultMergeMethod ?? "SQUASH").toLowerCase();
    if (!this.method || !this.methods.some((m) => m.id === this.method)) this.method = (this.methods.find((m) => m.id === def) ?? this.methods[0])?.id ?? null;
    if (repo.deleteBranchOnMerge) this.deleteBranch = true;
  }

  // Preview: cached details show at once, then refresh in the background
  // unless they're under a minute old (or `force`). Merge always fetches.
  loadDetail(cx, force = false) {
    const pr = this.pr, token = (this.token = (this.token ?? 0) + 1);
    cx.spawn(async (cx) => {
      this.linearWorkspace = (await config()).linear?.workspace || null;
      const cached = this.mode === "preview" ? await readCache(pr.id) : null;
      if (token !== this.token) return;
      if (cached?.detail) { this.apply(cached); this.status = "ready"; cx.notify(); }
      if (cached && isFresh(cached) && !force) { this.prefetchNext(cx); return; }
      this.refreshing = true; this.refreshErr = null; cx.notify();
      try {
        const c = await fetchDetail(pr);
        writeCache(pr.id, c);
        if (token !== this.token) return;
        this.apply(c);
        this.status = "ready";
        this.prefetchNext(cx);
      } catch (e) {
        if (token !== this.token) return;
        if (this.detail) this.refreshErr = String(e.message ?? e);
        else { this.status = "error"; this.err = String(e.message ?? e); }
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // Once you're stepping through PRs, warm the cache for the next one.
  prefetchNext(cx) {
    if (!this.browsing) return;
    const i = this.queue.findIndex((q) => q.id === this.pr.id);
    const next = this.queue[i + this.dir] ?? null;
    if (!next) return;
    cx.spawn(async () => {
      if (isFresh(await readCache(next.id))) return;
      try { writeCache(next.id, await fetchDetail(next)); } catch { /* next time */ }
    });
  }

  // J/K in the preview: the neighbouring PR from the panel's list, in place.
  step(dir, cx) {
    const i = this.queue.findIndex((q) => q.id === this.pr.id);
    const next = this.queue[i + dir];
    if (i < 0 || !next) return;
    this.pr = next;
    this.browsing = true; this.dir = dir;
    this.detail = null; this.status = "loading"; this.err = null; this.refreshErr = null;
    this.scroll = 0; this.active = null; this.method = null; this.ticket = null;
    this.blockH = null; this.rowTops = null; this.rowH = null; this.contentH = 0;
    run(`dx-prs.select:${next.id}`);
    this.loadDetail(cx);
  }

  load(cx) {
    if (this.mode === "preview" || this.mode === "merge") {
      cx.spawn(async () => { await pruneCache(); });
      this.loadDetail(cx);
      return;
    }
    if (this.mode !== "rerun") { this.status = "ready"; return; } // approve: nothing to load
    cx.spawn(async (cx) => {
      try {
        // `gh pr checks` exits non-zero when checks fail; its JSON is still on stdout.
        const r = await exec("gh", ["pr", "checks", String(this.pr.number), "--repo", this.pr.repo, "--json", "name,state,link"]);
        if (!r.stdout.trim().startsWith("[")) throw new Error(r.stderr.trim() || "gh pr checks failed");
        this.failed = JSON.parse(r.stdout).filter((c) => /FAIL|ERROR|CANCEL|TIMED_OUT/.test(c.state));
        this.runs = [...new Set(this.failed.map((c) => /\/actions\/runs\/(\d+)/.exec(c.link ?? "")?.[1]).filter(Boolean))];
        this.status = "ready";
      } catch (e) { this.status = "error"; this.err = String(e.message ?? e); }
      cx.notify();
    });
  }

  // The one place anything is sent to GitHub, always from a confirm.
  confirm(cx) {
    const spec = MODES[this.mode];
    if (!spec || !spec.button(this).enabled) return;
    this.status = "busy";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ok = await spec.send(this);
        notify({ title: ok, body: this.pr.title, level: "success", timeout: 4000 });
        this.close();
      } catch (e) {
        this.status = "error";
        this.err = String(e.message ?? e);
        cx.notify();
      } finally {
        // Even a partial failure (one of several re-runs, a merge whose branch
        // delete failed) may have changed something: let the panel refresh.
        setShared("dx-prs.changed", Date.now());
      }
    });
  }

  canMerge() {
    const d = this.detail;
    return Boolean(d && this.method && !d.isDraft && d.mergeable !== "CONFLICTING");
  }

  // Merge form rows, navigated with j/k: the methods, then the delete-branch toggle.
  mergeRows() {
    return [...METHODS.map((m) => ({ kind: "method", ...m, allowed: this.methods?.some((x) => x.id === m.id) })), { kind: "delete", key: "d" }];
  }

  onKey(e, cx) {
    const k = e.keystroke;
    const stop = () => { cx.stop_propagation(); cx.notify(); };
    if (k === "escape") { this.close(); return stop(); }
    if (this.mode === "comment") {
      if (k === "cmd-enter" || k === "ctrl-enter") { this.confirm(cx); return stop(); }
      return;
    }
    if (this.mode === "preview") {
      const page = Math.max(120, (this.viewH ?? 400) - 80);
      const items = this.convItems();
      if (k === "shift-j" || e.key_char === "J") { this.step(1, cx); return stop(); }
      if (k === "shift-k" || e.key_char === "K") { this.step(-1, cx); return stop(); }
      if (k === "j" || k === "down") { this.scrollBy(48); return stop(); }
      if (k === "k" || k === "up") { this.scrollBy(-48); return stop(); }
      if (k === "ctrl-d" || k === "d") { this.scrollBy(page / 2); return stop(); }
      if (k === "ctrl-u" || k === "u") { this.scrollBy(-page / 2); return stop(); }
      if (k === "g") { this.scroll = 0; return stop(); }
      if (k === "shift-g" || e.key_char === "G") { this.scrollBy(1e9); return stop(); }
      // n/N (or tab/shift-tab) walk the unresolved threads and comments; o opens the active one.
      const pick = (dir) => {
        if (!items.length) return;
        this.active = this.active == null ? (dir > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, this.active + dir));
        this.revealActive();
      };
      if (k === "n" || k === "tab") { pick(1); return stop(); }
      if (k === "shift-n" || e.key_char === "N" || k === "shift-tab") { pick(-1); return stop(); }
      if (k === "x") { this.active = null; return stop(); }
      if (k === "space" || k === "q") { this.close(); return stop(); }
      const go = (action) => this.go(action);
      if (k === "enter") { go("review"); return stop(); }
      if (k === "m") { go("merge"); return stop(); }
      if (k === "a") { go("approve"); return stop(); }
      if (k === "c") { go("comment"); return stop(); }
      if (k === "shift-r" || e.key_char === "R") { go("rerun"); return stop(); }
      if (k === "r") { this.loadDetail(cx, true); return stop(); }
      if (k === "o") { openUrl(items[this.active]?.url ?? this.pr.url); return stop(); }
      if (k === "l" && this.ticket?.url) { openUrl(this.ticket.url); return stop(); }
      return;
    }
    if (k === "y") { this.confirm(cx); return stop(); }
    if (k === "n") { this.close(); return stop(); }
    if (this.mode === "merge" && this.detail) {
      const rows = this.mergeRows();
      this.cursor ??= Math.max(0, rows.findIndex((r) => r.id === this.method));
      const pick = (r) => {
        if (r.kind === "delete") this.deleteBranch = !this.deleteBranch;
        else if (r.allowed) this.method = r.id;
      };
      if (k === "j" || k === "down") { this.cursor = Math.min(rows.length - 1, this.cursor + 1); return stop(); }
      if (k === "k" || k === "up") { this.cursor = Math.max(0, this.cursor - 1); return stop(); }
      if (k === "space" || k === "enter") { pick(rows[this.cursor]); return stop(); }
      const r = rows.findIndex((x) => x.key === k);
      if (r >= 0) { this.cursor = r; pick(rows[r]); return stop(); }
    }
  }

  scrollBy(dy) {
    const max = Math.max(0, (this.contentH ?? 0) - (this.viewH ?? 0));
    this.scroll = Math.max(0, Math.min(max, (this.scroll ?? 0) + dy));
  }

  convItems() { return [...(this.threads ?? []), ...(this.comments ?? [])]; }

  // Scrolls so the active conversation row is in view. Rows report their
  // height; the conversation card sits at the top of the scrolled content.
  revealActive() {
    const i = this.active;
    if (i == null || !this.rowTops) return;
    const top = this.rowTops[i], h = this.rowH?.[i] ?? 40;
    if (top == null) return;
    const view = this.viewH ?? 400;
    if (top - 8 < (this.scroll ?? 0)) this.scroll = Math.max(0, top - 8);
    else if (top + h + 8 > (this.scroll ?? 0) + view) this.scrollBy(top + h + 8 - view - (this.scroll ?? 0));
  }

  // ---- drawing ----

  // `x` (preview only): { meta, chips, right } extra bits for the meta line and the branch row.
  head(title, icon, color, x = {}) {
    const p = this.pr;
    return h_flex().flex_none().gap(12).items_start()
      .child(div().flex_none().size(38).rounded(10).bg(`${color}1f`).flex().items_center().justify_center().child(svg(ICON(icon)).size(17).text_color(color)))
      .child(v_flex().flex_1().min_w(0).gap(5)
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().flex_none().text_color(color).font_weight(700).child(title))
          .child(div().flex_none().text_color(C.surface1).child("·"))
          .child(div().flex_1().min_w(0).truncate().text_color(C.overlay1).child([`${p.repo} #${p.number} · ${p.mine ? "you" : p.author}`, ...(x.meta ?? [])].join(" · ")))
          .when(Boolean(x.right), (el) => el.child(x.right)))
        .child(div().truncate().text_size(15).font_weight(700).text_color(C.text).child(p.title))
        .child(h_flex().gap(6).items_center().text_size(11).min_w(0)
          .child(pill("hd-head", p.head, C.subtext1, C.surface0, { shrink: true }))
          .child(div().flex_none().text_color(C.overlay0).child("→"))
          .child(pill("hd-base", p.base, C.blue, `${C.blue}1f`).font_weight(600))
          .children(x.chips ?? [])));
  }

  card(title, child, extra) {
    return v_flex().gap(8).p(12).rounded(10).bg(C.base)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().text_size(10.5).font_weight(600).text_color(C.overlay1).child(title.toUpperCase()))
        .when(Boolean(extra), (el) => el.child(extra)))
      .child(child);
  }

  // Preview sections: no box, just a small heading over the content.
  section(title, child, extra) {
    return v_flex().gap(10)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().text_size(10.5).font_weight(600).text_color(C.overlay1).child(title.toUpperCase()))
        .when(Boolean(extra), (el) => el.child(extra)))
      .child(child);
  }

  // Preview header: status chip + meta, then prev/next, GitHub and close;
  // the title; the branch row with its chips.
  previewHead(st, x) {
    const p = this.pr;
    const qi = this.queue.findIndex((q) => q.id === p.id), n = this.queue.length;
    return v_flex().flex_none().gap(8)
      .child(h_flex().gap(8).items_center().text_size(11)
        .child(h_flex().flex_none().h(22).px(8).gap(6).items_center().rounded(11).bg(`${st.color}1f`).text_color(st.color).font_weight(700)
          .child(svg(ICON(st.icon)).size(12)).child(st.label))
        .child(div().flex_1().min_w(0).truncate().text_color(C.overlay1).child([`${p.repo} #${p.number} · ${p.mine ? "you" : p.author}`, ...(x.meta ?? [])].join(" · ")))
        .when(qi >= 0 && n > 1, (el) => el.child(h_flex().flex_none().gap(2).items_center()
          .child(iconBtn("pv-prev", null, "Previous PR (K)", (_e, cx) => { this.step(-1, cx); cx.notify(); }, { text: "‹" }))
          .child(div().text_size(10.5).text_color(C.overlay0).child(`${qi + 1} / ${n}`))
          .child(iconBtn("pv-next", null, "Next PR (J)", (_e, cx) => { this.step(1, cx); cx.notify(); }, { text: "›" }))
          .child(div().w(1).h(16).mx(4).bg(C.surface1))))
        .child(iconBtn("pv-gh", "github", "Open on GitHub (o)", () => openUrl(p.url)))
        .child(iconBtn("pv-close", "x", "Close (esc)", () => this.close())))
      .child(div().text_size(17).font_weight(700).text_color(C.text).child(p.title))
      .child(h_flex().gap(6).items_center().text_size(11).min_w(0)
        .child(pill("hd-head", p.head, C.subtext1, C.surface0, { shrink: true }))
        .child(div().flex_none().text_color(C.overlay0).child("→"))
        .child(pill("hd-base", p.base, C.blue, `${C.blue}1f`).font_weight(600))
        .children(x.chips ?? []));
  }

  go(action) { this.close(); run(`dx-prs.${action}:${this.pr.id}`); }

  footer(hintEls, buttons = []) {
    return h_flex().flex_none().h(44).pl(12).pr(6).gap(12).items_center().rounded(10).bg(C.surface0).text_size(11)
      .child(h_flex().flex_1().min_w(0).gap(12).items_center().overflow_hidden().children(hintEls))
      .children(buttons);
  }

  frame(children) {
    return v_flex().id("prs-dialog").size_full().p(18).gap(14).bg(C.mantle).text_color(C.text).text_size(12)
      .track_focus(this.view.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .children(children.filter(Boolean));
  }

  msg() {
    const spin = (t) => h_flex().gap(8).items_center().text_color(C.overlay1).child(pulse(12, true)).child(t);
    if (this.status === "loading") return spin("Loading from GitHub…");
    if (this.status === "busy") return spin("Talking to GitHub…");
    if (this.status === "error") return div().p(10).rounded(10).bg(`${C.red}1a`).text_color(C.red).text_size(11.5).child(this.err);
    return null;
  }

  render() {
    if (this.mode === "preview") return this.renderPreview();
    return this.renderConfirm(MODES[this.mode]);
  }

  // Every confirm dialog: header, status, its body, then hints + the one button.
  renderConfirm(spec) {
    const b = spec.button(this);
    return this.frame([
      this.head(spec.title, spec.icon, spec.color()),
      this.msg(),
      ...spec.body(this),
      !spec.fills && div().flex_1(),
      this.footer(hints(spec.hints), [button(`${this.mode}-ok`, b.label, { primary: true, disabled: !b.enabled }, (_e, cx) => this.confirm(cx))]),
    ]);
  }

  // Every check, problems first, each with the list's CI disc (running ones
  // breathe). Long lists end in "+N more passing".
  checkRows(limit = 10) {
    const order = { fail: 0, pending: 1, pass: 2 };
    const list = [...(this.checks ?? [])].sort((a, b) => order[a.state] - order[b.state]);
    const look = { fail: ["fail", C.red, "failed"], pending: ["running", C.yellow, "running"], pass: ["pass", C.green, "passed"] };
    const shown = list.slice(0, Math.max(limit, list.filter((c) => c.state !== "pass").length));
    const rest = list.length - shown.length;
    return v_flex().gap(6)
      .children(shown.map((c, i) => {
        const [label, color, word] = look[c.state];
        return h_flex().id(`ck-${i}`).gap(8).items_center()
          .child(ciIcon({ label, color }))
          .child(div().flex_1().min_w(0).truncate().text_color(c.state === "pass" ? C.subtext0 : C.text).child(c.name))
          .child(div().flex_none().text_size(10.5).text_color(c.state === "pass" ? C.overlay0 : color).child(word));
      }))
      .when(rest > 0, (el) => el.child(div().pl(24).text_size(10.5).text_color(C.overlay0).child(`+${rest} more passing`)))
      .when(list.length === 0, (el) => el.child(div().text_color(C.overlay0).child("No checks")));
  }

  // What stands between this PR and merging: [title, line, colour] blockers;
  // the first leads the readiness bar, the rest are pills.
  readiness() {
    const d = this.detail, checks = this.checks ?? [];
    const failing = checks.filter((c) => c.state === "fail").length, running = checks.filter((c) => c.state === "pending").length;
    const mss = d.mergeStateStatus ?? "";
    const approvals = (d.latestReviews.nodes ?? []).filter((r) => r.state === "APPROVED").length;
    const unresolved = this.threads?.length ?? 0;
    const blockers = [
      d.isDraft && ["Draft", "Mark it ready for review before merging", C.overlay1],
      (d.mergeable === "CONFLICTING" || mss === "DIRTY") && ["Merge conflicts", `Resolve conflicts with ${this.pr.base}`, C.red],
      failing > 0 && ["Checks failing", `${failing} failing check${failing > 1 ? "s" : ""}`, C.red],
      d.reviewDecision === "CHANGES_REQUESTED" && ["Changes requested", "A reviewer asked for changes", C.red],
      mss === "BEHIND" && ["Behind base", `Update the branch from ${this.pr.base}`, C.peach],
      running > 0 && ["Checks running", `${running} still running`, C.yellow],
      d.reviewDecision === "REVIEW_REQUIRED" && ["Needs approval", "Waiting on a required review", C.yellow],
      mss === "BLOCKED" && ["Blocked", "Branch protection is blocking the merge", C.yellow],
    ].filter(Boolean);
    const lead = blockers[0] ?? (/CLEAN|HAS_HOOKS|UNSTABLE/.test(mss)
      ? ["Ready to merge", mss === "UNSTABLE" ? "Some optional checks aren't green" : `Can merge into ${this.pr.base}`, C.green]
      : ["Checking mergeability", "GitHub is still working it out", C.overlay1]);
    const pills = [
      ...blockers.slice(1).map(([t, , c]) => [t, c]),
      unresolved > 0 && [`${unresolved} unresolved`, C.peach],
      this.behind > 0 && mss !== "BEHIND" && [`${this.behind} behind ${this.pr.base}`, C.overlay2],
      approvals > 0 && [`${approvals} approval${approvals > 1 ? "s" : ""}`, C.green],
    ].filter(Boolean);
    return { lead, pills, blockers };
  }

  readinessBar() {
    const { lead: [title, sub, color], pills } = this.readiness();
    const status = this.refreshing ? h_flex().flex_none().gap(6).items_center().text_color(C.overlay1).child(pulse(10, true)).child("refreshing")
      : this.refreshErr ? div().flex_none().max_w(260).truncate().text_color(C.red).child(`refresh failed: ${this.refreshErr}`)
      : div().flex_none().text_color(C.overlay0).child(`synced ${since(this.fetchedAt)}`);
    return h_flex().flex_none().gap(10).items_center().px(12).py(10).rounded(10).bg(`${color}14`)
      .child(div().flex_none().size(9).rounded(5).bg(color))
      .child(v_flex().flex_none().gap(1)
        .child(div().text_size(13).font_weight(700).text_color(color).child(title))
        .child(div().text_size(10.5).text_color(C.subtext0).child(sub)))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center().justify_end().overflow_hidden()
        .children(pills.map(([t, c], i) => pill(`rp-${i}`, t, c, `${c}1f`, { round: 10, px: 8, size: 10.5 }))))
      .child(div().flex_none().text_size(10.5).child(status));
  }

  // Unresolved review threads, then recent comments. n/N moves the highlight;
  // o (or a click) opens that comment on GitHub, scrolled to it.
  conversation() {
    const items = this.convItems();
    if (this.active != null && this.active >= items.length) this.active = null;
    const blocks = [];
    const measure = (key, el) => el.on_size_change((size) => { (this.blockH ??= {})[key] = size.height; });
    const label = (key, t, n) => measure(key, h_flex().gap(6).items_center().text_size(10.5)
      .child(div().font_weight(600).text_color(C.overlay1).child(t)).child(div().text_color(C.overlay0).child(String(n))));
    const row = (it, i) => {
      const at = i === this.active;
      const where = it.kind === "thread"
        ? h_flex().flex_shrink(1).min_w(0).gap(4).items_center()
          .child(div().flex_shrink(1).min_w(0).truncate().text_color(C.blue).child(`${it.path.split("/").pop()}${it.line ? `:${it.line}` : ""}`))
          .when(it.outdated, (el) => el.child(div().flex_none().px(5).rounded(4).bg(C.surface1).text_size(9.5).text_color(C.overlay2).child("outdated")))
        : null;
      return measure(`r${i}`, v_flex().id(`cv-${i}`).gap(3).px(10).py(7).rounded(8).cursor_pointer()
        .bg(at ? C.surface0 : T).border_l_2().border_color(at ? C.mauve : T)
        .hover((st) => st.bg(at ? C.surface0 : C.hover))
        .on_click((_e, cx) => { this.active = i; openUrl(it.url); cx.notify(); })
        .child(h_flex().gap(6).items_center().text_size(11)
          .child(div().flex_none().font_weight(600).text_color(at ? C.text : C.subtext1).child(it.who))
          .when(Boolean(where), (el) => el.child(div().flex_none().text_color(C.overlay0).child("on")).child(where))
          .child(div().flex_1())
          .when(it.replies > 0, (el) => el.child(div().flex_none().text_size(10.5).text_color(C.overlay1).child(`${it.replies} repl${it.replies > 1 ? "ies" : "y"}`)))
          .child(div().flex_none().text_size(10.5).text_color(C.overlay0).child(agoJust(it.at)))
          .when(at, (el) => el.child(div().flex_none().text_size(10.5).font_weight(700).text_color(C.mauve).child("o ↗"))))
        .child(div().truncate().text_color(at ? C.text : C.subtext0).child(it.text || "(no text)")));
    };
    const nT = this.threads?.length ?? 0;
    if (nT) this.threads.forEach((it, i) => blocks.push([`r${i}`, row(it, i)]));
    if (this.comments?.length) { blocks.push(["lc", label("lc", "RECENT COMMENTS", this.comments.length)]); this.comments.forEach((it, j) => blocks.push([`r${nT + j}`, row(it, nT + j)])); }

    // Row offsets inside the scrolled content (card padding 12, title, gap 8 between blocks).
    const GAP = 6;
    let y = (this.blockH?.title ?? 14) + 8;
    this.rowTops = []; this.rowH = [];
    for (const [key] of blocks) {
      const h = this.blockH?.[key] ?? 30;
      if (key.startsWith("r")) { const i = Number(key.slice(1)); this.rowTops[i] = y; this.rowH[i] = h; }
      y += h + GAP;
    }
    // Unresolved threads lead the card in peach (the list's 💬 count); with
    // only comments it's a plain "Recent comments" card.
    const title = nT
      ? h_flex().flex_1().gap(6).items_center().text_size(10.5).font_weight(600).text_color(C.peach)
        .child(svg(ICON("comment")).size(12)).child(`${nT} UNRESOLVED`)
      : div().flex_1().text_size(10.5).font_weight(600).text_color(C.overlay1).child("CONVERSATION");
    return v_flex().gap(8)
      .child(measure("title", h_flex().gap(6).items_center()
        .child(title)
        .when(items.length > 0, (el) => el.child(h_flex().gap(10).text_size(10.5).children(hints([["n/N", "move"], ["o", "open"]]))))))
      .child(v_flex().gap(GAP).children(blocks.map(([, el]) => el)));
  }

  renderPreview() {
    const d = this.detail;
    const st = stateOf(this.pr);
    const reviewers = () => {
      const done = (d.latestReviews.nodes ?? []).map((r) => ({ who: r.author?.login ?? "ghost", state: r.state }));
      const waiting = (d.reviewRequests.nodes ?? []).map((r) => ({ who: r.requestedReviewer?.login ?? r.requestedReviewer?.name, state: "PENDING" })).filter((r) => r.who);
      const all = [...done, ...waiting];
      if (!all.length) return div().text_color(C.overlay0).child("No reviewers");
      const states = REVIEW_STATE();
      return v_flex().gap(5).children(all.map((r, i) => {
        const [label, color, icon] = states[r.state] ?? [r.state.toLowerCase(), C.overlay1, "dot"];
        return h_flex().id(`rv-${i}`).gap(8).items_center()
          .child(svg(ICON(icon)).size(12).flex_none().text_color(color))
          .child(div().flex_1().min_w(0).truncate().text_color(C.text).child(r.who))
          .child(div().flex_none().text_color(color).text_size(10.5).child(label));
      }));
    };
    // Name first, its folder dimmed after; a bar sized to the biggest file's
    // change, split green (added) / red (removed).
    const files = () => {
      const list = (d.files.nodes ?? []).slice(0, 40);
      const max = Math.max(1, ...list.map((f) => f.additions + f.deletions));
      const BAR = 36;
      return v_flex().gap(5).children(list.map((f, i) => {
        const slash = f.path.lastIndexOf("/");
        const tot = f.additions + f.deletions, w = tot ? Math.max(3, Math.round((BAR * tot) / max)) : 0;
        const g = tot ? Math.round((w * f.additions) / tot) : 0;
        return h_flex().id(`f-${i}`).gap(6).items_center().text_size(11)
          .child(h_flex().flex_1().min_w(0).gap(6).items_center()
            .child(div().flex_shrink(0).max_w(200).truncate().text_color(C.text).child(slash >= 0 ? f.path.slice(slash + 1) : f.path))
            .child(div().flex_shrink(1).min_w(0).truncate().text_size(10.5).text_color(C.overlay0).child(slash >= 0 ? f.path.slice(0, slash) : "")))
          .child(div().flex_none().text_size(10.5).text_color(C.green).child(`+${f.additions}`))
          .child(div().flex_none().text_size(10.5).text_color(C.red).child(`−${f.deletions}`))
          .child(h_flex().flex_none().w(BAR).h(4).rounded(2).overflow_hidden().bg(C.surface0)
            .child(div().h_full().w(g).bg(C.green)).child(div().h_full().w(w - g).bg(C.red)));
      })).when(d.changedFiles > 40, (el) => el.child(div().text_color(C.overlay0).text_size(11).child(`…and ${d.changedFiles - 40} more`)));
    };

    // Header extras: age, commits, behind, labels, Linear ticket, place in the list.
    const x = { meta: [], chips: [] };
    if (d) {
      x.meta.push(`opened ${since(d.createdAt)}`, `updated ${since(d.updatedAt)}`);
      const n = d.commitCount?.totalCount;
      if (n != null) x.chips.push(div().flex_none().text_color(C.overlay1).child(`${n} commit${n === 1 ? "" : "s"}`));
      if (this.behind > 0) x.chips.push(pill("hb", `${this.behind} behind`, C.peach, `${C.peach}1f`));
      const t = this.ticket;
      if (t) x.chips.push(pill("hl", t.url ? `${t.key} ↗` : t.key, C.lavender, `${C.lavender}1f`, { onClick: t.url ? () => openUrl(t.url) : null }));
      (d.labels?.nodes ?? []).forEach((l, i) => x.chips.push(pill(`lb-${i}`, l.name, C.subtext1, T, { round: 10, dot: `#${l.color}`, border: C.surface1 })));
    }

    // Scrolled by hand (j/k, d/u, wheel): the content slides up inside a clipped view.
    const content = d && v_flex().id("pv-content").mt(-(this.scroll ?? 0))
      .on_size_change((size, cx) => { if (Math.abs(size.height - (this.contentH ?? 0)) > 1) { this.contentH = size.height; cx.notify(); } })
      .child(h_flex().items_start().gap(24)
        .child(v_flex().flex_1().min_w(0).gap(24).pt(4)
          .when(this.convItems().length > 0, (el) => el.child(this.conversation()))
          .child(this.section("Description", this.md?.blocks.length
            ? mdRender(`pv-md-${this.pr.number}`, this.md)
            : div().text_color(C.overlay0).child("No description"))))
        .child(v_flex().w(300).flex_none().gap(24).pt(4).pl(24).border_l_1().border_color(C.surface0)
          .child(this.section("Reviewers", reviewers()))
          .child(this.section("Checks", this.checkRows()))
          .child(this.section("Files", files(), div().text_size(10.5).text_color(C.overlay1).child(`${d.changedFiles} · +${this.pr.add} −${this.pr.del}`)))));
    const more = d && (this.contentH ?? 0) - (this.viewH ?? 0) - (this.scroll ?? 0) > 4;
    const failing = (this.checks ?? []).some((c) => c.state === "fail");
    const ready = d && this.readiness().lead[0] === "Ready to merge";
    const bar = h_flex().flex_none().gap(8).items_center().pt(14).border_t_1().border_color(C.surface0)
      .child(h_flex().flex_1().min_w(0).gap(12).items_center().overflow_hidden().text_size(11)
        .children(hints([["j/k", "scroll"], ["n/N", "comments"], ["r", "refresh"]])))
      .when(Boolean(this.ticket?.url), (el) => el.child(actBtn("pv-a-l", "Linear", "l", () => openUrl(this.ticket.url))))
      .child(actBtn("pv-a-c", "Comment", "c", () => this.go("comment")))
      .when(!this.pr.mine, (el) => el.child(actBtn("pv-a-a", "Approve", "a", () => this.go("approve"))))
      .when(failing, (el) => el.child(actBtn("pv-a-R", "Re-run failed", "R", () => this.go("rerun"))))
      .child(actBtn("pv-a-r", "Review", "↵", () => this.go("review")))
      .child(actBtn("pv-a-m", "Merge", "m", () => this.go("merge"), ready));
    return this.frame([
      this.previewHead(st, x),
      this.status === "ready" ? null : this.msg(),
      d && this.readinessBar(),
      d && v_flex().id("pv-view").flex_1().min_h(0).overflow_hidden().relative()
        .on_size_change((size, cx) => { if (Math.abs(size.height - (this.viewH ?? 0)) > 1) { this.viewH = size.height; cx.notify(); } })
        .on_scroll_wheel((e, cx) => { this.scrollBy(-(e.delta_lines ? e.delta_lines.y * 40 : e.delta.y)); cx.notify(); })
        .child(content)
        .when(more, (el) => el.child(div().absolute().bottom(6).right(8).h(20).px(8).rounded(10).bg(C.surface1).text_size(10.5).text_color(C.subtext1).flex().items_center().child("j ↓ more"))),
      bar,
    ]);
  }

  // Merge: the method rows + delete-branch toggle, then what's in the way.
  mergeBody() {
    const d = this.detail;
    if (!d) return [];
    const rows = this.mergeRows();
    this.cursor ??= Math.max(0, rows.findIndex((r) => r.id === this.method));
    const row = (r, i) => {
      const at = i === this.cursor;
      const isMethod = r.kind === "method";
      const on = isMethod ? r.id === this.method : this.deleteBranch;
      const disabled = isMethod && !r.allowed;
      const mark = isMethod
        ? div().flex_none().size(14).rounded(7).border_2().border_color(on ? C.mauve : C.overlay0).flex().items_center().justify_center()
          .when(on, (el) => el.child(div().size(6).rounded(3).bg(C.mauve)))
        : div().flex_none().size(14).rounded(4).border_2().border_color(on ? C.mauve : C.overlay0).when(on, (el) => el.bg(C.mauve));
      return h_flex().id(`mr-${i}`).h(34).px(10).gap(10).items_center().rounded(9)
        .bg(at ? C.surface0 : T).when(disabled, (el) => el.opacity(0.45))
        .when(!disabled, (el) => el.cursor_pointer().on_click((_e, cx) => {
          this.cursor = i;
          if (isMethod) this.method = r.id; else this.deleteBranch = !this.deleteBranch;
          cx.notify();
        }))
        .child(div().flex_none().w(14).text_size(11).font_weight(700).text_color(at ? C.mauve : C.overlay1).child(r.key))
        .child(mark)
        .child(div().flex_1().min_w(0).truncate().text_color(on ? C.text : C.subtext0).font_weight(on ? 600 : 400)
          .child(isMethod ? r.label : `Delete ${this.pr.head} after merging`))
        .when(disabled, (el) => el.child(div().flex_none().text_size(10.5).text_color(C.overlay1).child("off in repo settings")));
    };
    const { blockers } = this.readiness();
    return [
      this.card("How to merge", v_flex().gap(2).children(rows.map(row))),
      blockers.length > 0 && v_flex().gap(6).p(12).rounded(10).bg(C.base)
        .children(blockers.map(([t, sub, c], i) => h_flex().id(`w-${i}`).gap(8).items_center()
          .child(div().flex_none().size(6).rounded(3).bg(c))
          .child(div().flex_none().font_weight(600).text_color(c).child(t))
          .child(div().flex_1().min_w(0).truncate().text_color(C.overlay1).child(sub)))),
    ];
  }
}
