import { Column, Row, Text, store } from "@tarve/core";
import { launch } from "../../../services/windows";
import { parseIcs, shareCalendar, type CalendarEvent } from "../../../services/online-ical";
import { ui } from "../../../theme";
import { DemoTag, Dot, Tile , DayMark } from "../../ui";
import { defineWidget } from "../../types";
import { errorText, refreshNow } from "./common";
import { nextBoundary, onClock, type ClockSubscription } from "../../../services/clock";
import { remoteGet } from "../../../services/remote";
import { remote } from "../finance/shared";

import { t as tr, language } from "../../../i18n";
import { formatDuration, formatNumber, formatTime, formatWeekday } from "../../../native/locale-format";
const DAY = 86_400_000;
const line = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } as const;

/** "14:30" / "2:30 PM", in the regional format. */
function hhmm(t: number) {
  return formatTime(new Date(t));
}

function startOfDay(t: number) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "agora", "em 25 min", "em 2 h 10 min", "amanhã 09:00", "Qua 14:30". */
export function howSoon(event: CalendarEvent, now: number) {
  if (event.start <= now) return event.allDay ? tr("widgets.online.calendar.today") : tr("widgets.online.calendar.nowUntil", { p0: hhmm(event.end) });
  const mins = Math.round((event.start - now) / 60_000);
  const days = Math.round((startOfDay(event.start) - startOfDay(now)) / DAY);
  if (event.allDay) return days === 1 ? tr("widgets.online.calendar.tomorrow") : `${formatWeekday(new Date(event.start), language)} ${formatNumber(new Date(event.start).getDate())}`;
  if (mins < 60) return tr("widgets.online.calendar.inMin", { p0: Math.max(1, mins) });
  if (days === 0) return mins < 180 ? tr("widgets.online.calendar.inH", { p0: formatDuration(mins) }) : tr("widgets.online.calendar.today2", { p0: hhmm(event.start) });
  if (days === 1) return tr("widgets.online.calendar.tomorrow2", { p0: hhmm(event.start) });
  return `${formatWeekday(new Date(event.start), language)} ${hhmm(event.start)}`;
}

function demoEvents(): CalendarEvent[] {
  const now = Date.now();
  const at = (minsFromNow: number, length: number, title: string): CalendarEvent => {
    const start = Math.round((now + minsFromNow * 60_000) / 300_000) * 300_000;
    return { uid: title, title, location: "", start, end: start + length * 60_000, allDay: false };
  };
  return [at(25, 30, tr("widgets.online.calendar.teamDaily")), at(150, 60, tr("widgets.online.calendar.designReview")), at(60 * 22, 45, tr("widgets.online.calendar.oneOnOne"))];
}

/** The next 8 days of the calendars read; `failed`: why one of them could not be read. */
interface Agenda {
  events: CalendarEvent[];
  failed: string;
}

/** Each widget's last read (or removal): a read that finishes after another began, or after the widget let go, shares nothing. */
const asks = new Map<string, number>();
function nextAsk(widget: string) {
  const ask = (asks.get(widget) ?? 0) + 1;
  asks.set(widget, ask);
  return ask;
}

/**
 * Reads the calendars once for the widget's next 8 days and, from the same feeds, the previous,
 * current and next month for the Home panel's calendar (shareCalendar).
 */
async function agenda(widget: string, urls: string[]): Promise<Agenda> {
  const ask = nextAsk(widget);
  const from = startOfDay(Date.now());
  const to = from + 8 * DAY;
  const today = new Date(from);
  const wideFrom = new Date(today.getFullYear(), today.getMonth() - 1, 1).getTime();
  const wideTo = new Date(today.getFullYear(), today.getMonth() + 2, 1).getTime();
  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const res = await remoteGet(url, { Accept: "text/calendar" }, "iCal");
      if (!res.ok) throw new Error(`iCal ${res.status}`);
      return parseIcs(res.text, Math.min(from, wideFrom), Math.max(to, wideTo));
    }),
  );
  const wide = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed && wide.length === 0) throw failed.reason;
  wide.sort((a, b) => a.start - b.start);
  if (asks.get(widget) === ask) shareCalendar(widget, { events: wide, from: wideFrom, to: wideTo });
  const events = wide.filter((e) => e.end >= from && e.start <= to);
  return { events, failed: failed ? errorText(failed.reason) : "" };
}

function urlsOf(value: string) {
  return value
    .split(/[\s,;]+/)
    .map((u) => u.trim().replace(/^webcals?:\/\//i, "https://"))
    .filter((u) => /^https?:\/\//i.test(u));
}

export default defineWidget({
  type: "online-calendar",
  name: "Agenda (iCal)",
  description: tr("widgets.online.calendar.nextEventAndHow"),
  category: "productivity",
  defaultConfig: { urls: "", showAllDay: false },
  settings: [
    {
      kind: "text",
      key: "urls",
      label: tr("widgets.online.calendar.secretIcalLinks"),
      description: tr("widgets.online.calendar.oneOrMoreIcs"),
      placeholder: "https://calendar.google.com/calendar/ical/…/basic.ics",
      secret: true,
    },
    { kind: "toggle", key: "showAllDay", label: tr("widgets.online.calendar.showAllDayEvents") },
  ],
  setup(ctx) {
    let clock: ClockSubscription | undefined;
    const state = store({
      data: null as Agenda | null,
      demo: false,
      error: "",
      time: Date.now(),
      /** Read by every render (new events, settings): re-plans the wake for what it now shows. */
      get now(): number {
        clock?.update();
        return this.time;
      },
    });
    const widget = ctx.instanceId;
    remote(
      ctx,
      {
        sample: () => ({ events: demoEvents(), failed: "" }),
        load: (c) => {
          const urls = urlsOf(String(c.urls || ""));
          if (urls.length) return agenda(widget, urls);
          nextAsk(widget);
          shareCalendar(widget, null);
          return null;
        },
        account: (c) => urlsOf(String(c.urls || "")),
        minutes: 15,
      },
      state,
    );
    ctx.onDispose(() => {
      nextAsk(widget);
      shareCalendar(widget, null);
    });
    // The line under the title (howSoon) moves on the shared clock only when its text changes: the
    // rounded minutes ("em 25 min", "em 2 h 10"), the 15 min "soon" colour, the start ("agora"),
    // the end (next event) and midnight ("amanhã" -> today), not on a 30 s check.
    clock = onClock((now, covered) => {
      if (covered) return null;
      let next = nextBoundary("day", now);
      const at = (t: number) => {
        if (t > now && t < next) next = t;
      };
      const e = state.data?.events.find((e) => e.end > now && (ctx.config.showAllDay || !e.allDay));
      if (e) {
        at(e.end);
        if (!e.allDay && e.start > now) {
          at(e.start);
          at(e.start - 15 * 60_000);
          const mins = Math.round((e.start - now) / 60_000);
          at(e.start - (Math.min(mins, 180) - 0.5) * 60_000);
        }
      }
      return next;
    }, (now) => (state.time = now));
    ctx.onDispose(clock.cancel);
    return state;
  },
  menu({ state }) {
    const today = startOfDay(Date.now());
    const todays = (state.data?.events ?? []).filter((e) => e.start < today + DAY && e.end > today);
    return [
      todays.length
        ? todays.map((e) => ({
            label: `${e.allDay ? tr("widgets.online.calendar.allDay") : hhmm(e.start)} · ${e.title}${e.location ? ` (${e.location})` : ""}`,
            onSelect: () => launch("outlookcal:"),
          }))
        : state.data
          ? [{ label: tr("widgets.online.calendar.noEventsToday"), onSelect: () => {} }]
          : [],
      [
        { label: tr("widgets.online.calendar.openCalendar"), icon: "chevron-right", onSelect: () => launch("outlookcal:") },
        { label: tr("widgets.online.calendar.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const now = state.now;
    const read = state.data;
    const events = read?.events ?? [];
    const error = state.error || read?.failed || "";
    const tip = () => {
      const upcoming = events.filter((e) => e.end > now && (ctx.config.showAllDay || !e.allDay)).slice(0, 4);
      return [
        ...(upcoming.length ? upcoming.map((e) => `${e.allDay ? tr("widgets.online.calendar.allDay") : hhmm(e.start)} · ${e.title}${e.location ? ` (${e.location})` : ""}`) : read ? [tr("widgets.online.calendar.noEventsInNext")] : []),
        state.demo ? tr("widgets.online.calendar.sampleDataEnterIcal") : error ? tr("widgets.online.calendar.couldntRead", { error }) : tr("widgets.online.calendar.sourceYourIcalCalendars"),
        tr("widgets.online.calendar.clickToOpenCalendar"),
      ];
    };
    const next = events.find((e) => e.end > now && (ctx.config.showAllDay || !e.allDay));
    const l = ui.tile.lines;
    const soon = next && !next.allDay && next.start - now < 15 * 60_000;
    return (
      <Tile icon={<DayMark />} width={184} onClick={() => launch("outlookcal:")} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview}>
        <Dot color={error ? ui.danger : soon ? ui.orange : ui.blue} size={8} />
        <Column style={{ flex: 1, gap: l.gap }}>
          <Row style={{ align: "center", gap: 4, minWidth: 0 }}>
            <Text size={l.primary} weight={600} color={ui.text} style={{ ...line, shrink: 1, minWidth: 0, lineHeight: l.lineHeight }}>
              {next ? next.title : read ? tr("widgets.online.calendar.noEvents") : "—"}
            </Text>
            <DemoTag demo={state.demo} error={error ? tr("widgets.online.common.error") : undefined} />
          </Row>
          <Text size={l.secondary - 1} color={soon ? ui.orange : ui.muted} style={{ ...line, lineHeight: l.lineHeight }}>
            {next ? howSoon(next, now) : read ? tr("widgets.online.calendar.inNext7Days") : ""}
          </Text>
        </Column>
      </Tile>
    );
  },
});
