import { Column, Row, Text, View, store } from "@tarve/core";
import { launch } from "../../../services/windows";
import { graphql, postJson } from "../../../services/online-http";
import { refreshWidget, remoteJson as getJson } from "../../../services/remote";
import { numeric, ui, onWhite } from "../../../theme";
import { Meter, Sparkline, Tile } from "../../ui";
import { BrandIcon, type BrandName } from "../../brand-icons";
import { TITLE_ROW, chartRow, oneRow } from "../finance/shared";
import { defineWidget } from "../../types";
import type { DockMenuItem } from "../../../menu/dock-menu";
import { Badge, Title, Trend, changeLine, compact, errorText, percentChange, refreshNow, registerRefresh, sourceLines, Stat } from "./common";

import { t as tr, language } from "../../../i18n";
const DAY_MS = 86_400_000;

function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function daysAgo(n: number) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
}

function localZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** "Período" of the analytics tiles: the days counted, compared with as many days before. */
const periodSetting = {
  kind: "choice" as const,
  key: "period" as const,
  label: tr("widgets.online.services.period"),
  description: tr("widgets.online.services.changeComparesWithSame"),
  options: [
    { value: "7", label: "7 dias" },
    { value: "30", label: "30 dias" },
  ],
};

const periodOf = (value: unknown) => (String(value) === "30" ? 30 : 7);

/** The second row of a two-row tile: 18 px, less where it and the title row would not fit inside the tile's border. */
const chartHeight = () => Math.min(18, chartRow());

/** Shared tile: brand, title, big number, sparkline + trend. */
function MetricTile(props: {
  color: string;
  letter: string;
  /** The tool's own mark for the minimal tile (brand-icons.tsx); the letter badge otherwise. */
  logo?: BrandName;
  fg?: string;
  title: string;
  value: string;
  series: readonly number[];
  change: number | null;
  demo: boolean;
  error: string;
  sparkColor?: string;
  onClick: () => void;
  tip: { id: string; lines: () => string[] };
  preview: boolean;
}) {
  return (
    <Tile icon={props.logo ? <BrandIcon brand={props.logo} /> : <Badge color={props.color} letter={props.letter} fg={props.fg} size={ui.app.icon} />} value={props.value} width={176} onClick={props.onClick} tip={props.tip} preview={props.preview}>
      <Column style={{ flex: 1, gap: 2 }}>
        <Row style={{ align: "center", gap: 6, height: TITLE_ROW }}>
          <Badge color={props.color} letter={props.letter} fg={props.fg} size={14} />
          <Title text={props.title} demo={props.demo} error={props.error} />
          {oneRow() && props.change !== null ? <Trend change={props.change} /> : null}
          <Text size={12} weight={700} color={ui.text} style={numeric}>
            {props.value}
          </Text>
        </Row>
        <Row style={{ align: "center", gap: 6, height: chartHeight(), display: oneRow() ? "none" : "flex" }}>
          <Sparkline values={props.series} width={props.change === null ? 156 : 112} height={chartHeight()} color={props.sparkColor ?? ui.green} />
          {props.change === null ? null : (
            <View style={{ flex: 1, align: "end" }}>
              <Trend change={props.change} />
            </View>
          )}
        </Row>
      </Column>
    </Tile>
  );
}

// ---------- Linear ----------

interface LinearIssue {
  identifier: string;
  title: string;
  url: string;
  state: { type: string; name: string };
}

const DEMO_ISSUES: LinearIssue[] = [
  { identifier: "ENG-142", title: tr("widgets.online.services.fixSsoLogin"), url: "https://linear.app", state: { type: "started", name: tr("widgets.online.services.inProgress") } },
  { identifier: "ENG-139", title: tr("widgets.online.services.apiRouteCaching"), url: "https://linear.app", state: { type: "started", name: tr("widgets.online.services.inProgress") } },
  { identifier: "ENG-131", title: tr("widgets.online.services.reviewOnboarding"), url: "https://linear.app", state: { type: "unstarted", name: "Todo" } },
  { identifier: "ENG-120", title: tr("widgets.online.services.updateDependencies"), url: "https://linear.app", state: { type: "backlog", name: "Backlog" } },
];

const LINEAR_QUERY = `query { viewer { assignedIssues(first: 100, filter: { state: { type: { nin: ["completed", "canceled"] } } }) { nodes { identifier title url state { type name } } } } }`;

const linear = defineWidget({
  type: "online-linear",
  name: "Linear",
  description: tr("widgets.online.services.issuesAssignedToYou"),
  category: "productivity",
  defaultConfig: { apiKey: "" },
  settings: [
    {
      kind: "text",
      key: "apiKey",
      label: tr("widgets.online.services.linearPersonalApiKey"),
      description: tr("widgets.online.services.settingsSecurityAccessPersonal"),
      placeholder: "lin_api_…",
      secret: true,
    },
  ],
  setup(ctx) {
    const state = store({ issues: DEMO_ISSUES, demo: true, error: "" });
    const load = async () => {
      const key = String(ctx.config.apiKey || "").trim();
      if (!key) {
        Object.assign(state, { issues: DEMO_ISSUES, demo: true, error: "" });
        return;
      }
      try {
        const data = await graphql<{ viewer: { assignedIssues: { nodes: LinearIssue[] } } }>(
          "https://api.linear.app/graphql",
          LINEAR_QUERY,
          {},
          { Authorization: key },
          "Linear",
        );
        Object.assign(state, { issues: data.viewer.assignedIssues.nodes, demo: false, error: "" });
      } catch (error) {
        state.error = errorText(error);
      }
    };
    registerRefresh(state, load);
    refreshWidget(ctx, 5 * 60_000, load, () => !!state.error);
    return state;
  },
  menu({ state }) {
    const started = state.issues.filter((i) => i.state.type === "started");
    const rest = state.issues.filter((i) => i.state.type !== "started");
    const item = (i: LinearIssue) => ({ label: `${i.identifier} · ${i.title}`, onSelect: () => launch(i.url) });
    return [
      [...started, ...rest].slice(0, 8).map(item),
      [
        { label: tr("widgets.online.services.openLinear"), icon: "chevron-right", onSelect: () => launch("https://linear.app") },
        { label: tr("widgets.online.services.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const started = state.issues.filter((i) => i.state.type === "started").length;
    const tip = () => [
      tr("widgets.online.services.openIssuesAssignedTo", { length: state.issues.length }),
      tr("widgets.online.services.inProgressOthersAre", { started }),
      ...sourceLines(state, tr("widgets.online.services.linearApiGraphql"), tr("widgets.online.services.clickToOpenLinear")),
    ];
    return (
      <Tile icon={<BrandIcon brand="linear" />} value={String(state.issues.length)} onClick={() => launch("https://linear.app")} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview} style={{ minWidth: 150 }}>
        <Column style={{ flex: 1, gap: 1 }}>
          {/* One row on a 28-32 px tile (oneRow): the badge beside the counts; the title is in the tip. */}
          {oneRow() ? null : (
            <Row style={{ align: "center", gap: 6, height: TITLE_ROW }}>
              <Badge color="#5e6ad2" letter="L" size={14} />
              <Title text="Linear" demo={state.demo} error={state.error} />
            </Row>
          )}
          <Row style={{ align: "center", gap: 8 }}>
            {oneRow() ? <Badge color="#5e6ad2" letter="L" size={14} /> : null}
            <Stat label={tr("widgets.online.services.myIssues")} value={String(state.issues.length)} />
            <Stat label={tr("widgets.online.services.inProgress2")} value={String(started)} color={started ? (onWhite() ? ui.amber : "#f2c94c") : ui.text} />
          </Row>
        </Column>
      </Tile>
    );
  },
});

// ---------- Supabase ----------

const SUPABASE_SERVICES = ["auth", "db", "rest", "realtime", "storage"];

interface ApiCounts {
  timestamp: string;
  total_auth_requests?: number;
  total_rest_requests?: number;
  total_storage_requests?: number;
  total_realtime_requests?: number;
}

const supabase = defineWidget({
  type: "online-supabase",
  name: "Supabase",
  description: tr("widgets.online.services.healthOfProjectsServices"),
  category: "productivity",
  defaultConfig: { token: "", projectRef: "" },
  settings: [
    {
      kind: "text",
      key: "token",
      label: tr("widgets.online.services.supabaseAccessToken"),
      description: tr("widgets.online.services.accountAccessTokensSbp"),
      placeholder: "sbp_…",
      secret: true,
    },
    { kind: "text", key: "projectRef", label: "Project ref", placeholder: "abcdefghijklmnop" },
  ],
  setup(ctx) {
    const demoSeries = [120, 180, 160, 240, 310, 280, 350, 420, 390, 460, 510, 480];
    const state = store({
      healthy: 5,
      services: 5,
      down: [] as string[],
      requests: 48_210,
      series: demoSeries,
      demo: true,
      error: "",
    });
    const load = async () => {
      const token = String(ctx.config.token || "").trim();
      const ref = String(ctx.config.projectRef || "").trim();
      if (!token || !ref) {
        Object.assign(state, { healthy: 5, services: 5, down: [], requests: 48_210, series: demoSeries, demo: true, error: "" });
        return;
      }
      try {
        const h = { Authorization: `Bearer ${token}` };
        const base = `https://api.supabase.com/v1/projects/${encodeURIComponent(ref)}`;
        const query = SUPABASE_SERVICES.map((s) => `services=${s}`).join("&");
        const [health, usage] = await Promise.all([
          getJson<{ name: string; healthy: boolean; status: string }[]>(`${base}/health?${query}`, h, "Supabase").then((r) => r.body),
          getJson<{ result?: ApiCounts[] }>(`${base}/analytics/endpoints/usage.api-counts?interval=1day`, h, "Supabase")
            .then((r) => r.body.result ?? [])
            .catch(() => null),
        ]);
        state.services = health.length;
        state.healthy = health.filter((s) => s.healthy).length;
        state.down = health.filter((s) => !s.healthy).map((s) => s.name);
        if (usage) {
          const sorted = [...usage].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
          const totals = sorted.map(
            (b) => (b.total_auth_requests ?? 0) + (b.total_rest_requests ?? 0) + (b.total_storage_requests ?? 0) + (b.total_realtime_requests ?? 0),
          );
          state.series = totals;
          state.requests = totals.reduce((a, b) => a + b, 0);
        }
        state.demo = false;
        state.error = "";
      } catch (error) {
        state.error = errorText(error);
      }
    };
    registerRefresh(state, load);
    refreshWidget(ctx, 5 * 60_000, load, () => !!state.error);
    return state;
  },
  menu({ state, ctx }) {
    const ref = String(ctx.config.projectRef || "").trim();
    const sections: DockMenuItem[][] = [
      state.down.length ? state.down.map((name) => ({ label: tr("widgets.online.services.havingProblems", { name }), danger: true, onSelect: () => {} })) : [],
      [
        {
          label: tr("widgets.online.services.openProject"),
          icon: "chevron-right",
          onSelect: () => launch(ref ? `https://supabase.com/dashboard/project/${ref}` : "https://supabase.com/dashboard"),
        },
        { label: tr("widgets.online.services.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
    return sections.filter((s) => s.length);
  },
  View({ state, ctx, preview }) {
    const ok = state.healthy === state.services;
    const ref = String(ctx.config.projectRef || "").trim();
    const tip = () => [
      tr("widgets.online.services.requestsInLast24", { p0: state.requests.toLocaleString(language) }),
      ok ? tr("widgets.online.services.healthyServicesOf", { healthy: state.healthy, services: state.services }) : tr("widgets.online.services.havingProblems2", { p0: state.down.join(", ") }),
      tr("widgets.online.services.chartRequestsPerHour"),
      ...sourceLines(state, tr("widgets.online.services.supabaseManagementApi", { p0: ref ? tr("widgets.online.services.project", { ref }) : "" }), tr("widgets.online.services.clickToOpenProject"), tr("widgets.online.services.enterTokenAndProject")),
    ];
    return (
      <MetricTile
        color="#1c1c1c"
        letter="S"
        logo="supabase"
        fg="#3ecf8e"
        title={ok ? "Supabase" : tr("widgets.online.services.failing", { p0: state.services - state.healthy })}
        value={compact(state.requests)}
        series={state.series}
        change={null}
        demo={state.demo}
        error={state.error}
        sparkColor={ok ? "#3ecf8e" : ui.danger}
        onClick={() => launch(ref ? `https://supabase.com/dashboard/project/${ref}` : "https://supabase.com/dashboard")}
        tip={{ id: `tip:${ctx.instanceId}`, lines: tip }}
        preview={preview}
      />
    );
  },
});

// ---------- Resend ----------

interface ResendEmail {
  id: string;
  created_at: string;
  last_event?: string;
}

const DELIVERED = new Set(["delivered", "opened", "clicked"]);

const resend = defineWidget({
  type: "online-resend",
  name: "Resend",
  description: tr("widgets.online.services.emailsSentInLast"),
  category: "productivity",
  defaultConfig: { apiKey: "" },
  settings: [
    {
      kind: "text",
      key: "apiKey",
      label: tr("widgets.online.services.resendApiKey"),
      description: tr("widgets.online.services.needsFullAccessPermission"),
      placeholder: "re_…",
      secret: true,
    },
  ],
  setup(ctx) {
    const demoSeries = [180, 210, 160, 240, 260, 230, 300];
    const state = store({ sent: 1580, delivered: 1552, series: demoSeries, demo: true, error: "" });
    const load = async () => {
      const key = String(ctx.config.apiKey || "").trim();
      if (!key) {
        Object.assign(state, { sent: 1580, delivered: 1552, series: demoSeries, demo: true, error: "" });
        return;
      }
      try {
        const since = daysAgo(6).getTime();
        const days = new Array(7).fill(0);
        let sent = 0;
        let delivered = 0;
        let after = "";
        for (let page = 0; page < 20; page++) {
          const { body } = await getJson<{ data: ResendEmail[]; has_more?: boolean }>(
            `https://api.resend.com/emails?limit=100${after ? `&after=${after}` : ""}`,
            { Authorization: `Bearer ${key}` },
            "Resend",
          );
          let older = false;
          for (const email of body.data) {
            const t = Date.parse(email.created_at.replace(" ", "T"));
            if (!(t >= since)) {
              older = true;
              continue;
            }
            sent++;
            if (DELIVERED.has(email.last_event ?? "")) delivered++;
            days[Math.min(6, Math.floor((t - since) / DAY_MS))]++;
          }
          if (older || !body.has_more || body.data.length === 0) break;
          after = body.data[body.data.length - 1]!.id;
          // Resend allows 2 requests per second.
          await new Promise((r) => setTimeout(r, 600));
        }
        Object.assign(state, { sent, delivered, series: days, demo: false, error: "" });
      } catch (error) {
        state.error = errorText(error);
      }
    };
    registerRefresh(state, load);
    refreshWidget(ctx, 15 * 60_000, load, () => !!state.error);
    return state;
  },
  menu({ state }) {
    return [
      [
        { label: tr("widgets.online.services.openEmailsInResend"), icon: "chevron-right", onSelect: () => launch("https://resend.com/emails") },
        { label: tr("widgets.online.services.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const rate = state.sent ? Math.round((state.delivered / state.sent) * 100) : 0;
    const tip = () => [
      tr("widgets.online.services.emailsSentInLast7", { p0: state.sent.toLocaleString(language) }),
      tr("widgets.online.services.deliveredLastEventDelivered", { p0: state.delivered.toLocaleString(language), rate }),
      ...sourceLines(state, tr("widgets.online.services.resendApiEmailList"), tr("widgets.online.services.clickToOpenEmails")),
    ];
    return (
      <Tile icon={<BrandIcon brand="resend" />} value={compact(state.sent)} width={176} onClick={() => launch("https://resend.com/emails")} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview}>
        <Column style={{ flex: 1, gap: 2 }}>
          <Row style={{ align: "center", gap: 6, height: TITLE_ROW }}>
            <Badge color="#000" letter="R" size={14} />
            <Title text="Resend" demo={state.demo} error={state.error} />
            <Text size={12} weight={700} color={ui.text} style={numeric}>
              {compact(state.sent)}
            </Text>
          </Row>
          <Row style={{ align: "center", gap: 6, height: chartHeight(), display: oneRow() ? "none" : "flex" }}>
            <Meter value={rate / 100} width={84} color={rate >= 95 ? ui.green : rate >= 80 ? ui.orange : ui.danger} />
            <View style={{ flex: 1, align: "end" }}>
              <Text size={10} weight={700} color={rate >= 95 ? ui.green : ui.text} style={numeric}>
                {tr("widgets.online.services.delivered", { rate })}
              </Text>
            </View>
          </Row>
        </Column>
      </Tile>
    );
  },
});

// ---------- Plausible ----------

interface PlausibleResult {
  results: { dimensions: string[]; metrics: number[] }[];
}

const plausible = defineWidget({
  type: "online-plausible",
  name: "Plausible",
  description: tr("widgets.online.services.visitorsInLast7"),
  category: "productivity",
  defaultConfig: { apiKey: "", siteId: "", host: "https://plausible.io", period: "7" },
  settings: [
    {
      kind: "text",
      key: "apiKey",
      label: tr("widgets.online.services.statsApiKey"),
      description: tr("widgets.online.services.accountSettingsApiKeys"),
      secret: true,
    },
    { kind: "text", key: "siteId", label: tr("widgets.online.services.siteDomain"), placeholder: tr("widgets.online.services.exampleCom") },
    { kind: "text", key: "host", label: tr("widgets.online.services.server"), description: tr("widgets.online.services.forSelfHostedPlausible"), placeholder: "https://plausible.io" },
    periodSetting,
  ],
  setup(ctx) {
    const demoSeries = [410, 455, 390, 520, 610, 580, 640];
    const state = store({ visitors: 3605, previous: 3055, change: 18, series: demoSeries, demo: true, error: "" });
    const load = async () => {
      const key = String(ctx.config.apiKey || "").trim();
      const site = String(ctx.config.siteId || "").trim();
      if (!key || !site) {
        Object.assign(state, { visitors: 3605, previous: 3055, change: 18, series: demoSeries, demo: true, error: "" });
        return;
      }
      try {
        const host = (String(ctx.config.host || "").trim() || "https://plausible.io").replace(/\/+$/, "");
        const url = `${host}/api/v2/query`;
        const h = { Authorization: `Bearer ${key}` };
        const n = periodOf(ctx.config.period);
        const week = [ymd(daysAgo(n - 1)), ymd(daysAgo(0))];
        const before = [ymd(daysAgo(2 * n - 1)), ymd(daysAgo(n))];
        const [current, previous, daily] = await Promise.all([
          postJson<PlausibleResult>(url, { site_id: site, metrics: ["visitors"], date_range: week }, h, "Plausible"),
          postJson<PlausibleResult>(url, { site_id: site, metrics: ["visitors"], date_range: before }, h, "Plausible"),
          postJson<PlausibleResult>(url, { site_id: site, metrics: ["visitors"], date_range: week, dimensions: ["time:day"] }, h, "Plausible"),
        ]);
        const visitors = current.results[0]?.metrics[0] ?? 0;
        const prev = previous.results[0]?.metrics[0] ?? 0;
        const byDay = new Map(daily.results.map((r) => [r.dimensions[0]!.slice(0, 10), r.metrics[0] ?? 0]));
        const series = Array.from({ length: n }, (_, i) => byDay.get(ymd(daysAgo(n - 1 - i))) ?? 0);
        Object.assign(state, { visitors, previous: prev, change: percentChange(visitors, prev), series, demo: false, error: "" });
      } catch (error) {
        state.error = errorText(error);
      }
    };
    registerRefresh(state, load);
    refreshWidget(ctx, 10 * 60_000, load, () => !!state.error);
    return state;
  },
  menu({ state, ctx }) {
    return [
      [
        { label: tr("widgets.online.services.openPlausibleDashboard"), icon: "chevron-right", onSelect: () => launch(plausibleUrl(ctx.config)) },
        { label: tr("widgets.online.services.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const n = periodOf(ctx.config.period);
    const tip = () => [
      tr("widgets.online.services.uniqueVisitorsInLast", { p0: state.visitors.toLocaleString(language), n }),
      tr("widgets.online.services.againstPreviousDays", { p0: changeLine(state.change), n, p2: state.previous.toLocaleString(language) }),
      tr("widgets.online.services.chartVisitorsPerDay"),
      ...sourceLines(state, tr("widgets.online.services.plausibleStatsApi", { p0: ctx.config.siteId ? `, ${ctx.config.siteId}` : "" }), tr("widgets.online.services.clickToOpenPlausible"), tr("widgets.online.services.enterKeyAndSite")),
    ];
    return (
      <MetricTile
        tip={{ id: `tip:${ctx.instanceId}`, lines: tip }}
        preview={preview}
        color="#5850ec"
        letter="P"
        logo="plausibleanalytics"
        title={String(ctx.config.siteId || "Plausible")}
        value={compact(state.visitors)}
        series={state.series}
        change={state.change}
        demo={state.demo}
        error={state.error}
        sparkColor="#818cf8"
        onClick={() => launch(plausibleUrl(ctx.config))}
      />
    );
  },
});

function plausibleUrl(config: { siteId: string; host: string }) {
  const host = (String(config.host || "").trim() || "https://plausible.io").replace(/\/+$/, "");
  const site = String(config.siteId || "").trim();
  return site ? `${host}/${encodeURIComponent(site)}` : host;
}

// ---------- Dub ----------

const dub = defineWidget({
  type: "online-dub",
  name: "Dub",
  description: tr("widgets.online.services.clicksOnYourLinks"),
  category: "productivity",
  defaultConfig: { apiKey: "", period: "7" },
  settings: [
    {
      kind: "text",
      key: "apiKey",
      label: tr("widgets.online.services.dubApiKey"),
      description: tr("widgets.online.services.workspaceSettingsApiKeys"),
      placeholder: "dub_…",
      secret: true,
    },
    periodSetting,
  ],
  setup(ctx) {
    const demoSeries = [88, 120, 96, 140, 132, 170, 158];
    const state = store({ clicks: 904, previous: 807, change: 12, series: demoSeries, demo: true, error: "" });
    const load = async () => {
      const key = String(ctx.config.apiKey || "").trim();
      if (!key) {
        Object.assign(state, { clicks: 904, previous: 807, change: 12, series: demoSeries, demo: true, error: "" });
        return;
      }
      try {
        const tz = encodeURIComponent(localZone());
        const { body } = await getJson<{ start: string; clicks: number }[]>(
          `https://api.dub.co/analytics?event=clicks&groupBy=timeseries&interval=${periodOf(ctx.config.period) > 7 ? "90d" : "30d"}&timezone=${tz}`,
          { Authorization: `Bearer ${key}` },
          "Dub",
        );
        const days = [...body].sort((a, b) => a.start.localeCompare(b.start)).map((d) => d.clicks);
        const n = periodOf(ctx.config.period);
        const week = days.slice(-n);
        const prev = days.slice(-2 * n, -n);
        const clicks = week.reduce((a, b) => a + b, 0);
        const before = prev.reduce((a, b) => a + b, 0);
        Object.assign(state, { clicks, previous: before, change: percentChange(clicks, before), series: week, demo: false, error: "" });
      } catch (error) {
        state.error = errorText(error);
      }
    };
    registerRefresh(state, load);
    refreshWidget(ctx, 10 * 60_000, load, () => !!state.error);
    return state;
  },
  menu({ state }) {
    return [
      [
        { label: tr("widgets.online.services.openDub"), icon: "chevron-right", onSelect: () => launch("https://app.dub.co") },
        { label: tr("widgets.online.services.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const n = periodOf(ctx.config.period);
    const tip = () => [
      tr("widgets.online.services.clicksOnYourLinksIn", { p0: state.clicks.toLocaleString(language), n }),
      tr("widgets.online.services.againstPreviousDays", { p0: changeLine(state.change), n, p2: state.previous.toLocaleString(language) }),
      tr("widgets.online.services.chartClicksPerDay"),
      ...sourceLines(state, tr("widgets.online.services.dubAnalyticsApi"), tr("widgets.online.services.clickToOpenDub")),
    ];
    return (
      <MetricTile
        tip={{ id: `tip:${ctx.instanceId}`, lines: tip }}
        preview={preview}
        color="#000"
        letter="D"
        title={tr("widgets.online.services.dubDays", { n })}
        value={compact(state.clicks)}
        series={state.series}
        change={state.change}
        demo={state.demo}
        error={state.error}
        sparkColor="#f97316"
        onClick={() => launch("https://app.dub.co")}
      />
    );
  },
});

export default [linear, supabase, resend, plausible, dub];
