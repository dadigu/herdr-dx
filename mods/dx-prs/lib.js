// Shared by the panel (main.js) and its dialogs (dialogs.js): gh/GraphQL
// helpers, the review/check state tables and time labels.
import { exec } from "herdr";
import { div, svg } from "gpui-kit";
import { C, ICON, ago } from "./kit.js";

// Review bots (and Linear's linkback bot) aren't people.
export const BOT = /(\[bot\]|bot)$|^(coderabbitai|copilot|github-actions|sonarcloud|vercel|netlify|linear)/i;

export async function gh(args, cwd) {
  const r = await exec("gh", args, cwd ? { cwd } : undefined);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
  return r.stdout;
}

// GraphQL via gh. `optional(path)` says which errors to tolerate (the field
// just comes back null); any other error throws.
export async function gql(query, optional = () => false) {
  const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`]);
  let body;
  try { body = JSON.parse(r.stdout); } catch { body = null; }
  const errors = body?.errors ?? [];
  const fatal = errors.find((e) => !optional(e.path ?? []));
  if (fatal) throw new Error(fatal.message);
  if (!body?.data) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
  return body.data;
}

// The PR's icon says where review stands.
export function stateOf(p) {
  if (p.draft) return { icon: "pr-draft", color: C.overlay1, label: "Draft", short: "Draft" };
  if (p.askedMe) return { icon: "eye", color: C.peach, label: "Your review", short: "Yours" };
  if (p.review === "APPROVED") return { icon: "merge", color: C.green, label: "Approved", short: "Approved" };
  if (p.review === "CHANGES_REQUESTED") return { icon: "pencil", color: C.red, label: "Changes requested", short: "Changes" };
  if (p.review === "REVIEW_REQUIRED") return { icon: "pr", color: C.yellow, label: "Needs review", short: "Review" };
  return { icon: "pr", color: C.blue, label: "Open", short: "Open" };
}

// A statusCheckRollup state -> how the row's checks slot shows it.
export function checkOf(state) {
  if (state === "SUCCESS") return { label: "pass", icon: "check", color: C.green };
  if (state === "FAILURE" || state === "ERROR") return { label: "fail", icon: "x", color: C.red };
  if (state === "PENDING" || state === "EXPECTED") return { label: "running", icon: "dot", color: C.yellow };
  return null;
}

// CI status icon (`checkOf` result): a 16px tinted disc in the status colour
// holding a glyph (✓ pass, ✗ fail, solid dot running). While running, the
// disc's tint breathes; opacity only, since size animation steps by whole
// pixels and looks janky.
export function ciIcon(ck) {
  const disc = div().relative().flex_none().size(16).rounded_full().flex().items_center().justify_center();
  if (ck.label === "running") return disc
    .child(div().absolute().left(0).top(0).size(16).rounded_full().bg(ck.color)
      .loop("opacity", { from: 0.05, to: 0.4, period: 2600, easing: "ease-in-out" }))
    .child(div().size(7).rounded_full().bg(ck.color));
  return disc.bg(`${ck.color}24`).child(svg(ICON(ck.label === "pass" ? "check-bold" : "x")).size(10).text_color(ck.color));
}

// "5m" (never under a minute: the list's age column).
export const age = (t) => { const a = ago(t); return a === "now" ? "1m" : a; };
// "just now" / "5m" (conversation rows).
export const agoJust = (t) => ago(t, { now: "just now" });
// "just now" / "5m ago" (sentences: synced, opened, updated).
export const since = (t) => { const a = ago(t); return a === "now" ? "just now" : `${a} ago`; };
