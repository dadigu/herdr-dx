// Notification center for the right panel: GitHub (via `gh`) and Linear
// (GraphQL, read-only key LINEAR_API_KEY from the .env next to settings.json) mixed,
// newest first. Without the key, only GitHub shows.
//
// Read-only on purpose: nothing is written back to GitHub or Linear.
// "Seen" is local to this panel (localStorage): opening a row marks it seen,
// and a GitHub thread with new activity since counts as unseen again.
//
// Keys while focused: j/k move, g/G top/bottom, enter open (marks seen),
// h/l (or tab, 1/2/3) filter, u unseen only, y copy link, r refresh, esc back.
// `⌃␣ o n` (statusline keymap.json) toggles the panel and focuses the list.
//
// Talks to (see AGENTS.md › Contracts): produces shared "dx-inbox.unseen"
// (tab badge) and "dx-inbox.index" (palette), the Dock badge;
// handles dx-inbox.focus / dx-inbox.refresh.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { exec, setBadge, readTextFile, home, checking, window } from "herdr";
import { C, T, ICON, ago, setSharedIfChanged, missing, openUrl, isMac } from "./kit.js";
import { config } from "./kit-config.js";
import { panelFocus, panelLeave, commandLoop, listKeys, copyFlash, reveal, syncedText, panelHeader, seg, segBar, panelFooter, errorCard, listRow, emptyState, setupState, panelCard, watchBlur } from "./kit-panel.js";

const FILTERS = ["all", "github", "linear"];
const ROW_H = 60;
const REFRESH_MS = 60_000;
const LINEAR_TIMEOUT_MS = 15_000;

// Colour tables are functions so a theme switch applies live.
const SOURCE = () => ({ github: { icon: "github", color: C.text }, linear: { icon: "linear", color: C.lavender } });
const GH_REASON = () => ({
  review_requested: ["review requested", C.peach], mention: ["mentioned you", C.blue], team_mention: ["team mentioned", C.blue],
  assign: ["assigned", C.yellow], author: ["your thread", C.subtext0], comment: ["comment", C.subtext0],
  ci_activity: ["CI", C.red], state_change: ["state changed", C.teal], subscribed: ["subscribed", C.overlay2],
  manual: ["subscribed", C.overlay2], security_alert: ["security", C.red],
});
const LN_TYPE = () => ({
  issueMention: ["mentioned you", C.blue], issueCommentMention: ["mentioned you", C.blue], issueAssignedToYou: ["assigned", C.yellow],
  issueNewComment: ["comment", C.subtext0], issueCommentReaction: ["reaction", C.overlay2], issueStatusChanged: ["status changed", C.teal],
  issuePriorityChanged: ["priority changed", C.peach], issueBlocking: ["blocking", C.red], issueUnblocked: ["unblocked", C.green],
  issueDue: ["due soon", C.peach], issueCreated: ["new issue", C.subtext0], issueSubscribed: ["subscribed", C.overlay2],
  projectUpdateCreated: ["project update", C.pink], projectUpdateMentionPrompt: ["mentioned you", C.blue],
  pullRequestApproved: ["approved", C.green], pullRequestChangesRequested: ["changes requested", C.red],
  pullRequestCommented: ["commented", C.subtext0], pullRequestReviewRequested: ["review requested", C.yellow],
  pullRequestMerged: ["merged", C.mauve], feedSummaryGenerated: ["feed summary", C.overlay2],
});
const GH_KIND = (ciFailed) => ({
  PullRequest: { icon: "pr", name: "PR", color: C.green },
  Issue: { icon: "issue", name: "Issue", color: C.green },
  Release: { icon: "release", name: "Release", color: C.sky },
  Discussion: { icon: "comment", name: "Discussion", color: C.blue },
  Commit: { icon: "commit", name: "Commit", color: C.subtext0 },
  CheckSuite: { icon: ciFailed ? "ci-fail" : "ci-pass", name: "CI", color: ciFailed ? C.red : C.green },
  RepositoryVulnerabilityAlert: { icon: "security", name: "Security", color: C.red },
});

// api.github.com/repos/o/r/pulls/12 -> github.com/o/r/pull/12
function ghWebUrl(n) {
  const api = n.subject?.url;
  const repo = n.repository?.html_url ?? "https://github.com/notifications";
  if (!api) return repo;
  return api.replace("https://api.github.com/repos/", "https://github.com/")
    .replace(/\/pulls\/(\d+)$/, "/pull/$1").replace(/\/commits\/([0-9a-f]+)$/, "/commit/$1")
    .replace(/\/releases\/\d+$/, "/releases");
}

const LINEAR_QUERY = `{ viewer { organization { urlKey } } notifications(first: 50) { nodes { id type readAt createdAt updatedAt actor { name }
  ... on IssueNotification { issue { identifier title url team { key } } }
  ... on ProjectNotification { project { name url } projectUpdate { url } }
  ... on PullRequestNotification { pullRequestId } } } }`;

export default class Notifications extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.items = [];
    this.errors = {};
    this.sel = 0;
    this.filter = "all";
    this.unseenOnly = false;
    this.loading = true;
    try { this.seen = new Set(JSON.parse(localStorage.getItem("seen") ?? "[]")); } catch { this.seen = new Set(); }
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
    commandLoop(cx, { focus: () => panelFocus(this), refresh: (_a, cx) => this.refresh(cx) });
  }

  saveSeen() {
    // Keep the set bounded: only keys for items still listed, plus recent ones.
    const live = new Set(this.items.map((i) => i.seenKey));
    const keep = [...this.seen].filter((k) => live.has(k)).slice(-500);
    this.seen = new Set(keep);
    try { localStorage.setItem("seen", JSON.stringify(keep)); } catch {}
  }

  refresh(cx) {
    if (checking()) return;
    if (this.refreshing) return; // one at a time; the next tick catches up
    this.refreshing = this.loading = true;
    cx.spawn(async (cx) => {
      this.noGithub = await missing("gh");
      const [gh, ln] = await Promise.all([this.noGithub ? [] : this.loadGithub(), this.loadLinear(cx)]);
      const items = [...(gh ?? this.items.filter((i) => i.source === "github")), ...(ln ?? this.items.filter((i) => i.source === "linear"))];
      items.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
      const selId = this.visible()[this.sel]?.id;
      this.items = items;
      const idx = this.visible().findIndex((i) => i.id === selId);
      this.sel = idx >= 0 ? idx : Math.min(this.sel, Math.max(0, this.visible().length - 1));
      this.refreshing = this.loading = false;
      this.loadedOnce = true;
      this.lastRefresh = Date.now();
      this.publish();
      cx.notify();
    });
  }

  async loadGithub() {
    try {
      const r = await exec("gh", ["api", "notifications?per_page=50"]);
      if (r.code !== 0) {
        // Signed out: the setup card says what to run, not gh's raw message.
        if (/auth login|not logged|authenticat/i.test(r.stderr)) { this.ghAuth = true; delete this.errors.github; return null; }
        throw new Error(r.stderr.trim() || `gh exited ${r.code}`);
      }
      this.ghAuth = false;
      delete this.errors.github;
      const reasons = GH_REASON();
      return JSON.parse(r.stdout).map((n) => {
        const [label, color] = reasons[n.reason] ?? [n.reason.replace(/_/g, " "), C.subtext0];
        const title = n.subject?.title ?? "(no title)";
        const num = /\/(?:pulls|issues)\/(\d+)$/.exec(n.subject?.url ?? "")?.[1];
        const kind = GH_KIND(/fail|cancel|error/i.test(title))[n.subject?.type] ?? { icon: "comment", name: n.subject?.type ?? "", color: C.subtext0 };
        const [owner, repo] = (n.repository?.full_name ?? "/").split("/");
        return {
          id: `gh:${n.id}`, seenKey: `gh:${n.id}:${n.updated_at}`, source: "github", unread: n.unread,
          title, owner, where: repo, ref: num ? `#${num}` : "", kind,
          label, color, time: n.updated_at, url: ghWebUrl(n), actor: "",
        };
      });
    } catch (e) {
      this.errors.github = String(e.message ?? e);
      return null;
    }
  }

  // LINEAR_API_KEY from .env (see shared config()), read on every refresh so a
  // new or fixed key works without a reload.
  async linearKey() {
    return (await config()).env.LINEAR_API_KEY || null;
  }

  async loadLinear(cx) {
    // A request still hanging from last time: keep what we have.
    if (this.lnPending) return null;
    try {
      const key = await this.linearKey();
      if (!key) { this.noLinear = true; delete this.errors.linear; return []; }
      this.noLinear = false;
      const req = fetch("https://api.linear.app/graphql", {
        method: "POST", headers: { Authorization: key, "Content-Type": "application/json" }, body: JSON.stringify({ query: LINEAR_QUERY }),
      }).then((res) => res.json());
      this.lnPending = req;
      req.catch(() => {}).finally(() => { if (this.lnPending === req) this.lnPending = null; });
      const body = await Promise.race([req, new Promise((r) => cx.timer.after(LINEAR_TIMEOUT_MS, () => r(null)))]);
      if (!body) throw new Error("Linear timed out");
      if (body.errors?.length) throw new Error(body.errors[0].message);
      delete this.errors.linear;
      // The workspace's URL slug, for Linear links elsewhere (PR preview).
      setSharedIfChanged("dx-inbox.linearWorkspace", body.data.viewer?.organization?.urlKey ?? null);
      const types = LN_TYPE();
      return body.data.notifications.nodes.map((n) => {
        if (n.pullRequestId) {
          // Linear's API gives these only an id (no title or link): say what happened.
          const [label, color] = types[n.type] ?? ["pull request", C.subtext0];
          return {
            id: `ln:${n.id}`, seenKey: `ln:${n.id}`, source: "linear", unread: !n.readAt,
            title: `Pull request ${label}`,
            owner: "", where: "", ref: "",
            kind: { icon: "pr", name: "Pull request", color: C.green },
            label, color, time: n.createdAt, url: "https://linear.app/inbox", actor: n.actor?.name ?? "",
          };
        }
        const [label, color] = types[n.type] ?? [n.type.replace(/([A-Z])/g, " $1").toLowerCase().trim(), C.subtext0];
        const issue = n.issue, project = n.project;
        const kind = issue ? { icon: "issue", name: "Issue", color: C.lavender } : { icon: "project", name: "Project", color: C.pink };
        return {
          id: `ln:${n.id}`, seenKey: `ln:${n.id}`, source: "linear", unread: !n.readAt,
          title: issue ? issue.title : project?.name ?? (n.type === "feedSummaryGenerated" ? "Your feed summary is ready" : "Update"),
          owner: "", where: issue ? "" : project?.name ?? "", ref: issue ? issue.identifier : "", kind,
          label, color, time: n.createdAt, url: issue?.url ?? n.projectUpdate?.url ?? project?.url ?? "https://linear.app/inbox",
          actor: n.actor?.name ?? "",
        };
      });
    } catch (e) {
      this.errors.linear = String(e.message ?? e);
      return null;
    }
  }

  isUnseen(i) { return i.unread && !this.seen.has(i.seenKey); }

  // The tab bar's Inbox button shows this count; the palette lists the index.
  publish() {
    const n = this.items.filter((i) => this.isUnseen(i)).length;
    setSharedIfChanged("dx-inbox.unseen", n);
    // Dock / app-switcher badge; only call when it changes (first publish sets it on start).
    const badge = n > 0 ? String(n > 99 ? "99+" : n) : null;
    if (this.badge !== badge) { this.badge = badge; setBadge(badge); }
    setSharedIfChanged("dx-inbox.index", this.items.slice(0, 60).map((i) => ({ id: i.id, title: i.title, where: [i.owner, i.where, i.ref].filter(Boolean).join(" "), label: i.label, url: i.url, source: i.source, unseen: this.isUnseen(i) })));
  }

  visible() {
    return this.items.filter((i) => (this.filter === "all" || i.source === this.filter) && (!this.unseenOnly || this.isUnseen(i)));
  }

  open(item) {
    if (!item) return;
    openUrl(item.url);
    this.seen.add(item.seenKey);
    this.saveSeen();
    this.publish();
  }

  setFilter(f) { this.filter = f; this.sel = 0; }

  onKey(e, cx, vis) {
    if (listKeys(e, cx, {
      len: vis.length, sel: this.sel, setSel: (i) => { this.sel = i; },
      refresh: () => this.refresh(cx), leave: () => panelLeave(this), copy: () => copyFlash(this, cx, vis[this.sel]?.url),
    })) return;
    const k = e.keystroke;
    const fi = FILTERS.indexOf(this.filter), nF = FILTERS.length;
    if (k === "enter" || k === "o") this.open(vis[this.sel]);
    else if (k === "l" || k === "right") this.setFilter(FILTERS[Math.min(nF - 1, fi + 1)]);
    else if (k === "h" || k === "left") this.setFilter(FILTERS[Math.max(0, fi - 1)]);
    else if (k === "tab") this.setFilter(FILTERS[(fi + 1) % nF]);
    else if (k === "shift-tab") this.setFilter(FILTERS[(fi + nF - 1) % nF]);
    else if (k === "1" || k === "2" || k === "3") this.setFilter(FILTERS[Number(k) - 1]);
    else if (k === "u") { this.unseenOnly = !this.unseenOnly; this.sel = 0; }
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  render(cx) {
    const vis = this.visible();
    if (this.sel >= vis.length) this.sel = Math.max(0, vis.length - 1);
    const active = this.handle.is_focused();
    watchBlur(this, cx, active);
    const count = (src) => this.items.filter((i) => (src === "all" || i.source === src) && this.isUnseen(i)).length;
    const source = SOURCE();
    reveal(this, this.scroll, `${this.filter}|${this.unseenOnly}|${vis[this.sel]?.id}`, this.sel);

    const tab = (f, label, icon) => seg(`f-${f}`, label, {
      on: this.filter === f, n: count(f), icon, iconColor: source[f]?.color,
      onClick: (_e, cx) => { this.setFilter(f); cx.notify(); },
    });
    const header = panelHeader({
      icon: "bell", title: "Inbox", loading: this.loading,
      right: [this.unseenOnly && h_flex().h(18).px(7).rounded(9).items_center().bg(`${C.peach}26`).text_color(C.peach).text_size(10.5).font_weight(600).child("unseen")],
      below: [segBar(tab("all", "All"), tab("github", "GitHub", "github"), tab("linear", "Linear", "linear"))],
    });

    // [logo tile]  Title ......................... 2h
    //              ⊙ repo #123   [review requested]  actor
    const row = (it, idx) => {
      const unseen = this.isUnseen(it);
      const src = source[it.source];
      const reason = h_flex().flex_none().h(16).px(6).rounded(8).items_center().bg(`${it.color}26`).text_color(it.color).text_size(10).font_weight(600).child(it.label);
      const tile = div().flex_none().size(30).rounded(9).flex().items_center().justify_center()
        .bg(unseen ? C.surface1 : C.surface0).border_1().border_color(unseen ? C.mauve : T)
        .child(svg(ICON(src.icon)).size(15).text_color(unseen ? src.color : C.overlay1));
      return listRow(`n-${it.id}`, ROW_H, idx === this.sel, active).gap(10).px(8)
        .on_click((e, cx) => { this.sel = idx; if (e.click_count >= 2) this.open(it); this.handle.focus(); cx.notify(); })
        .child(tile)
        .child(v_flex().flex_1().min_w(0).gap(5)
          .child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(unseen ? C.text : C.overlay2).when(unseen, (el) => el.font_weight(600)).child(it.title))
            .child(div().flex_none().text_size(10.5).text_color(unseen ? C.subtext0 : C.overlay0).child(ago(it.time))))
          .child(h_flex().gap(6).items_center().text_size(10.5).min_w(0)
            .child(svg(ICON(it.kind.icon)).size(12).flex_none().text_color(unseen ? it.kind.color : C.overlay0))
            .when(Boolean(it.owner), (el) => el.child(div().flex_none().text_color(C.overlay0).child(`${it.owner}/`)))
            .child(div().flex_none().text_color(unseen ? C.subtext1 : C.overlay1).child(it.where))
            .when(Boolean(it.ref), (el) => el.child(div().flex_none().text_color(C.overlay1).font_weight(600).child(it.ref)))
            .child(reason)
            .when(Boolean(it.actor), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(C.overlay0).child(it.actor)))));
    };

    const errors = Object.entries(this.errors).filter(([src]) => this.filter === "all" || this.filter === src);
    // Once loaded, a background refresh keeps the empty state up.
    const empty = (!this.loading || this.loadedOnce) && vis.length === 0 && errors.length === 0;
    const where = { all: "GitHub or Linear", github: "GitHub", linear: "Linear" }[this.filter];
    return panelCard(v_flex().id("root").size_full().overflow_hidden().text_color(C.text), active)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx, vis))
      .child(header)
      .children(errors.map(([src, msg]) => errorCard(`${src}: ${msg}`)))
      .when(Boolean(this.ghAuth) && this.filter !== "linear", (el) => el.child(setupState({
        icon: "github", title: "GitHub is signed out",
        sub: "Sign gh in to see your GitHub notifications here.",
        code: "gh auth login",
      })))
      .when(empty && this.noGithub && this.noLinear, (el) => el.child(setupState({
        icon: "bell", title: "Nothing connected yet",
        sub: "The Inbox shows GitHub notifications (gh) and Linear ones (LINEAR_API_KEY in Herdr's .env).",
        code: isMac() ? "brew install gh && gh auth login" : "gh auth login  # gh: cli.github.com",
      })))
      .when(empty && !(this.noGithub && this.noLinear), (el) => el.child(emptyState({
        icon: "bell", tint: this.filter === "linear" ? C.lavender : C.mauve,
        title: this.unseenOnly ? "Nothing unseen" : "All caught up",
        sub: this.unseenOnly ? "You've seen everything here." : `No ${where} notifications right now.`,
        synced: syncedText(this.lastRefresh), keys: [this.unseenOnly ? ["u", "show all"] : ["r", "refresh"]],
      })))
      // Direct children are the rows, so reveal() can index them.
      .when(!empty, (el) => el.child(v_flex().id("list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(vis.map((it, i) => row(it, i)))))
      .child(panelFooter({
        active, flash: this.flash,
        hints: [["j/k", "move"], ["↵", "open"], ["h/l", "filter"], ["H/L", "panel"], ["u", "unseen"], ["y", "copy"], ["r", "refresh"], ["esc", "back"]],
        focusKey: "⌃␣ o n", focusText: "or click a row",
      }));
  }
}
