// Agenda (right panel view): today's and tomorrow's Apple Calendar events,
// work and personal together, each in its calendar's colour. Data from
// icalPal (the same tool the sketchybar meeting widget uses).
//
// Keys while focused: j/k move, g/G top/bottom, enter join the call (or open
// Calendar), o open Calendar, r refresh, esc/ctrl+h back.
//
// Talks to (see AGENTS.md › Contracts): produces shared "dx-agenda.next" (statusline)
// and "dx-agenda.events" (palette); handles dx-agenda.focus / dx-agenda.refresh.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { exec, checking, window } from "herdr";
import { C, T, ICON, setSharedIfChanged, missing, isMac, openUrl, openPath } from "./kit.js";
import { panelFocus, panelLeave, commandLoop, listKeys, reveal, panelHeader, panelFooter, listRow, setupState, panelCard, watchBlur } from "./kit-panel.js";

const FETCH_MS = 5 * 60_000; // icalPal
const TICK_MS = 60_000; // "now" moves: past/live rows, the next-event banner

// "2026-11-07 09:00:00 +0100" -> ms
const parse = (s) => Date.parse(String(s).replace(" ", "T").replace(/ ?([+-]\d\d)(\d\d)$/, "$1:$2"));
const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);
const dayKey = (ms) => new Date(ms).toDateString();
const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dur = (m) => (m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`);
// "3 events · 4h 30m busy · first 09:00" for one day's events.
function summary(evs) {
  const timed = evs.filter((e) => !e.allDay).sort((a, b) => a.start - b.start);
  if (!timed.length) return evs.length ? "no meetings" : "";
  let busy = 0, curS = null, curE = null;
  for (const e of timed) {
    if (curE == null || e.start > curE) { if (curE != null) busy += curE - curS; curS = e.start; curE = e.end; }
    else curE = Math.max(curE, e.end);
  }
  busy += curE - curS;
  const n = timed.length;
  return `${n} event${n > 1 ? "s" : ""} · ${dur(Math.round(busy / 60000))} busy · first ${hm(timed[0].start)}`;
}
function until(ms) {
  const m = Math.round((ms - Date.now()) / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}
// Calendar colours are #RRGGBBAA or null; keep them, minus the alpha.
const calColor = (c) => (c && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) : C.blue);
const CALL = /(https:\/\/[^\s"<>]*(zoom\.us|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|whereby\.com|webex\.com)[^\s"<>]*)/i;
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ROW = 58, HEAD = 34, HEAD_TMR = 48, ALL = 28, NONE = 30;

export default class Agenda extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.events = [];
    this.selId = null; // selection follows the event, not its index
    this.refresh(cx);
    cx.timer.every(FETCH_MS, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
    cx.timer.every(TICK_MS, (cx) => { this.shareNext(); cx.notify(); });
    commandLoop(cx, { focus: () => panelFocus(this), refresh: (_a, cx) => this.refresh(cx) });
  }

  refresh(cx) {
    if (checking()) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        // icalPal reads macOS Calendar's database: there's no Calendar to read elsewhere.
        this.setup = !isMac() ? "platform" : (await missing("icalPal")) ? "install" : null;
        if (this.setup) { this.loading = false; cx.notify(); return; }
        // +2: icalPal's +1 returns today only; the day after tomorrow is dropped in entries().
        const r = await exec("icalPal", ["eventsToday+2", "-o", "json"]);
        if (r.code !== 0 && !r.stdout.trim()) throw new Error(r.stderr.trim() || `icalPal exited ${r.code}`);
        const seen = new Map();
        for (const e of JSON.parse(r.stdout.trim() || "[]")) {
          const start = parse(e.sctime), end = parse(e.ectime);
          if (!Number.isFinite(start)) continue;
          // icalPal can list a recurring event twice around DST changes: keep the first per day.
          const key = `${e.UUID}|${dayKey(start)}`;
          if (seen.has(key)) continue;
          const text = `${e.conference_url_detected ?? ""} ${e.url ?? ""} ${e.location ?? ""} ${e.notes ?? ""}`;
          seen.set(key, {
            id: key, title: e.title || "(no title)", calendar: e.calendar, color: calColor(e.color),
            start, end: Number.isFinite(end) ? end : start, allDay: e.all_day === 1,
            location: e.location && !CALL.test(e.location) ? e.location.split("\n")[0] : null,
            call: CALL.exec(text)?.[1] ?? (e.conference_url_detected || null),
          });
        }
        // Day by day; within a day, all-day events first, then by start.
        this.events = [...seen.values()].sort((a, b) => dayStart(a.start) - dayStart(b.start) || Number(b.allDay) - Number(a.allDay) || a.start - b.start);
        this.err = this.events.length === 0 && /permission|denied|access|operation not permitted/i.test(r.stderr) ? r.stderr.trim() : null;
        this.shareNext();
        setSharedIfChanged("dx-agenda.events", this.events.map((e) => ({ id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay, calendar: e.calendar, color: e.color, call: e.call })));
      } catch (e) { this.err = String(e.message ?? e); }
      this.loading = false;
      // First load, or the selected event is gone: the first upcoming one.
      if (!this.drawnEvents().some((e) => e.id === this.selId)) this.selId = this.firstUpcoming()?.id ?? null;
      cx.notify();
    });
  }

  next() { return this.events.find((e) => !e.allDay && e.end > Date.now()); }

  // The next timed event, for anything that wants to show it (status bar).
  shareNext() {
    const n = this.next();
    setSharedIfChanged("dx-agenda.next", n ? { title: n.title, start: n.start, end: n.end, color: n.color, call: n.call } : null);
  }

  firstUpcoming() {
    const evs = this.drawnEvents();
    return evs.find((e) => !e.allDay && e.end > Date.now()) ?? evs[0];
  }

  // Day headers + events, as drawn: today and tomorrow (tomorrow always gets a section).
  entries() {
    const out = [];
    const today = dayStart(Date.now());
    const tomorrow = dayStart(today + 36 * 3600000);
    for (const [day, label] of [[today, "TODAY"], [tomorrow, "TOMORROW"]]) {
      // Multi-day events that began earlier count as today.
      const evs = this.events.filter((e) => (day === today ? dayStart(e.start) <= today : dayStart(e.start) === day));
      const date = new Date(day);
      out.push({ head: true, label, tomorrow: label === "TOMORROW", date: `${WD[date.getDay()]} ${date.getDate()} ${MO[date.getMonth()]}`, summary: summary(evs) });
      if (!evs.length) out.push({ none: true, label });
      for (const e of evs) out.push({ ev: e });
    }
    return out;
  }

  // What j/k/G/enter walk: the events actually drawn, in order.
  drawnEvents() { return this.entries().filter((x) => x.ev).map((x) => x.ev); }

  open(e) {
    if (e?.call) openUrl(e.call);
    else if (isMac()) openPath("/System/Applications/Calendar.app");
  }

  onKey(e, cx, evs) {
    const sel = evs.findIndex((x) => x.id === this.selId);
    if (listKeys(e, cx, {
      len: evs.length, sel, setSel: (i) => { this.selId = evs[i]?.id ?? null; },
      refresh: () => this.refresh(cx), leave: () => panelLeave(this),
    })) return;
    const k = e.keystroke;
    if (k === "enter") this.open(evs[sel]);
    else if (k === "o" && isMac()) openPath("/System/Applications/Calendar.app");
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  render(cx) {
    const active = this.handle.is_focused();
    watchBlur(this, cx, active);
    const now = Date.now();
    const entries = this.entries();
    const evs = entries.filter((x) => x.ev).map((x) => x.ev);
    const selAt = entries.findIndex((x) => x.ev?.id === this.selId);
    // Keep the selection in view; show its day header too when it's the day's first.
    reveal(this, this.scroll, this.selId, selAt > 0 && entries[selAt - 1].head && (this.revealedAt ?? 0) >= selAt ? selAt - 1 : selAt);
    this.revealedAt = selAt;

    const next = this.next();
    const header = panelHeader({
      icon: "calendar", title: "Agenda",
      loading: this.loading && div().text_size(10.5).text_color(C.overlay1).child("refreshing…"),
      below: [next && (() => {
        const live = next.start <= now;
        const color = live ? C.green : next.start - now <= 5 * 60000 ? C.red : next.start - now <= 15 * 60000 ? C.peach : C.subtext1;
        return h_flex().h(30).px(10).gap(8).items_center().rounded(9).bg(C.surface0)
          .child(div().flex_none().size(7).rounded(4).bg(color).when(live || next.start - now <= 5 * 60000, (d) => d.loop("opacity", { from: 0.35, to: 1, period: 1000 })))
          .child(div().flex_none().text_size(11).font_weight(700).text_color(color).child(live ? `now · ${until(next.end)} left` : `in ${until(next.start)}`))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(C.text).child(next.title))
          .when(Boolean(next.call), (el) => el.child(svg(ICON("video")).size(13).flex_none().text_color(C.blue)));
      })()],
    });

    const click = (e) => (ev, cx) => { this.selId = e.id; if (ev.click_count >= 2) this.open(e); this.handle.focus(); cx.notify(); };
    // All-day: a slim tinted strip, no time column, so it reads as a banner.
    const allDayRow = (e, on) => listRow(`ev-${e.id}`, ALL, on, active).gap(8).px(8).rounded(7)
      .bg(on ? C.surface0 : `${e.color}1a`)
      .on_click(click(e))
      .child(div().flex_none().size(6).rounded(3).bg(e.color))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_weight(600).text_color(C.text).child(e.title))
      .child(div().flex_none().text_size(10).text_color(e.color).child(e.calendar));
    const row = (e) => {
      const on = e.id === this.selId;
      if (e.allDay) return allDayRow(e, on);
      const past = e.end <= now;
      const live = e.start <= now && e.end > now;
      return listRow(`ev-${e.id}`, ROW, on, active).gap(10).pl(6).pr(10)
        .bg(on ? C.surface0 : live ? `${e.color}14` : T)
        .when(past, (el) => el.opacity(0.45))
        .on_click(click(e))
        // Calendar colour as a bar, like Calendar.app.
        .child(div().flex_none().w(4).h(ROW - 20).rounded(2).bg(e.color))
        .child(v_flex().flex_none().w(42).gap(1)
          .child(div().text_size(12).font_weight(700).text_color(live ? C.green : C.text).child(hm(e.start)))
          .child(div().text_size(10.5).text_color(C.overlay1).child(hm(e.end))))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().truncate().text_size(12.5).font_weight(600).text_color(C.text).child(e.title))
          .child(h_flex().gap(6).items_center().text_size(10.5).min_w(0)
            .child(div().flex_none().text_color(e.color).child(e.calendar))
            .when(Boolean(e.location), (el) => el
              .child(svg(ICON("pin")).size(10).flex_none().text_color(C.overlay1))
              .child(div().flex_1().min_w(0).truncate().text_color(C.overlay1).child(e.location)))))
        .when(Boolean(e.call), (el) => el.child(h_flex().flex_none().h(22).px(8).gap(5).items_center().rounded(11)
          .bg(live ? `${C.green}26` : `${C.blue}1f`).text_color(live ? C.green : C.blue).text_size(10.5).font_weight(600)
          .child(svg(ICON("video")).size(11)).child("Join")));
    };
    const head = (h) => h.tomorrow
      // Tomorrow: a divider and a filled chip, so it's never mistaken for today.
      ? v_flex().h(HEAD_TMR).flex_none().justify_end().gap(8).pb(5)
        .child(div().mx(12).h(1).bg(C.surface0))
        .child(h_flex().px(12).gap(8).items_center()
          .child(h_flex().flex_none().h(18).px(7).rounded(9).items_center().bg(`${C.blue}26`).text_color(C.blue).text_size(10).font_weight(800).child("TOMORROW"))
          .child(div().flex_none().text_size(10.5).font_weight(600).text_color(C.subtext0).child(h.date))
          .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(C.overlay1).child(h.summary)))
      : h_flex().h(HEAD).flex_none().px(14).gap(8).items_end().pb(5)
        .child(div().flex_none().text_size(10.5).font_weight(700).text_color(C.mauve).child(h.label))
        .child(div().flex_none().text_size(10.5).text_color(C.overlay0).child(h.date))
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(C.overlay1).child(h.summary));
    const none = (x) => div().h(NONE - 4).my(2).mx(6).px(10).flex_none().flex().items_center().rounded(7)
      .border_1().border_color(C.surface0).text_size(11).text_color(C.overlay0)
      .child(x.label === "TOMORROW" ? "Nothing scheduled — a free day" : "Nothing on today");

    return panelCard(v_flex().id("root").size_full().overflow_hidden().text_color(C.text), active)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx, evs))
      .child(header)
      .when(this.setup === "platform", (el) => el.child(setupState({
        icon: "calendar", title: "Agenda is macOS only",
        sub: "It reads macOS Calendar (through icalPal). Hide this panel in Settings › Look.",
      })))
      .when(this.setup === "install", (el) => el.child(setupState({
        icon: "calendar", title: "Calendar needs icalPal",
        sub: "The Agenda reads macOS Calendar through icalPal. Install it, then give Herdr Core Full Disk Access.",
        code: "gem install icalPal",
      })))
      .when(!this.setup && Boolean(this.err), (el) => el.child(div().flex_none().mx(6).my(4).p(10).rounded(9).bg(`${C.red}1a`).text_size(11).text_color(C.red)
        .child(`Couldn't read your calendars: ${this.err}. icalPal needs Full Disk Access; grant it to Herdr Core (System Settings › Privacy & Security).`)))
      // Direct children are the entries, so reveal() can index them.
      .when(!this.setup, (el) => el.child(v_flex().id("list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(entries.map((x) => (x.head ? head(x) : x.none ? none(x) : row(x.ev))))))
      .child(panelFooter({
        active, hints: [["j/k", "move"], ["H/L", "panel"], ["↵", "join / open"], ["o", "Calendar"], ["r", "refresh"], ["esc", "back"]],
        focusKey: "⌃␣ o a", focusText: "or click an event",
      }));
  }
}
