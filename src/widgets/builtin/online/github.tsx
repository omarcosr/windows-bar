import { Column, Row, Text, View, type Child } from "@tarve/core";
import { launch } from "../../../services/windows";
import { graphql } from "../../../services/online-http";
import { nextLinkOf, remoteJson as getJson } from "../../../services/remote";
import { numeric, ui, onWhite } from "../../../theme";
import { BADGE, Badge, DemoTag, Tile, compactView, compactWidth } from "../../ui";
import { BrandIcon } from "../../brand-icons";
import { defineWidget } from "../../types";
import { Stat, Title, compact, refreshNow, sourceLines } from "./common";
import { TITLE_ROW, oneRow, remote } from "../finance/shared";

import { t } from "../../../i18n";
import { formatNumber } from "../../../native/locale-format";
const API = "https://api.github.com";
const tokenOf = (c: { token: string }) => String(c.token || "").trim();
const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
});

const tokenSetting = {
  kind: "text" as const,
  key: "token" as const,
  label: t("widgets.online.github.githubToken"),
  description: t("widgets.online.github.personalAccessTokenClassic"),
  placeholder: t("widgets.online.github.ghpOrGithubPat"),
  secret: true,
};

/** Unread notifications (GET /notifications, all=false), counted across pages. */
async function unreadNotifications(token: string) {
  let url: string | null = `${API}/notifications?per_page=50`;
  let count = 0;
  for (let page = 0; url && page < 10; page++) {
    const { body, res } = await getJson<unknown[]>(url, headers(token), "GitHub");
    count += body.length;
    url = nextLinkOf(res);
  }
  return count;
}

function GithubMark(props: { size?: number }) {
  return <Badge color="#24292f" letter="G" size={props.size} />;
}

// ---------- GitHub: notificações ----------

const github = defineWidget({
  type: "online-github",
  name: "GitHub",
  description: t("widgets.online.github.unreadGithubNotificationsClick"),
  category: "productivity",
  defaultConfig: { token: "" },
  settings: [tokenSetting],
  setup: (ctx) =>
    remote(ctx, {
      sample: () => 7,
      load: (c) => (tokenOf(c) ? unreadNotifications(tokenOf(c)) : null),
      account: tokenOf,
      minutes: 2,
    }),
  menu({ state }) {
    return [
      [
        { label: t("widgets.online.github.openNotifications"), icon: "bell", onSelect: () => launch("https://github.com/notifications") },
        { label: t("widgets.online.github.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const l = ui.tile.lines;
    const unread = state.data;
    const value = unread === null ? "—" : unread > 499 ? "500+" : String(unread);
    const tip = () => [
      ...(state.data === null ? [] : [t("widgets.online.github.unreadNotifications", { unread: state.data })]),
      ...sourceLines(state, t("widgets.online.github.githubApiNotifications"), t("widgets.online.github.clickToOpenNotifications"), t("widgets.online.github.enterTokenInSettings")),
    ];
    return (
      <Tile icon={<BrandIcon brand="github" />} value={value} valueColor={unread ? ui.text : ui.muted} onClick={() => launch("https://github.com/notifications")} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview} style={{ minWidth: 112 }}>
        <GithubMark size={BADGE.lead} />
        <Column style={{ flex: 1, gap: l.gap, lineHeight: l.lineHeight }}>
          <Row style={{ align: "center", gap: 4 }}>
            <Text size={l.primary} weight={700} color={unread ? ui.text : ui.muted} style={numeric}>
              {value}
            </Text>
            <DemoTag demo={state.demo} error={state.error ? t("widgets.online.github.error") : undefined} />
          </Row>
          <Text size={l.secondary - 2} color={ui.muted}>
            {t("widgets.online.github.unread")}
          </Text>
        </Column>
      </Tile>
    );
  },
});

// ---------- GitHub: visão geral ----------

const overview = defineWidget({
  type: "online-github-overview",
  name: t("widgets.online.github.githubOverview"),
  description: t("widgets.online.github.unreadNotificationsYourOpen"),
  category: "productivity",
  defaultConfig: { token: "" },
  settings: [tokenSetting],
  setup(ctx) {
    /** The login of the token last read: the pull request search names it. */
    let user: { token: string; login: string } | undefined;
    const read = async (token: string) => {
      const h = headers(token);
      if (user?.token !== token) user = { token, login: (await getJson<{ login: string }>(`${API}/user`, h, "GitHub")).body.login };
      const { login } = user;
      const q = encodeURIComponent(`is:pr is:open author:${login}`);
      const [unread, prs, stars] = await Promise.all([
        unreadNotifications(token),
        getJson<{ total_count: number }>(`${API}/search/issues?q=${q}&per_page=1`, h, "GitHub").then((r) => r.body.total_count),
        (async () => {
          let url: string | null = `${API}/user/repos?per_page=100&affiliation=owner`;
          let total = 0;
          for (let page = 0; url && page < 20; page++) {
            const { body, res } = await getJson<{ stargazers_count: number }[]>(url, h, "GitHub");
            for (const repo of body) total += repo.stargazers_count;
            url = nextLinkOf(res);
          }
          return total;
        })(),
      ]);
      return { login, unread, prs, stars };
    };
    return remote(ctx, {
      sample: () => ({ login: "", unread: 7, prs: 3, stars: 1284 }),
      load: (c) => (tokenOf(c) ? read(tokenOf(c)) : null),
      account: tokenOf,
      minutes: 5,
    });
  },
  menu({ state }) {
    return [
      [
        { label: t("widgets.online.github.openNotifications"), icon: "bell", onSelect: () => launch("https://github.com/notifications") },
        { label: t("widgets.online.github.myPullRequests"), icon: "chevron-right", onSelect: () => launch("https://github.com/pulls") },
        { label: t("widgets.online.github.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const d = state.data;
    const tip = () => {
      const d = state.data;
      return [
        ...(d
          ? [
              t("widgets.online.github.unreadNotifications2", { p0: d.login || "GitHub", unread: formatNumber(d.unread), count: d.unread }),
              t("widgets.online.github.ofYourPullRequests", { p0: formatNumber(d.prs), count: d.prs }),
              t("widgets.online.github.starsAcrossYourRepositories", { p0: formatNumber(d.stars), count: d.stars }),
            ]
          : []),
        ...sourceLines(state, t("widgets.online.github.githubApi"), t("widgets.online.github.clickToOpenNotifications"), t("widgets.online.github.enterTokenInSettings")),
      ];
    };
    return (
      <Tile icon={<BrandIcon brand="github" />} width={176} value={d ? String(d.unread) : "—"} valueColor={d?.unread ? ui.blue : ui.muted} onClick={() => launch("https://github.com/notifications")} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview}>
        <Column style={{ flex: 1, gap: 1 }}>
          {/* One row on a 28-32 px tile (oneRow): the mark beside the counts; the login is in the tip. */}
          {oneRow() ? null : (
            <Row style={{ align: "center", gap: 6, height: TITLE_ROW }}>
              <GithubMark size={14} />
              <Title text={d?.login || "GitHub"} demo={state.demo} error={state.error} />
            </Row>
          )}
          <Row style={{ align: "center", gap: 8 }}>
            {oneRow() ? <GithubMark size={14} /> : null}
            <Stat label={t("widgets.online.github.notifShort")} value={d ? String(d.unread) : "—"} color={d?.unread ? ui.blue : ui.text} />
            <Stat label="PRs" value={d ? String(d.prs) : "—"} />
            <Stat label="★" value={d ? compact(d.stars) : "—"} />
          </Row>
        </Column>
      </Tile>
    );
  },
});

// ---------- GitHub: atividade ----------

interface Day {
  count: number;
  date: string;
}

/** GitHub's own scales: on its dark theme more is brighter, on its light theme darker. */
const levels = () => (onWhite() ? ["#9be9a8", "#40c463", "#30a14e", "#216e39"] : ["#0e4429", "#006d32", "#26a641", "#39d353"]);

function demoDays(): Day[] {
  const out: Day[] = [];
  const today = new Date();
  let seed = 7;
  for (let i = 7 * 26 - 1; i >= 0; i--) {
    seed = (seed * 9301 + 49297) % 233280;
    const r = seed / 233280;
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    out.push({ count: i < 9 ? 1 + Math.floor(r * 6) : r < 0.3 ? 0 : Math.floor(r * 10), date: isoDate(d) });
  }
  return out;
}

function isoDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Days in a row with contributions ending today (or yesterday, if today is still empty). */
export function currentStreak(days: readonly Day[]) {
  let i = days.length - 1;
  if (i >= 0 && days[i]!.count === 0) i--;
  let streak = 0;
  for (; i >= 0 && days[i]!.count > 0; i--) streak++;
  return streak;
}

const CALENDAR = `query { viewer { login contributionsCollection { contributionCalendar { totalContributions weeks { contributionDays { contributionCount date } } } } } }`;

/** The weeks side by side; its own component, so a compact tile keeps it a row (see compactTree). */
function WeekGrid(props: { gap: number; children: Child }) {
  return <Row style={{ gap: props.gap }}>{props.children}</Row>;
}

const activity = defineWidget({
  type: "online-github-activity",
  name: t("widgets.online.github.githubActivity"),
  description: t("widgets.online.github.contributionGridForLast"),
  category: "productivity",
  defaultConfig: { token: "", weeks: "16" },
  settings: [
    tokenSetting,
    {
      kind: "choice",
      key: "weeks",
      label: t("widgets.online.github.weeksInGrid"),
      options: [
        { value: "8", label: "8" },
        { value: "16", label: "16" },
        { value: "26", label: "26" },
      ],
    },
  ],
  setup: (ctx) =>
    remote(ctx, {
      sample: () => ({ login: "", days: demoDays(), total: 1432 }),
      load: (c) =>
        tokenOf(c)
          ? graphql<{
              viewer: {
                login: string;
                contributionsCollection: {
                  contributionCalendar: { totalContributions: number; weeks: { contributionDays: { contributionCount: number; date: string }[] }[] };
                };
              };
            }>(`${API}/graphql`, CALENDAR, {}, headers(tokenOf(c)), "GitHub").then((data) => {
              const cal = data.viewer.contributionsCollection.contributionCalendar;
              const days = cal.weeks.flatMap((w) => w.contributionDays.map((d) => ({ count: d.contributionCount, date: d.date })));
              return { login: data.viewer.login, days, total: cal.totalContributions };
            })
          : null,
      account: tokenOf,
      minutes: 30,
    }),
  menu({ state }) {
    return [
      [
        { label: t("widgets.online.github.openProfile"), icon: "chevron-right", onSelect: () => launch(`https://github.com/${state.data?.login ?? ""}`) },
        { label: t("widgets.online.github.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const gap = 1;
    const cell = Math.max(3, Math.floor((ui.tile.height - 8 - gap * 6) / 7));
    // Compact (side-edge column): the last weeks that fit the tile's width.
    const fit = compactView(preview) ? Math.max(1, Math.floor((compactWidth() + gap) / (cell + gap))) : Infinity;
    const weeks = Math.min(fit, Math.max(4, Math.min(26, Number(ctx.config.weeks) || 16)));
    // Align the grid on weeks (Sunday first, like GitHub): pad the last column after today.
    const data = state.data;
    const days = data?.days ?? [];
    const lastDow = days.length ? new Date(`${days[days.length - 1]!.date}T12:00:00`).getDay() : 6;
    const tail = 6 - lastDow;
    const shown = days.slice(Math.max(0, days.length - (weeks * 7 - tail)));
    const cells: (Day | null)[] = [...shown, ...new Array(tail).fill(null)];
    while (cells.length < weeks * 7) cells.unshift(null);
    const max = Math.max(1, ...shown.map((d) => d.count));
    const color = (d: Day | null) => {
      if (!d) return "transparent";
      if (d.count === 0) return ui.track;
      return levels()[Math.min(3, Math.floor((d.count / max) * 4 - 1e-9))]!;
    };
    const columns = [];
    for (let w = 0; w < weeks; w++) {
      columns.push(
        <Column style={{ gap }}>
          {cells.slice(w * 7, w * 7 + 7).map((d) => (
            <View style={{ width: cell, height: cell, radius: 1.5, background: color(d) }} />
          ))}
        </Column>,
      );
    }
    const streak = currentStreak(days);
    const l = ui.tile.lines;
    return (
      <Tile
        padding={{ left: 8, right: 10 }}
        onClick={() => launch(data?.login ? `https://github.com/${data.login}` : "https://github.com")}
        tip={{
          id: `tip:${ctx.instanceId}`,
          lines: () => [
            ...(data
              ? [
                  t("widgets.online.github.currentStreakWithContributions", { count: streak }),
                  t("widgets.online.github.contributionsInLast12", { p0: formatNumber(data.total), count: data.total }),
                  t("widgets.online.github.gridLastWeeksStronger", { weeks, count: weeks }),
                ]
              : []),
            ...sourceLines(state, t("widgets.online.github.githubApiContributionscollection"), t("widgets.online.github.clickToOpenYour"), t("widgets.online.github.enterTokenInSettings")),
          ],
        }}
        preview={preview}
      >
        <WeekGrid gap={gap}>{columns}</WeekGrid>
        <Column style={{ gap: l.gap, lineHeight: l.lineHeight }}>
          <Row style={{ align: "center", gap: 4 }}>
            <Text size={l.primary} weight={700} color={streak ? ui.green : ui.muted} style={numeric}>
              {data ? t("widgets.online.github.days", { count: streak }) : "—"}
            </Text>
            <DemoTag demo={state.demo} error={state.error ? t("widgets.online.github.error") : undefined} />
          </Row>
          <Text size={l.secondary - 2} color={ui.muted}>
            {data ? t("widgets.online.github.thisYear", { p0: compact(data.total), p1: "" }) : ""}
          </Text>
        </Column>
      </Tile>
    );
  },
});

export default [github, overview, activity];
