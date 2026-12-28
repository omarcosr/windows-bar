import { Text, View } from "@tarve/core";
import { launch } from "../../services/windows";
import { numeric, ui } from "../../theme";
import { BADGE, Badge, DemoTag, Lines, Sparkline, Tile } from "../ui";
import { defineWidget } from "../types";
import { refreshNow } from "./online/common";
import { columnMoney, remote, textOf } from "./finance/shared";

import { t } from "../../i18n";
import { formatMoney } from "../../native/locale-format";
const DAY = 86_400;
const DEMO = [62, 70, 66, 74, 71, 80, 77, 84, 82, 90, 86, 95, 99, 94, 104, 101, 110, 108, 118, 115, 124, 131, 127, 138];

interface StripeTx {
  id: string;
  net: number;
  created: number;
  currency: string;
}

async function stripeTransactions(key: string, since: number) {
  const out: StripeTx[] = [];
  let after = "";
  for (let page = 0; page < 20; page++) {
    const url = `https://api.stripe.com/v1/balance_transactions?limit=100&created[gte]=${since}${after ? `&starting_after=${after}` : ""}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`Stripe ${res.status}`);
    const body = (await res.json()) as { data: StripeTx[]; has_more: boolean };
    out.push(...body.data);
    if (!body.has_more || body.data.length === 0) break;
    after = body.data[body.data.length - 1]!.id;
  }
  return out;
}

/** Net revenue of the last `span` days (running total per day) and of the `span` days before. */
async function netRevenue(key: string, span: number) {
  const now = Math.floor(Date.now() / 1000);
  const txs = await stripeTransactions(key, now - 2 * span * DAY);
  const days = new Array<number>(span).fill(0);
  let current = 0;
  let previous = 0;
  for (const tx of txs) {
    const age = Math.floor((now - tx.created) / DAY);
    if (age < span) {
      current += tx.net;
      days[span - 1 - age]! += tx.net;
    } else previous += tx.net;
  }
  let running = 0;
  return {
    series: days.map((d) => (running += d) / 100),
    total: current / 100,
    previous: previous / 100,
    change: previous ? Math.round(((current - previous) / Math.abs(previous)) * 100) : 0,
    currency: txs[0]?.currency ?? "usd",
  };
}

function money(amount: number, currency: string) {
  return formatMoney(amount, currency, { maximumFractionDigits: 0 });
}

export default defineWidget({
  type: "revenue",
  name: t("widgets.revenue.revenueStripe"),
  description: t("widgets.revenue.netRevenueForLast"),
  category: "finance",
  defaultConfig: { stripeKey: "", label: t("widgets.revenue.revenue"), period: "30", change: "percent" },
  settings: [
    { kind: "text", key: "label", label: t("widgets.revenue.title"), placeholder: t("widgets.revenue.revenue") },
    {
      kind: "text",
      key: "stripeKey",
      label: t("widgets.revenue.stripeRestrictedKey"),
      description: t("widgets.revenue.balanceReadOnlyRk"),
      placeholder: "rk_live_…",
      secret: true,
    },
    {
      kind: "choice",
      key: "period",
      label: t("widgets.revenue.period"),
      description: t("widgets.revenue.revenueAddsUpThis"),
      options: [
        { value: "7", label: t("widgets.revenue.last7Days") },
        { value: "30", label: t("widgets.revenue.last30Days") },
        { value: "90", label: t("widgets.revenue.last90Days") },
      ],
    },
    {
      kind: "choice",
      key: "change",
      label: t("widgets.revenue.change"),
      options: [
        { value: "percent", label: t("widgets.revenue.inVsPreviousPeriod") },
        { value: "amount", label: t("widgets.revenue.inAmountVsPrevious") },
        { value: "none", label: t("widgets.revenue.dontShow") },
      ],
    },
  ],
  setup: (ctx) =>
    remote(ctx, {
      sample: () => ({ total: 2980, previous: 2275, change: 31, series: DEMO, currency: "usd" }),
      load: (c) => (textOf(c.stripeKey) ? netRevenue(textOf(c.stripeKey), Math.max(1, Number(c.period) || 30)) : null),
      account: (c) => c.stripeKey,
      minutes: 10,
    }),
  menu({ state }) {
    return [
      [
        { label: t("widgets.revenue.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
        { label: t("widgets.revenue.openStripeDashboard"), icon: "star", onSelect: () => launch("https://dashboard.stripe.com") },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const d = state.data;
    const up = (d?.change ?? 0) >= 0;
    const span = Number(ctx.config.period) || 30;
    const mode = String(ctx.config.change || "percent");
    const delta = !d ? "—" : mode === "amount" ? money(Math.abs(d.total - d.previous), d.currency) : `${Math.abs(d.change)}%`;
    const spark = Math.max(14, Math.round(ui.tile.height - 16));
    const label = String(ctx.config.label);
    return (
      <Tile
        lead="round"
        icon={<Badge color="#635bff" letter="S" size={ui.app.icon} />}
        value={d ? columnMoney(d.total, d.currency) : "—"}
        preview={preview}
        onClick={() => launch("https://dashboard.stripe.com")}
        tip={{
          id: `tip:${ctx.instanceId}`,
          lines: () => [
            t("widgets.revenue.netRevenueForLastDays", { p0: label, span, count: span, p2: state.demo ? t("widgets.revenue.sample") : "" }),
            ...(d
              ? [
                  t("widgets.revenue.nowDaysBefore", { p0: money(d.total, d.currency), span, count: span, p2: money(d.previous, d.currency) }),
                  t("widgets.revenue.change2", { p0: up ? "+" : "−", p1: Math.abs(d.change), p2: money(Math.abs(d.total - d.previous), d.currency) }),
                ]
              : []),
            state.error ? t("widgets.revenue.error", { error: state.error }) : t("widgets.revenue.clickOpenStripeDashboard"),
          ],
        }}
      >
        <Badge color="#635bff" letter="S" size={BADGE.lead} />
        <Lines label={`${label} · ${t("native.duration.days", { d: span })}`} tag={<DemoTag demo={state.demo} />} value={d ? money(d.total, d.currency) : "—"} />
        <Sparkline values={d?.series ?? []} width={52} height={spark} color={up ? ui.green : ui.danger} />
        {mode === "none" || !d ? null : (
          <Lines align="end" valueFirst value={`${up ? "▲" : "▼"} ${delta}`} valueColor={up ? ui.green : ui.danger} label={t("widgets.revenue.vsPrevD", { span, count: span })} />
        )}
      </Tile>
    );
  },
});
