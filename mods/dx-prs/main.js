// Pull requests panel (right panel view): open PRs from GitHub via `gh`.
//
// Tabs: "This repo" (the focused pane's repo), "Mine" (authored by you, any repo)
// and "All" (anything involving you, your own repos, and dx.toml [github] orgs),
// grouped by repo. Each PR shows head -> base, review decision, checks, size, author.
//
// Keys while focused: j/k move, g/G top/bottom, h/l switch tab,
// enter review in tuicr (new tab in the current space), space details
// (J/K next/prev PR, n/N walk unresolved threads + comments, o opens one),
// m merge / a approve / c comment / R re-run failed checks (each behind a
// confirm dialog, see dialogs.js), o open in browser, y copy link, r refresh,
// esc or ctrl+h back. `⌃␣ o p` toggles the panel and focuses it.
//
// Talks to (see AGENTS.md › Contracts): produces shared "dx-prs.index" (palette);
// reads/writes "dx-prs.changed" (dialogs -> panel refresh); handles dx-prs.focus,
// dx-prs.refresh, dx-prs.<review|merge|approve|comment|rerun|preview|select>:<id>.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { exec, focused, run, home, appHome, props, openOverlay, shared, notify, checking, window } from "herdr";
import * as fs from "fs/promises";
import { C, ICON, setSharedIfChanged, expandHome, missing, loginArgv, openUrl, isMac } from "./kit.js";
import { config, asList } from "./kit-config.js";
import { panelFocus, panelLeave, commandLoop, listKeys, copyFlash, reveal, syncedText, panelHeader, seg, segBar, panelFooter, errorCard, listRow, emptyState, setupState, panelCard, watchBlur } from "./kit-panel.js";
import { Dialog, dialogSize } from "./dialogs.js";
import { BOT, gql, stateOf, checkOf, ciIcon, age } from "./lib.js";


const TABS = ["repo", "mine", "all"];
const ROW_H = 64, HEAD_H = 28;
const REFRESH_MS = 90_000;
const OPEN = "is:open is:pr archived:false";
// "All": anything involving you, repos you own, and dx.toml [github] orgs.
const allQueries = (me, orgs) => [`${OPEN} involves:@me`, ...(me ? [`${OPEN} user:${me}`] : []), ...orgs.map((o) => `${OPEN} org:${o}`)];
// Where "review" looks for a local checkout: dx.toml [github] repos_roots.
const REPOS_ROOTS = ["~/Development", "~/code", "~/src", "~/projects", "~"];

const FIELDS = `number title url isDraft updatedAt headRefName baseRefName additions deletions reviewDecision mergeable
  author { login } repository { nameWithOwner }
  reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  latestReviews(first: 10) { nodes { author { login } state } }
  reviewThreads(first: 100) { nodes { isResolved } }`;

// One GraphQL request for every tab asked for (aliased searches).
function listQuery(tabs, repo, all) {
  const search = (alias, q) => `${alias}: search(query: ${JSON.stringify(q)}, type: ISSUE, first: 50) { nodes { ... on PullRequest { ${FIELDS} } } }`;
  const parts = ["viewer { login }"];
  if (tabs.includes("repo")) parts.push(search("repo", `${OPEN} repo:${repo}`));
  if (tabs.includes("mine")) parts.push(search("mine", `${OPEN} author:@me`));
  if (tabs.includes("all")) all.forEach((q, i) => { parts.push(search(`all${i}`, q)); });
  return `{ ${parts.join("\n")} }`;
}
const nodesOf = (s) => (s?.nodes ?? []).filter((n) => n && n.number);

// Avatars: GitHub's, downloaded once into data/dx-prs/avatars (image() only reads
// the app's own folder). Until one lands, initials on a colour fixed per login.
const AVATAR_DIR = "data/dx-prs/avatars";
const avatarFile = (login) => `${login.replace(/[^\w.-]/g, "_")}.png`;
const FACE_COLORS = ["mauve", "pink", "peach", "yellow", "green", "teal", "sky", "blue", "lavender", "flamingo", "maroon"];
function faceColor(login) { let h = 0; for (const ch of login) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return C[FACE_COLORS[h % FACE_COLORS.length]]; }
const initials = (login) => (login.replace(/\[bot\]$/, "").split(/[-_.]/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2) || login.slice(0, 2)).toUpperCase();
const REVIEW_TIP = { Draft: "Draft", "Your review": "Your review is requested", Approved: "Approved", "Changes requested": "Changes requested", "Needs review": "Needs review", Open: "Open, no review required" };

export default class Prs extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    // An overlay copy of this mod: one of the dialogs.
    if (props()?.mode) { this.dlg = new Dialog(this, props().mode, props(), cx); return; }
    this.scroll = ScrollHandle.new();
    this.tab = "repo";
    this.data = { repo: [], mine: [], all: [] };
    this.error = {};
    this.loading = {};
    this.synced = {};
    this.gen = { repo: 0, mine: 0, all: 0 }; // per tab: only the newest request lands
    this.detectGen = 0;
    this.sel = 0;
    this.me = null;
    this.repo = null; // nameWithOwner of the focused pane's repo
    this.repoDir = null;
    this.cwd = focused()?.cwd ?? null; // the cwd the repo tab is for
    this.seenChange = shared("dx-prs.changed");
    this.refresh(cx, TABS, { detect: true });
    cx.timer.every(REFRESH_MS, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
    const open = (mode) => (id, cx) => { const pr = this.find(id); if (pr) mode === "review" ? this.review(pr, cx) : this.dialog(mode, pr); };
    commandLoop(cx, {
      focus: () => panelFocus(this),
      refresh: (_a, cx) => this.refresh(cx),
      select: (id) => { const i = this.prs().findIndex((x) => x.id === id); if (i >= 0) this.sel = i; },
      review: open("review"), merge: open("merge"), approve: open("approve"), comment: open("comment"), rerun: open("rerun"), preview: open("preview"),
    });
  }

  shape(n) {
    const requested = (n.reviewRequests?.nodes ?? []).map((r) => r.requestedReviewer?.login).filter(Boolean);
    return {
      id: `${n.repository.nameWithOwner}#${n.number}`,
      repo: n.repository.nameWithOwner, number: n.number, title: n.title, url: n.url,
      draft: n.isDraft, head: n.headRefName, base: n.baseRefName,
      add: n.additions, del: n.deletions, author: n.author?.login ?? "ghost",
      review: n.reviewDecision, checks: n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null,
      conflict: n.mergeable === "CONFLICTING", updated: n.updatedAt,
      unresolved: (n.reviewThreads?.nodes ?? []).filter((t) => !t.isResolved).length,
      mine: n.author?.login === this.me, askedMe: requested.includes(this.me),
      requested: requested.filter((l) => !/\s/.test(l)),
      // People only (no review bots), deciders first: approved / changes requested, then comments.
      reviewers: [...new Set((n.latestReviews?.nodes ?? [])
        .filter((r) => r.state !== "PENDING" && r.author?.login && !BOT.test(r.author.login) && r.author.login !== n.author?.login)
        .sort((a, b) => Number(b.state !== "COMMENTED") - Number(a.state !== "COMMENTED"))
        .map((r) => r.author.login))],
    };
  }

  // Which repo a folder is in, via gh (handles any remote spelling). undefined: couldn't tell.
  async detectRepo(cwd) {
    try {
      const r = await exec("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd });
      const repo = r.code === 0 ? r.stdout.trim() : null;
      const dir = repo ? (await exec("git", ["rev-parse", "--show-toplevel"], { cwd })).stdout.trim() : null;
      return { repo, dir };
    } catch { return undefined; }
  }

  // Fetch `tabs` in one request. detect: look up the repo of this.cwd first;
  // onlyIfMoved: skip the repo tab when that repo didn't change.
  refresh(cx, tabs = TABS, { detect = false, onlyIfMoved = false } = {}) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      let want = [...tabs];
      const dropRepo = () => { want = want.filter((t) => t !== "repo"); };
      if (want.includes("repo") && detect && this.cwd) {
        const d = ++this.detectGen;
        const found = await this.detectRepo(this.cwd);
        if (d !== this.detectGen) dropRepo(); // a newer lookup owns the repo tab
        else if (found) {
          const moved = found.repo !== this.repo;
          this.repo = found.repo;
          if (found.dir) this.repoDir = found.dir;
          if (!moved && onlyIfMoved) dropRepo();
        } else if (onlyIfMoved) dropRepo();
      } else if (onlyIfMoved) dropRepo();
      if (want.includes("repo") && !this.repo) {
        this.gen.repo++; this.data.repo = []; this.error.repo = null; this.loading.repo = false;
        dropRepo();
      }
      if (!want.length) { this.clamp(); cx.notify(); return; }
      const gen = {}, repo = this.repo;
      for (const t of want) { gen[t] = ++this.gen[t]; this.loading[t] = true; }
      cx.notify();
      let data = null, err = null;
      // No gh, or gh signed out: a setup card instead of errors.
      this.setup = (await missing("gh")) ? "install" : null;
      if (this.setup) { for (const t of want) this.loading[t] = false; cx.notify(); return; }
      const cfg = await config();
      this.reposRoots = asList(cfg.github?.repos_roots, REPOS_ROOTS);
      const all = allQueries(this.me, asList(cfg.github?.orgs));
      try { data = await gql(listQuery(want, repo, all)); } catch (e) { err = String(e.message ?? e); }
      if (err && /auth login|not logged|authenticat/i.test(err)) { this.setup = "auth"; err = null; }
      if (data) this.me = data.viewer.login;
      for (const t of want) {
        if (gen[t] !== this.gen[t]) continue;
        this.loading[t] = false;
        this.synced[t] = Date.now();
        this.error[t] = err;
        if (err) continue;
        if (t === "repo") this.data.repo = nodesOf(data.repo).map((n) => this.shape(n)).sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
        if (t === "mine") this.data.mine = this.grouped(nodesOf(data.mine).map((n) => this.shape(n)));
        if (t === "all") {
          const seen = new Map();
          all.forEach((_q, i) => { for (const n of nodesOf(data[`all${i}`])) seen.set(`${n.repository.nameWithOwner}#${n.number}`, n); });
          this.data.all = this.grouped([...seen.values()].map((n) => this.shape(n)));
        }
      }
      if (data) { this.share(); this.fetchAvatars(cx); }
      this.clamp();
      cx.notify();
    });
  }

  // Fetch any avatars we haven't got yet (once per login per session).
  fetchAvatars(cx) {
    this.avatars ??= new Set();
    this.avatarTried ??= new Set();
    const logins = new Set();
    for (const k of TABS) for (const p of this.data[k]) { logins.add(p.author); for (const l of [...p.requested, ...p.reviewers]) logins.add(l); }
    const todo = [...logins].filter((l) => l && l !== "ghost" && !this.avatarTried.has(l));
    if (!todo.length) return;
    todo.forEach((l) => { this.avatarTried.add(l); });
    cx.spawn(async (cx) => {
      const dir = `${appHome()}/${AVATAR_DIR}`;
      await fs.mkdir(dir, { recursive: true }).catch(() => {});
      const have = new Set(await fs.readdir(dir).catch(() => []));
      let got = false;
      for (const l of todo) {
        let ok = have.has(avatarFile(l));
        if (!ok) {
          const file = `${dir}/${avatarFile(l)}`;
          ok = (await exec("curl", ["-sfL", "--max-time", "8", "-o", file, `https://github.com/${l.replace(/\[bot\]$/, "")}.png?size=80`])).code === 0;
          if (!ok) await fs.unlink(file).catch(() => {});
        }
        if (ok) { this.avatars.add(l); got = true; }
      }
      if (got) cx.notify();
    });
  }

  // Stacks, from branches alone: a PR whose base is another PR's head in the
  // same list sits on it. Children follow their parent, newest first, and get
  // a depth for the tree. Memoised per list, since prs() runs every frame.
  ordered(list) {
    if (this.orderMemo?.src === list) return this.orderMemo.out;
    const byHead = new Map(list.map((q) => [`${q.repo}:${q.head}`, q]));
    const parent = (q) => { const o = byHead.get(`${q.repo}:${q.base}`); return o && o !== q ? o : null; };
    const kids = new Map();
    for (const q of list) { const o = parent(q); if (o) { if (!kids.has(o.id)) kids.set(o.id, []); kids.get(o.id).push(q); } }
    const out = [], seen = new Set();
    this.depth = new Map();
    const walk = (q, d) => {
      if (seen.has(q.id)) return; seen.add(q.id); out.push(q); this.depth.set(q.id, d);
      for (const c of (kids.get(q.id) ?? []).sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))) walk(c, d + 1);
    };
    for (const q of list) if (!parent(q)) walk(q, 0);
    for (const q of list) walk(q, 0); // cycles, just in case
    this.orderMemo = { src: list, out };
    return out;
  }

  // Repo groups, most recently active first; inside a group, newest first.
  grouped(list) {
    const latest = {};
    for (const p of list) latest[p.repo] = Math.max(latest[p.repo] ?? 0, Date.parse(p.updated));
    return list.sort((a, b) => latest[b.repo] - latest[a.repo] || a.repo.localeCompare(b.repo) || Date.parse(b.updated) - Date.parse(a.updated));
  }

  prs() { return this.ordered(this.data[this.tab] ?? []); }

  // A compact list for other mods (the command palette).
  share() {
    const seen = new Map();
    for (const k of TABS) for (const p of this.data[k]) {
      const st = stateOf(p);
      seen.set(p.id, { id: p.id, title: p.title, repo: p.repo, number: p.number, state: st.label, color: st.color, mine: p.mine, urgent: Boolean(p.askedMe && !p.draft) });
    }
    setSharedIfChanged("dx-prs.index", [...seen.values()].slice(0, 200));
  }

  find(id) { for (const k of TABS) { const p = this.data[k].find((x) => x.id === id); if (p) return p; } return null; }

  // Opens a dialog (an overlay copy of this mod) for one PR.
  dialog(mode, p) {
    if (!p) return;
    const [width, height] = dialogSize(mode);
    // The preview gets the panel's list so J/K can step through it.
    const queue = mode === "preview" ? this.prs() : undefined;
    openOverlay({ mod: "dx-prs", kind: "dialog", width, height, props: { mode, pr: p, queue } });
  }

  // Rows as drawn: repo headers (Mine/All tabs) and PRs.
  entries() {
    const list = this.prs();
    if (this.tab === "repo") return list.map((p) => ({ pr: p }));
    const count = new Map();
    for (const p of list) count.set(p.repo, (count.get(p.repo) ?? 0) + 1);
    const out = [];
    let last = null;
    for (const p of list) {
      if (p.repo !== last) { out.push({ head: true, repo: p.repo, n: count.get(p.repo) }); last = p.repo; }
      out.push({ pr: p });
    }
    return out;
  }

  clamp() { this.sel = Math.max(0, Math.min(this.sel, this.prs().length - 1)); }

  setTab(tab) { this.tab = tab; this.sel = 0; }

  async localDir(repo) {
    if (this.repo === repo && this.repoDir) return this.repoDir;
    const name = repo.split("/")[1];
    for (const dir of (this.reposRoots ?? REPOS_ROOTS).map((r) => `${expandHome(r, home())}/${name}`)) {
      if (await fs.exists(`${dir}/.git`).catch(() => false)) return dir;
    }
    return home();
  }

  review(p, cx) {
    if (!p) return;
    cx.spawn(async () => {
      if (await missing("tuicr")) {
        notify({ title: "Review needs tuicr", body: "Install it (cargo install tuicr), then press ↵ again.", level: "warning", timeout: 6000 });
        return;
      }
      const folder = await this.localDir(p.repo);
      run("tab.new", { name: `review #${p.number}`, folder, argv: loginArgv('tuicr pr "$1"', `${p.repo}#${p.number}`) });
    });
  }

  onKey(e, cx) {
    const list = this.prs();
    const p = list[this.sel];
    if (listKeys(e, cx, {
      len: list.length, sel: this.sel, setSel: (i) => { this.sel = i; },
      refresh: () => this.refresh(cx, TABS, { detect: true }), leave: () => panelLeave(this), copy: () => copyFlash(this, cx, p?.url),
    })) return;
    const k = e.keystroke;
    const ti = TABS.indexOf(this.tab);
    if (k === "h" || k === "left") this.setTab(TABS[Math.max(0, ti - 1)]);
    else if (k === "l" || k === "right") this.setTab(TABS[Math.min(TABS.length - 1, ti + 1)]);
    else if (k === "tab") this.setTab(TABS[(ti + 1) % TABS.length]);
    else if (k === "enter") this.review(p, cx);
    else if (k === "space") this.dialog("preview", p);
    else if (k === "m") this.dialog("merge", p);
    else if (k === "a") this.dialog("approve", p);
    else if (k === "c") this.dialog("comment", p);
    else if (k === "shift-r" || e.key_char === "R") this.dialog("rerun", p);
    else if (k === "o") { if (p) openUrl(p.url); }
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  render(cx) {
    if (this.dlg) return this.dlg.render(cx);
    // Triggers only queue work (refresh spawns): a dialog changed something on
    // GitHub, or the focused pane moved to another folder (maybe another repo).
    const changed = shared("dx-prs.changed");
    if (changed !== this.seenChange) { this.seenChange = changed; this.refresh(cx); }
    const cwd = focused()?.cwd;
    if (cwd && cwd !== this.cwd) { this.cwd = cwd; this.refresh(cx, ["repo"], { detect: true, onlyIfMoved: true }); }

    const active = this.handle.is_focused();
    watchBlur(this, cx, active);
    const entries = this.entries();
    this.clamp();
    const selected = this.prs()[this.sel];
    const selAt = entries.findIndex((e) => e.pr === selected);
    // Keep the selection in view; moving up onto a group's first PR shows its header too.
    reveal(this, this.scroll, `${this.tab}|${selected?.id}`, selAt > 0 && entries[selAt - 1].head && (this.revealedAt ?? 0) >= selAt ? selAt - 1 : selAt);
    this.revealedAt = selAt;

    const tab = (id, label) => seg(`t-${id}`, label, { on: this.tab === id, n: this.data[id].length, onClick: (_e, cx) => { this.setTab(id); cx.notify(); } });
    const header = panelHeader({
      icon: "pr", title: "Pull requests", loading: this.loading[this.tab],
      below: [segBar(tab("repo", this.repo ? this.repo.split("/")[1] : "This repo"), tab("mine", "Mine"), tab("all", "All"))],
    });

    // (face) Title ............................... ✓ ◉
    //        feature/very-long-branch-na… → develop
    //        #123 · +12 −3 · conflict · 💬3        2h  (💬 = unresolved review threads)
    // Stacked PRs hang under their parent with an elbow and show only their
    // head (their base is the branch right above). Status colour lives only in
    // the icon column on the right; the meta line stays dim.
    const row = (p) => {
      const on = p === selected;
      const st = stateOf(p);
      const checks = checkOf(p.checks);
      const depth = this.depth?.get(p.id) ?? 0;
      // Ready to go: approved, green checks, no conflicts, not a draft.
      const ready = !p.draft && p.review === "APPROVED" && p.checks === "SUCCESS" && !p.conflict;
      const dotSep = () => div().flex_none().text_color(C.surface1).child("·");
      const bgc = on ? C.surface0 : C.mantle;
      // One round face: the avatar if we have it, else initials.
      const face = (login, size, ring) => {
        const col = faceColor(login);
        const has = this.avatars?.has(login);
        return div().flex_none().size(size).rounded_full().overflow_hidden().flex().items_center().justify_center()
          .bg(has ? C.surface0 : `${col}33`)
          .when(Boolean(ring), (el) => el.border_2().border_color(ring))
          .when(has, (el) => el.child(image(`${AVATAR_DIR}/${avatarFile(login)}`).size_full().rounded_full()))
          .when(!has, (el) => el.child(div().text_size(size * 0.38).font_weight(800).text_color(col).child(initials(login))));
      };
      // Mine: who it's waiting on (requested), else who reviewed. Else: the author.
      const people = this.tab === "mine" ? (p.requested.length ? p.requested : p.reviewers) : [p.author];
      let tile;
      if (ready) {
        // Ready to merge: the face gives way to a softly breathing halo around
        // a solid green disc with a bold dark check.
        tile = div().relative().flex_none().size(28)
          .flex().items_center().justify_center()
          .child(div().absolute().left(0).top(0).size(28).rounded_full().bg(`${C.green}33`)
            .loop("opacity", { from: 1, to: 0.3, period: 3000, easing: "ease-in-out" }))
          .child(div().size(22).rounded_full().bg(C.green).border_1().border_color(`${C.text}33`).shadow_sm()
            .flex().items_center().justify_center()
            .child(svg(ICON("check-bold")).size(12).text_color(C.crust)));
      } else if (this.tab === "mine" && people.length === 0) {
        tile = div().relative().flex_none().size(28).rounded_full().border_1().border_color(C.surface2).flex().items_center().justify_center()
          .child(div().text_size(12).font_weight(700).text_color(C.overlay0).child("?"));
      } else if (people.length >= 2) {
        tile = div().relative().flex_none().size(28)
          .child(div().absolute().left(0).top(0).child(face(people[0], 20)))
          .child(div().absolute().left(9).top(9).rounded_full().border_2().border_color(bgc).child(face(people[1], 19)));
      } else {
        tile = div().relative().flex_none().size(28).child(face(people[0], 28, p.mine && this.tab !== "mine" ? C.mauve : null));
      }
      // Fixed-width status column: checks, then review, both tinted discs.
      const status = h_flex().flex_none().gap(4).items_center()
        .child(div().id(`ck-${p.id}`).flex_none().size(16).when(Boolean(checks), (el) => el.tooltip(`Checks ${checks.label}`).child(ciIcon(checks))))
        .child(div().id(`rv-${p.id}`).flex_none().size(16).rounded_full().bg(`${st.color}24`).flex().items_center().justify_center()
          .tooltip(REVIEW_TIP[st.label] ?? st.label).child(svg(ICON(st.icon)).size(11).text_color(st.color)));
      // The elbow joining a stacked PR to the one it sits on.
      const elbow = div().flex_none().w(10).h(18).mt(-6).ml(4).border_l_1().border_b_1().border_color(C.surface2).rounded_bl(4);
      const who = this.tab === "mine"
        ? (p.requested.length ? `waiting on ${p.requested[0]}${p.requested.length > 1 ? ` +${p.requested.length - 1}` : ""}` : p.reviewers[0] ?? "no reviewer")
        : p.mine ? "you" : p.author;
      return listRow(`pr-${p.id}`, ROW_H, on, active).gap(10).px(8)
        .ml(6 + Math.min(depth, 3) * 18)
        .on_click((e, cx) => { this.sel = this.prs().indexOf(p); if (e.click_count >= 2) this.review(p, cx); this.handle.focus(); cx.notify(); })
        .when(depth > 0, (el) => el.pl(0).gap(6).child(elbow))
        .child(tile)
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_weight(600).text_color(p.draft ? C.subtext0 : C.text).child(p.title))
            .child(status))
          // The base always shows (unless stacked); the head gives way.
          .child(h_flex().gap(5).items_center().text_size(10.5).min_w(0)
            .child(div().flex_shrink(1).min_w(0).truncate().text_color(C.subtext0).child(p.head))
            .when(depth === 0, (el) => el
              .child(div().flex_none().text_color(C.overlay0).child("→"))
              .child(div().flex_none().max_w(140).truncate().text_color(C.blue).font_weight(600).child(p.base))))
          .child(h_flex().gap(5).items_center().text_size(10.5).min_w(0).text_color(C.overlay0)
            .child(div().flex_none().child(`#${p.number}`))
            .child(dotSep())
            .child(div().flex_none().child(`+${p.add} −${p.del}`))
            .when(p.conflict, (el) => el.child(dotSep()).child(div().flex_none().text_color(C.red).child("conflict")))
            .when(p.unresolved > 0, (el) => el.child(dotSep()).child(h_flex().id(`ur-${p.id}`).flex_none().gap(3).items_center().text_color(C.peach)
              .tooltip(`${p.unresolved} unresolved review thread${p.unresolved === 1 ? "" : "s"}`)
              .child(svg(ICON("comment")).size(11)).child(String(p.unresolved))))
            .child(div().flex_1().min_w(0))
            .when(Boolean(who), (el) => el.child(div().flex_none().max_w(120).truncate().text_color(C.overlay1).child(who)))
            .child(div().flex_none().child(age(p.updated)))));
    };
    // Repo group header: a neutral repo icon, owner dimmed, repo name, count.
    const groupHead = (e) => {
      const [owner, name] = e.repo.split("/");
      return h_flex().id(`g-${e.repo}`).h(HEAD_H).flex_none().px(14).pt(8).gap(6).items_center()
        .child(svg(ICON("repo")).size(12).flex_none().text_color(C.overlay1))
        .child(div().flex_none().text_size(10.5).text_color(C.overlay0).child(`${owner.toUpperCase()} /`))
        .child(div().flex_none().text_size(10.5).font_weight(600).text_color(C.subtext0).child(name.toUpperCase()))
        .child(div().flex_none().text_size(10.5).font_weight(700).text_color(C.overlay0).child(String(e.n)));
    };

    const err = this.error[this.tab];
    // Once a tab has synced, a background refresh keeps its empty state up.
    const empty = (!this.loading[this.tab] || Boolean(this.synced[this.tab])) && !err && this.prs().length === 0;
    const noRepo = this.tab === "repo" && !this.repo;
    const emptyView = () => emptyState(noRepo
      ? { icon: "repo", tint: C.blue, badge: "?", badgeBg: C.peach, title: "No repo in focus", sub: "Focus a pane inside a GitHub repo to see its PRs.", keys: [["h/l", "other tabs"]] }
      : {
        ...{
          repo: { icon: "pr", tint: C.green, title: `Nothing open in ${this.repo?.split("/")[1] ?? ""}`, sub: "No open pull requests in this repo." },
          mine: { icon: "merge", tint: C.mauve, title: "Nothing of yours open", sub: "Everything you opened is merged or closed." },
          all: { icon: "pr", tint: C.mauve, title: "All clear", sub: "No open PRs involving you." },
        }[this.tab],
        synced: syncedText(this.synced[this.tab]), keys: [["r", "refresh"]],
      });

    const setup = this.setup && setupState(this.setup === "install"
      ? { icon: "github", title: "GitHub CLI needed", sub: "Pull requests come from gh. Install it, then sign in.", code: isMac() ? "brew install gh && gh auth login" : "gh auth login  # gh: cli.github.com" }
      : { icon: "github", title: "Sign in to GitHub", sub: "gh is installed but not signed in.", code: "gh auth login" });
    return panelCard(v_flex().id("root").size_full().overflow_hidden().text_color(C.text), active)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .child(header)
      .when(Boolean(setup), (el) => el.child(setup))
      .when(!setup && Boolean(err), (el) => el.child(errorCard(err)))
      .when(!setup && empty, (el) => el.child(emptyView()))
      // Direct children are the entries, so reveal() can index them.
      .when(!setup && !empty, (el) => el.child(v_flex().id("list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(entries.map((e) => (e.head ? groupHead(e) : row(e.pr))))))
      .child(panelFooter({
        active, flash: this.flash,
        hints: [["j/k", "move"], ["h/l", "tab"], ["H/L", "panel"], ["↵", "review"], ["␣", "details"], ["m", "merge"], ["a", "approve"], ["c", "comment"], ["R", "re-run"], ["o", "browser"], ["r", "refresh"], ["esc", "back"]],
        focusKey: "⌃␣ o p", focusText: "or click a PR",
      }));
  }
}
