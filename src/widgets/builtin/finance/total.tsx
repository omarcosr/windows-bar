import { Row, Text, View } from "@tarve/core";
import {
  asPeriod,
  dodoRevenue,
  fxRate,
  gumroadRevenue,
  historyDays,
  invalidate,
  lemonRevenue,
  money,
  monthToDate,
  paddleRevenue,
  periodChange,
  periodSum,
  polarRevenue,
  shopifyRevenue,
  stripeRevenue,
  type Revenue,
} from "../../../services/finance-providers";
import { numeric, ui } from "../../../theme";
import { Badge, Meter, Tile } from "../../ui";
import { FluentGlyph } from "../../../menu/dock-menu";
import { defineWidget, type WidgetSetting } from "../../types";
import {
  BadgeRows,
  TITLE_ROW,
  TileTitle,
  columnMoney,
  chartClick,
  chartMenu,
  chartRow,
  dayLabel,
  oneRow,
  Trend,
  demoDaily,
  parseAmount,
  partialRevenue,
  refreshItem,
  remote,
  revenueDefaults,
  revenueSettings,
  revenueSource,
  revenueTip,
  textOf,
  tileAnchor,
  type Remote,
  type RevenueOptions,
} from "./shared";
import { asCompareTo } from "../../../services/finance-providers";
import { readsTyping } from "../../settings";

import { t } from "../../../i18n";
const defaults = {
  label: t("widgets.finance.total.totalRevenue"),
  ...revenueDefaults,
  currency: "USD",
  goal: "",
  stripe: "",
  polar: "",
  lemon: "",
  paddle: "",
  gumroad: "",
  shopifyDomain: "",
  shopify: "",
  dodo: "",
  useStripe: true,
  usePolar: true,
  useLemon: true,
  usePaddle: true,
  useGumroad: true,
  useShopify: true,
  useDodo: true,
};
type Config = typeof defaults;

/** The providers with credentials that are switched on, each loading `days` of history. */
function sources(c: Config, days: number): [string, () => Promise<Revenue>][] {
  const out: [string, () => Promise<Revenue>][] = [];
  const on = (flag: boolean | undefined) => flag !== false;
  const [stripe, polar, lemon, paddle, gumroad, shopifyDomain, shopify, dodo] = [c.stripe, c.polar, c.lemon, c.paddle, c.gumroad, c.shopifyDomain, c.shopify, c.dodo].map(textOf);
  if (stripe && on(c.useStripe)) out.push(["Stripe", () => stripeRevenue(stripe, days)]);
  if (polar && on(c.usePolar)) out.push(["Polar", () => polarRevenue(polar, days)]);
  if (lemon && on(c.useLemon)) out.push(["Lemon Squeezy", () => lemonRevenue(lemon, days)]);
  if (paddle && on(c.usePaddle)) out.push(["Paddle", () => paddleRevenue(paddle, paddle.startsWith("pdl_sdbx"), days)]);
  if (gumroad && on(c.useGumroad)) out.push(["Gumroad", () => gumroadRevenue(gumroad, days)]);
  if (shopify && shopifyDomain && on(c.useShopify)) out.push(["Shopify", () => shopifyRevenue(shopifyDomain, shopify, days)]);
  if (dodo && on(c.useDodo)) out.push(["Dodo", () => dodoRevenue(dodo, false, days)]);
  return out;
}

/** The keys, store and switches the sum is of. */
const account = (c: Config) => [
  ...[c.stripe, c.polar, c.lemon, c.paddle, c.gumroad, c.shopifyDomain, c.shopify, c.dodo],
  ...[c.useStripe, c.usePolar, c.useLemon, c.usePaddle, c.useGumroad, c.useShopify, c.useDodo],
  displayCurrency(c),
];

/**
 * Every provider's `days` summed in the display currency; `failed` names the ones that could not be
 * read; `completeFrom` is the latest of theirs (the sum holds every day in full only from there).
 * While a key or the store is being typed it sums none (sample days).
 */
async function totalDaily(c: Config, days: number) {
  const list = readsTyping(c, account) ? [] : sources(c, days);
  const target = displayCurrency(c);
  if (list.length === 0) return { daily: demoDaily(260, 3, days), currency: target, demo: true, failed: [] as string[], error: undefined as unknown, count: 0, completeFrom: undefined };
  const results = await Promise.allSettled(
    list.map(async ([, fetch]) => {
      const r = await fetch();
      const rate = await fxRate(r.currency, target);
      return { daily: r.daily.map((v) => v * rate), completeFrom: r.completeFrom };
    }),
  );
  const daily = new Array<number>(days).fill(0);
  const failed: string[] = [];
  let error: unknown;
  let completeFrom: number | undefined;
  results.forEach((r, i) => {
    if (r.status === "fulfilled") {
      r.value.daily.forEach((v, d) => (daily[d]! += v));
      if (r.value.completeFrom !== undefined) completeFrom = Math.max(completeFrom ?? -Infinity, r.value.completeFrom);
    } else {
      failed.push(list[i]![0]);
      error ??= r.reason;
    }
  });
  return { daily, currency: target, demo: false, failed, error, count: list.length, completeFrom };
}

export function totalSource(ctx: { instanceId: string; config: Config; save(): void }) {
  const c = ctx.config;
  return revenueSource({
    key: ctx.instanceId,
    anchor: tileAnchor(ctx),
    title: String(c.label || t("widgets.finance.total.totalRevenue")),
    brand: { color: ui.green, letter: "$" },
    source: sources(c, 31).length ? t("widgets.finance.total.sumOf", { p0: sources(c, 31).map(([n]) => n).join(", ") }) : t("widgets.finance.total.noProviderWithKey"),
    config: c,
    save: () => ctx.save(),
    loadDaily: async (days) => {
      const r = await totalDaily(c, days);
      if (r.count && r.failed.length === r.count) throw r.error;
      // As on the tile: the sum leaves out the providers that could not be read.
      const marks = r.failed.length
        ? [{ tag: t("widgets.finance.total.failedCount", { count: r.failed.length }), note: t("widgets.finance.total.couldntRead2", { p0: r.failed.join(", ") }), danger: true }]
        : [];
      return { ...r, marks };
    },
  });
}

const secret = (key: keyof Config & string, label: string, placeholder?: string) => ({
  kind: "text" as const,
  key: key as "stripe",
  label,
  placeholder,
  secret: true,
});

/** "Contar X", shown once X has a key. */
const count = (key: keyof Config & string, label: string, has: (c: Config) => boolean): WidgetSetting<Config> => ({
  kind: "toggle",
  key: key as "useStripe",
  label: t("widgets.finance.total.count", { label }),
  when: has,
});

/** The days summed, the providers that could not be read for them and where every one holds them in full. */
type Total = { daily: number[]; failed: string[]; completeFrom?: number };

export default defineWidget<Config, Remote<Total>>({
  type: "finance-total",
  name: t("widgets.finance.total.totalRevenue"),
  description: t("widgets.finance.total.sumsPeriodsRevenueFrom"),
  category: "finance",
  defaultConfig: defaults,
  settings: [
    { kind: "text", key: "label", label: t("widgets.finance.total.title"), placeholder: t("widgets.finance.total.totalRevenue") },
    ...(revenueSettings({ original: false, gross: false }) as unknown as WidgetSetting<Config>[]),
    { kind: "text", key: "goal", label: t("widgets.finance.total.monthlyGoal"), description: t("widgets.finance.total.amountInDisplayCurrency"), placeholder: "10000" },
    secret("stripe", t("widgets.finance.total.stripeRestrictedKey"), "rk_live_…"),
    secret("polar", t("widgets.finance.total.polarOrganizationToken"), "polar_oat_…"),
    secret("lemon", t("widgets.finance.total.lemonSqueezyApiKey")),
    secret("paddle", t("widgets.finance.total.paddleApiKey"), "pdl_live_apikey_…"),
    secret("gumroad", "Gumroad: access token"),
    { kind: "text", key: "shopifyDomain", label: t("widgets.finance.total.shopifyDomain"), placeholder: t("widgets.finance.total.mystoreMyshopifyCom") },
    secret("shopify", t("widgets.finance.total.shopifyAdminApiToken"), "shpat_…"),
    secret("dodo", t("widgets.finance.total.dodoPaymentsApiKey")),
    count("useStripe", "Stripe", (c) => !!textOf(c.stripe)),
    count("usePolar", "Polar", (c) => !!textOf(c.polar)),
    count("useLemon", "Lemon Squeezy", (c) => !!textOf(c.lemon)),
    count("usePaddle", "Paddle", (c) => !!textOf(c.paddle)),
    count("useGumroad", "Gumroad", (c) => !!textOf(c.gumroad)),
    count("useShopify", "Shopify", (c) => !!(textOf(c.shopify) && textOf(c.shopifyDomain))),
    count("useDodo", "Dodo Payments", (c) => !!textOf(c.dodo)),
  ],
  setup: (ctx) =>
    remote<Config, Total>(ctx, {
      sample: () => ({ daily: demoDaily(260, 3), failed: [] }),
      load: (c) =>
        sources(c, 1).length === 0
          ? null
          : totalDaily(c, historyDays(asPeriod(c.period), c.compare !== false && asCompareTo(c.compareTo))).then((r) => {
              // One failing among others still shows the rest; all failing is a failed read (it backs off).
              if (r.failed.length === r.count) throw r.error;
              return { daily: r.daily, failed: r.failed, completeFrom: r.completeFrom };
            }),
      account,
      minutes: 15,
      expire: () => invalidate(),
    }),
  menu({ state, ctx }) {
    // A failed read is every provider's.
    const names = state.error ? sources(ctx.config, 1).map(([name]) => name) : (state.data?.failed ?? []);
    const failed = names.map((name) => ({ label: t("widgets.finance.total.couldntRead", { name }), danger: true, onSelect: () => {} }));
    const first = [refreshItem(state), ...chartMenu(() => totalSource(ctx))];
      return failed.length ? [first, failed] : [first];
  },
  View({ state, ctx, preview }) {
    const c = ctx.config;
    const d = state.data;
    const currency = displayCurrency(c);
    const format = c.format === "full" ? "full" : "compact";
    const error = state.error || (d?.failed.length ? t("widgets.finance.total.failedCount", { count: d.failed.length }) : "");
    const goal = state.demo && !c.goal ? 8000 : parseAmount(c.goal) || 0;
    const mtd = d ? monthToDate(d.daily) : 0;
    const shown = (f: "compact" | "full") => (d ? money(goal ? mtd : periodSum(d.daily, asPeriod(c.period)), currency, f) : "—");
    const to = asCompareTo(c.compareTo);
    const changes = c.compare !== false && !!d && periodChange(d.daily, asPeriod(c.period), to) !== null;
    const partial = !!d && (goal ? partialRevenue(d.completeFrom, "month", false) : partialRevenue(d.completeFrom, asPeriod(c.period), changes && to));
    const now = new Date();
    const monthDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const expected = goal * ((now.getDate() - 1 + now.getHours() / 24) / monthDays);
    const ahead = mtd >= expected;
    const label = String(c.label || t("widgets.finance.total.totalRevenue"));
    const tip = () => {
      const names = sources(c, 31).map(([name]) => name);
      const source = names.length ? t("widgets.finance.total.sumOfConvertedTo", { p0: names.join(", "), currency }) : t("widgets.finance.total.noProviderWithKey");
      if (!goal || !d) return revenueTip({ label, daily: d?.daily ?? null, currency, completeFrom: d?.completeFrom, config: c, source, demo: state.demo, error, click: t("widgets.finance.total.clickToOpenChart") });
      return [
        t("widgets.finance.total.thisMonthSince1st", { label, p1: money(mtd, currency, format) }),
        t("widgets.finance.total.goalForMonthReached", { p0: money(goal, currency, format), p1: Math.round((mtd / goal) * 100) }),
        t("widgets.finance.total.soFarExpectedAmount", { p0: ahead ? t("widgets.finance.total.onPace") : t("widgets.finance.total.behindPace"), p1: money(expected, currency, format) }),
        ...(partial ? [t("widgets.finance.shared.partialBefore", { p0: dayLabel(d.completeFrom!) })] : []),
        ...(state.error || d.failed.length ? [t("widgets.finance.total.couldntRead2", { p0: (state.error ? names : d.failed).join(", ") })] : []),
        state.demo ? t("widgets.finance.total.sampleDataEnterKeys") : t("widgets.finance.total.source", { source }),
          t("widgets.finance.total.clickToOpenChart"),
      ];
    };
    return (
      <Tile
        icon={<FluentGlyph code={0xe8c7} size={ui.app.icon - 4} color={ui.green} />}
        value={d ? columnMoney(goal ? mtd : periodSum(d.daily, asPeriod(c.period)), currency) : "—"}
        width={oneRow() ? 196 : undefined}
        style={oneRow() ? undefined : { minWidth: 210 }}
        lead={oneRow() ? undefined : "round"}
        onClick={preview ? undefined : chartClick("panel", undefined, () => totalSource(ctx))}
        tip={{ id: tileAnchor(ctx), lines: tip }}
        preview={preview}
      >
        <BadgeRows color={ui.green} letter="$">
          <Row style={{ align: "center", gap: 6, height: TITLE_ROW }}>
            {oneRow() ? <Badge color={ui.green} letter="$" /> : null}
            <TileTitle text={label} demo={state.demo} error={error} partial={partial} />
            <Text size={12} weight={700} color={ui.text} style={numeric}>
              {shown(format)}
            </Text>
          </Row>
          {oneRow() ? null : goal && d ? (
            <Row style={{ align: "center", gap: 6, height: chartRow() }}>
              <Meter value={mtd / goal} width={96} color={ahead ? ui.green : ui.orange} />
              <View style={{ flex: 1, align: "end" }}>
                <Text size={10} weight={700} color={ahead ? ui.green : ui.orange} style={numeric}>
                  {`${Math.round((mtd / goal) * 100)}% ${ahead ? t("widgets.finance.total.onPace2") : t("widgets.finance.total.behindPace2")}`}
                </Text>
              </View>
            </Row>
          ) : (
            <Trend daily={d?.daily ?? []} config={c} width={112} />
          )}
        </BadgeRows>
      </Tile>
    );
  },
});

/** The display (and goal) currency; old text configs may hold "original" or lowercase codes. */
function displayCurrency(c: Pick<RevenueOptions, "currency">) {
  const code = String(c.currency || "").toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "USD";
}
