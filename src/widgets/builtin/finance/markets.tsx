import { Pressable, Row, Text } from "@tarve/core";
import { launch } from "../../../services/windows";
import { barWidgets } from "../../../config";
import { toggleChartPanel, type ChartSource, type PanelOption } from "../../../menu/chart-panel";
import {
  asCryptoWindow,
  asStockRange,
  convertQuote,
  cryptoHistory,
  cryptoQuote,
  fxHistory,
  fxHistoryBefore,
  fxSeries,
  invalidate,
  price,
  priceIn,
  stockHistory,
  stockQuote,
  type CryptoChange,
  type CryptoWindow,
  type FxChange,
  type FxWindow,
  type Quote,
  type StockChange,
  type StockRange,
} from "../../../services/finance-providers";
import { numeric, ui, veil } from "../../../theme";
import { DemoTag, Tile, columnValue } from "../../ui";
import { FluentGlyph } from "../../../menu/dock-menu";
import { defineWidget } from "../../types";
import {
  QuoteTile,
  Delta,
  asChart,
  changeText,
  chartClick,
  chartMenu,
  chartSetting,
  clickSetting,
  currencyOptions,
  dayLabel,
  demoSeries,
  displayCurrencyOptions,
  duration,
  momentLabel,
  parseAmount,
  quoteSetup,
  refreshItem,
  refreshSetting,
  remote,
  tileAnchor,
  type Remote,
} from "./shared";

import { t as tr, formatDecimal, language } from "../../../i18n";
import { currencyDigits } from "../../../native/locale-format";
/** The symbols other tiles of these types on this bar show, for "Comparar com" (up to 3, without `self`). */
function otherSymbols(types: readonly string[], self: string, of: (config: Record<string, unknown>) => string[]) {
  const out: string[] = [];
  for (const w of barWidgets()) {
    if (!types.includes(w.type)) continue;
    for (const s of of((w.config ?? {}) as Record<string, unknown>)) if (s && s !== self && !out.includes(s)) out.push(s);
  }
  return out.slice(0, 3);
}

/** Where the tile's change follows the range ("window" or none), the range the tile shows; else none. */
const appliedRange = (change: unknown, range: unknown) => ({ range: change === "window" || change === "none" ? String(range) : "" });

/** The price's currency when it was converted to the chosen display currency, else undefined (plain number). */
function shownCurrency(display: string, state: { currency: string }) {
  return display && display !== "original" && state.currency.toUpperCase() === display.toUpperCase() ? display : undefined;
}

/** "351,91" or "R$ 5,78", for the tips. */
const amountText = (value: number, currency?: string, digits?: number) => (currency ? priceIn(value, currency, digits) : price(value, digits));

/** The source line of a market tip: where the numbers come from, or why they are samples. */
const sourceLine = (state: Remote<Quote>, source: string) =>
  state.demo ? tr("widgets.finance.markets.sampleDataHasntResponded", { p0: source.split(",")[0] }) : state.error ? `${source.split(",")[0]}: ${state.error}` : tr("widgets.finance.markets.source", { source });

// ---------- crypto ----------

const QUOTE_ASSETS = ["USDT", "USDC", "FDUSD", "BRL", "EUR", "TRY", "BTC", "ETH", "BNB"];
const QUOTE_SUFFIX = new RegExp(`^([A-Z0-9]{2,}?)(${QUOTE_ASSETS.join("|")})$`);

const baseOf = (symbol: string) => String(symbol || "BTC").toUpperCase().replace(/[^A-Z0-9]/g, "") || "BTC";
const pairOf = (c: { symbol: string; quote: string }) => `${baseOf(c.symbol)}${String(c.quote || "USDT").toUpperCase()}`;

const CRYPTO_WINDOWS: Record<string, string> = {
  "24h": tr("widgets.finance.markets.last24H1"),
  "7d": tr("widgets.finance.markets.last7Days4"),
  "30d": tr("widgets.finance.markets.last30Days12"),
  "90d": tr("widgets.finance.markets.last3Months1"),
  "180d": tr("widgets.finance.markets.last6Months1"),
  "1y": tr("widgets.finance.markets.lastYear3Day"),
  "5y": tr("widgets.finance.markets.last5YearsWeekly"),
};

/** The chart panel's ranges for crypto (Binance trades every day: 7 days rather than 5 business days). */
const CRYPTO_RANGES: readonly PanelOption[] = [
  { value: "24h", label: tr("widgets.finance.markets.daysShort", { n: 1 }) },
  { value: "7d", label: tr("widgets.finance.markets.daysShort", { n: 7 }) },
  { value: "30d", label: tr("widgets.finance.markets.monthsShort", { n: 1 }) },
  { value: "90d", label: tr("widgets.finance.markets.monthsShort", { n: 3 }) },
  { value: "180d", label: tr("widgets.finance.markets.monthsShort", { n: 6 }) },
  { value: "1y", label: tr("widgets.finance.markets.yearsShort", { n: 1 }) },
  { value: "5y", label: tr("widgets.finance.markets.yearsShort", { n: 5 }) },
];

const CRYPTO_SPAN: Record<string, string> = {
  "24h": tr("native.duration.hours", { h: 24 }),
  "7d": duration(7, "day"),
  "30d": duration(30, "day"),
  "90d": duration(3, "month"),
  "180d": duration(6, "month"),
  "1y": duration(1, "year"),
  "5y": duration(5, "year"),
};

/** A typed symbol as a Binance pair: ETH with the tile's quote asset, or a whole pair as typed. */
function pairFrom(text: string, quote: string) {
  const t = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return QUOTE_SUFFIX.test(t) ? t : `${t}${quote}`;
}

type CryptoConfig = { symbol: string; quote: string; window: string; change: string; chart: string; click: string; refresh: string };

export function cryptoSource(ctx: { instanceId: string; config: CryptoConfig; save(): void }): ChartSource {
  const c = ctx.config;
  const base = baseOf(c.symbol);
  const quote = String(c.quote || "USDT").toUpperCase();
  const pair = pairOf(c);
  let others = otherSymbols(["finance-crypto"], pair, (w) => [pairOf(w as { symbol: string; quote: string })]);
  if (others.length === 0) others = [`BTC${quote}`, `ETH${quote}`].filter((p) => p !== pair);
  return {
    key: ctx.instanceId,
    anchor: tileAnchor(ctx),
    title: `${base}/${quote}`,
    brand: { color: "#f0b90b", letter: base.slice(0, 1) },
    mode: "price",
    ranges: CRYPTO_RANGES,
    range: asCryptoWindow(c.window),
    compares: [{ value: "none", label: tr("widgets.finance.markets.none") }, ...others.map((p) => ({ value: `sym:${p}`, label: p.endsWith(quote) ? p.slice(0, -quote.length) : p }))],
    compare: "none",
    symbolInput: tr("widgets.finance.markets.otherCoin"),
    intraday: (r) => r === "24h" || r === "7d" || r === "30d",
    load: (r) => cryptoHistory(pair, asCryptoWindow(r)),
    loadCompare: async (r, compare) => (compare.startsWith("sym:") ? cryptoHistory(pairFrom(compare.slice(4), quote), asCryptoWindow(r)) : null),
    format: (v) => `${price(v)} ${quote}`,
    source: tr("widgets.finance.markets.binanceCloseOfEach"),
    url: binanceUrl(c),
    apply: (r) => {
      c.window = r;
      if (c.change !== "none") c.change = "window";
      ctx.save();
    },
    applied: () => appliedRange(c.change, asCryptoWindow(c.window)),
  };
}

function binanceUrl(c: { symbol: string; quote: string }) {
  return `https://www.binance.com/${language === "pt-BR" ? "pt-BR" : "en"}/trade/${baseOf(c.symbol)}_${String(c.quote || "USDT").toUpperCase()}`;
}

export const crypto = defineWidget<CryptoConfig, Remote<Quote>>({
  type: "finance-crypto",
  name: tr("widgets.finance.markets.crypto"),
  description: tr("widgets.finance.markets.priceOfCryptoOn"),
  category: "finance",
  defaultConfig: { symbol: "BTC", quote: "USDT", window: "24h", change: "24h", chart: "line", click: "panel", refresh: "5" },
  settings: [
    { kind: "text", key: "symbol", label: tr("widgets.finance.markets.crypto"), description: tr("widgets.finance.markets.coinCodeBtcEth"), placeholder: "BTC" },
    {
      kind: "choice",
      key: "quote",
      label: tr("widgets.finance.markets.quoteCurrency"),
      description: tr("widgets.finance.markets.formsBinancePairBtc"),
      options: QUOTE_ASSETS.map((q) => ({ value: q, label: q })),
    },
    {
      kind: "choice",
      key: "change",
      label: tr("widgets.finance.markets.change"),
      options: [
        { value: "24h", label: tr("widgets.finance.markets.last24H") },
        { value: "window", label: tr("widgets.finance.markets.sinceStartOfChart") },
        { value: "none", label: tr("widgets.finance.markets.none2") },
      ],
    },
    chartSetting,
    {
      kind: "choice",
      key: "window",
      label: tr("widgets.finance.markets.chartWindow"),
      options: CRYPTO_RANGES.map((r) => ({ value: r.value, label: CRYPTO_SPAN[r.value]! })),
        when: (c) => c.chart !== "none" || c.change === "window",
      },
      clickSetting,
      refreshSetting,
  ],
  setup(ctx) {
    // Older instances saved the whole pair (BTCUSDT) in `symbol`: split it once.
    const old = QUOTE_SUFFIX.exec(String(ctx.config.symbol || "").toUpperCase());
    if (old) {
      ctx.config.symbol = old[1]!;
      ctx.config.quote = old[2]!;
      ctx.save();
    }
    return quoteSetup(
      ctx,
      () => ({ price: 64_850, change: 1.84, series: demoSeries(64_850, 24), currency: "USDT", reference: 63_678, referenceAt: Date.now() - 86_400_000 }),
      (c) => cryptoQuote(pairOf(c), asCryptoWindow(c.window), (c.change as CryptoChange) || "24h"),
      pairOf,
      (c) => `binance:${pairOf(c)}:`,
    );
  },
  menu: ({ state, ctx }) => [[refreshItem(state), ...chartMenu(() => cryptoSource(ctx), binanceUrl(ctx.config))]],
  View({ state, ctx, preview }) {
    const c = ctx.config;
    const base = baseOf(c.symbol);
    const quote = String(c.quote || "USDT").toUpperCase();
    const change = (c.change as CryptoChange) || "24h";
    const window = CRYPTO_WINDOWS[c.window] ?? CRYPTO_WINDOWS["24h"]!;
    const tip = () => {
      const q = state.data;
      const lines = [`${base}/${quote}: ${q ? `${price(q.price)} ${quote}` : "—"}`];
      if (q && change !== "none" && q.reference)
        lines.push(
          `${changeText(q.change)} ${change === "24h" ? tr("widgets.finance.markets.inLast24H") : tr("widgets.finance.markets.sinceStartOfChart2", { p0: window.split(" (")[0] })}${tr("widgets.finance.markets.from", { p0: price(q.reference) })}${q.referenceAt ? ` (${momentLabel(q.referenceAt)})` : ""}`,
        );
      if (c.chart !== "none") lines.push(tr("widgets.finance.markets.chart", { window }));
      lines.push(sourceLine(state, tr("widgets.finance.markets.binanceLastTradePrice")), c.click === "site" ? tr("widgets.finance.markets.clickToOpenOn") : tr("widgets.finance.markets.clickToOpenChart"));
      return lines;
    };
    return (
      <QuoteTile
        title={base}
        state={state}
        color="#f0b90b"
        letter={base.slice(0, 1)}
        chart={asChart(c.chart)}
        delta={change !== "none"}
        caption={change === "24h" ? tr("widgets.finance.markets.in24H") : tr("widgets.finance.markets.in", { p0: CRYPTO_SPAN[asCryptoWindow(c.window)] })}
        tip={tip}
        tipId={`tip:${ctx.instanceId}`}
        preview={preview}
        onClick={preview ? undefined : chartClick(c.click, binanceUrl(c), () => cryptoSource(ctx))}
      />
    );
  },
});

// ---------- stocks ----------

const RANGE_LABELS: Record<string, string> = {
  "1d": tr("widgets.finance.markets.todaysSession"),
  "5d": duration(5, "day"),
  "1mo": tr("widgets.finance.markets.n1Month"),
  "3mo": duration(3, "month"),
  "6mo": duration(6, "month"),
  "1y": duration(1, "year"),
  "5y": duration(5, "year"),
};

/** The chart panel's ranges for stocks (Yahoo's own ranges). */
const STOCK_RANGES: readonly PanelOption[] = [
  { value: "1d", label: tr("widgets.finance.markets.daysShort", { n: 1 }) },
  { value: "5d", label: tr("widgets.finance.markets.daysShort", { n: 5 }) },
  { value: "1mo", label: tr("widgets.finance.markets.monthsShort", { n: 1 }) },
  { value: "3mo", label: tr("widgets.finance.markets.monthsShort", { n: 3 }) },
  { value: "6mo", label: tr("widgets.finance.markets.monthsShort", { n: 6 }) },
  { value: "1y", label: tr("widgets.finance.markets.yearsShort", { n: 1 }) },
  { value: "5y", label: tr("widgets.finance.markets.yearsShort", { n: 5 }) },
];

/** The chart panel of one ticker; `apply` saves the range into the tile. */
function stockSource(o: { key: string; anchor: string; ticker: string; range: string; apply(range: string): void; applied(): { range: string } }): ChartSource {
  const t = o.ticker.toUpperCase();
  const others = otherSymbols(["finance-stock", "finance-watchlist"], t, (w) => (typeof w.tickers === "string" ? tickersOf(w.tickers) : [String(w.ticker || "AAPL").trim().toUpperCase()]));
  return {
    key: o.key,
    anchor: o.anchor,
    title: t,
    brand: { color: "#7b5cff", letter: t.replace(/^\^/, "").slice(0, 1) },
    mode: "price",
    ranges: STOCK_RANGES,
    range: asStockRange(o.range),
    compares: [{ value: "none", label: tr("widgets.finance.markets.none") }, ...others.map((s) => ({ value: `sym:${s}`, label: s.replace(/\.SA$/, "") }))],
    compare: "none",
    symbolInput: tr("widgets.finance.markets.otherTicker"),
    intraday: (r) => r === "1d" || r === "5d" || r === "1mo",
    load: (r) => stockHistory(t, asStockRange(r)),
    loadCompare: async (r, compare) => (compare.startsWith("sym:") ? stockHistory(compare.slice(4), asStockRange(r)) : null),
    format: (v, currency) => amountText(v, currency),
    source: tr("widgets.finance.markets.yahooFinanceMayBe"),
    url: yahooUrl(t),
    apply: o.apply,
    applied: o.applied,
  };
}

const rangeSetting = {
  kind: "choice" as const,
  key: "range" as const,
  label: tr("widgets.finance.markets.window"),
  options: [
    { value: "1d", label: duration(1, "day") },
    { value: "5d", label: duration(5, "day") },
    { value: "1mo", label: tr("widgets.finance.markets.n1Month") },
    { value: "3mo", label: duration(3, "month") },
      { value: "6mo", label: duration(6, "month") },
      { value: "1y", label: duration(1, "year") },
    { value: "5y", label: duration(5, "year") },
  ],
};

const changeSetting = {
  kind: "choice" as const,
  key: "change" as const,
  label: tr("widgets.finance.markets.change"),
  options: [
    { value: "day", label: tr("widgets.finance.markets.sincePreviousClose") },
    { value: "window", label: tr("widgets.finance.markets.sinceStartOfWindow") },
    { value: "none", label: tr("widgets.finance.markets.none2") },
  ],
};

const displaySetting = {
  kind: "choice" as const,
  key: "display" as const,
  label: tr("widgets.finance.markets.displayCurrency"),
  description: tr("widgets.finance.markets.convertsAtTodaysExchange"),
  options: displayCurrencyOptions(tr("widgets.finance.markets.exchangesOriginal")),
};

/** The Yahoo change mode; "none" still reads the day (the tile hides it). */
const stockChange = (value: string): StockChange => (value === "window" ? "window" : "day");

/** "▼ 0,47% desde o fechamento anterior (US$ 352,79)". */
function stockChangeLine(q: Quote, change: string, range: string, currency?: string) {
  if (change === "none" || !q.reference) return "";
  const since = change === "window" && range !== "1d" ? tr("widgets.finance.markets.sinceStartOfWindow2", { p0: RANGE_LABELS[range] ?? range }) : tr("widgets.finance.markets.sincePreviousClose2");
  return `${changeText(q.change)} ${since} (${amountText(q.reference, currency)})`;
}

const yahooUrl = (ticker: string) => `https://finance.yahoo.com/quote/${encodeURIComponent(ticker)}`;

export const stockChart = defineWidget<{ ticker: string; range: string; display: string; change: string; chart: string; click: string; refresh: string }, Remote<Quote>>({
  type: "finance-stock",
  name: tr("widgets.finance.markets.stockChart"),
  description: tr("widgets.finance.markets.quoteOfStockOr"),
  category: "finance",
  defaultConfig: { ticker: "AAPL", range: "1d", display: "original", change: "day", chart: "line", click: "panel", refresh: "5" },
  settings: [
    { kind: "text", key: "ticker", label: tr("widgets.finance.markets.ticker"), description: tr("widgets.finance.markets.yahooFormatAaplPetr4"), placeholder: "AAPL" },
    displaySetting,
    changeSetting,
    chartSetting,
    { ...rangeSetting, when: (c) => c.chart !== "none" || c.change === "window" },
    clickSetting,
    refreshSetting,
  ],
  setup: (ctx) =>
    quoteSetup(
      ctx,
      () => ({ price: 351.13, change: -0.47, series: demoSeries(351.13, 48, 2), currency: "USD", reference: 352.79 }),
      async (c) => convertQuote(await stockQuote(c.ticker || "AAPL", asStockRange(c.range), stockChange(c.change)), c.display),
      (c) => String(c.ticker || "AAPL").trim().toUpperCase(),
      (c) => `yahoo:${String(c.ticker || "AAPL").trim().toUpperCase()}:`,
    ),
  menu: ({ state, ctx }) => [[refreshItem(state), ...chartMenu(() => singleStockSource(ctx), yahooUrl(String(ctx.config.ticker || "AAPL")))]],
  View({ state, ctx, preview }) {
    const c = ctx.config;
    const ticker = String(c.ticker || "AAPL").toUpperCase();
    const currency = state.data ? shownCurrency(c.display, state.data) : undefined;
    const tip = () => {
      const q = state.data;
      const lines = [q ? `${ticker}${q.name ? ` (${q.name})` : ""}: ${amountText(q.price, currency ?? q.currency)}` : `${ticker}: —`];
      const change = q ? stockChangeLine(q, c.change, c.range, currency ?? q.currency) : "";
      if (change) lines.push(change);
      if (q?.closed) lines.push(tr("widgets.finance.markets.marketClosedPriceFrom"));
      if (c.chart !== "none") lines.push(tr("widgets.finance.markets.chart2", { p0: RANGE_LABELS[c.range] ?? tr("widgets.finance.markets.todaysSession") }));
      if (currency) lines.push(tr("widgets.finance.markets.convertedToAtTodays", { currency }));
      lines.push(sourceLine(state, tr("widgets.finance.markets.yahooFinanceMayBe")), c.click === "site" ? tr("widgets.finance.markets.clickToOpenOnYahoo") : tr("widgets.finance.markets.clickToOpenChart"));
      return lines;
    };
    return (
      <QuoteTile
        title={ticker.replace(/\.SA$/, "")}
        state={state}
        color="#7b5cff"
        letter={ticker.replace(/^\^/, "").slice(0, 1)}
        currency={currency}
        chart={asChart(c.chart)}
        delta={c.change !== "none"}
        caption={c.change === "window" && c.range !== "1d" ? tr("widgets.finance.markets.in", { p0: RANGE_LABELS[c.range] ?? c.range }) : tr("widgets.finance.markets.sinceClose")}
        tip={tip}
        tipId={`tip:${ctx.instanceId}`}
        preview={preview}
        onClick={preview ? undefined : chartClick(c.click, yahooUrl(ticker), () => singleStockSource(ctx))}
      />
    );
  },
});

export function singleStockSource(ctx: { instanceId: string; config: { ticker: string; range: string; change: string }; save(): void }) {
  const c = ctx.config;
  return stockSource({
    key: ctx.instanceId,
    anchor: tileAnchor(ctx),
    ticker: String(c.ticker || "AAPL").trim(),
    range: c.range,
    apply: (r) => {
      c.range = r;
      if (c.change !== "none") c.change = "window";
      ctx.save();
    },
    applied: () => appliedRange(c.change, asStockRange(c.range)),
  });
}

const tickersOf = (text: string) =>
  text
    .split(/[,;\s]+/)
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 4);

const DEMO_WATCH: Record<string, Quote> = {
  AAPL: { price: 351.13, change: -0.47, series: [], currency: "USD", reference: 352.79 },
  MSFT: { price: 512.4, change: 0.82, series: [], currency: "USD", reference: 508.23 },
  NVDA: { price: 188.27, change: 2.15, series: [], currency: "USD", reference: 184.31 },
};

type WatchConfig = { tickers: string; display: string; change: string; range: string; click: string; refresh: string };

/** One ticker of the watchlist: its own panel, above its own column. */
function watchSource(ctx: { instanceId: string; config: WatchConfig; save(): void }, ticker: string) {
  const c = ctx.config;
  return stockSource({
    key: `${ctx.instanceId}:${ticker}`,
    anchor: `${tileAnchor(ctx)}:${ticker}`,
    ticker,
    range: c.change === "window" ? c.range : "1d",
    apply: (r) => {
      c.range = r;
      if (c.change !== "none") c.change = "window";
      ctx.save();
    },
    applied: () => appliedRange(c.change, c.change === "window" ? asStockRange(c.range) : "1d"),
  });
}

const toggleWatch = (ctx: { instanceId: string; config: WatchConfig; save(): void }, ticker: string) => toggleChartPanel(watchSource(ctx, ticker));

/** The tickers' last quotes; `failed`: those whose last read failed (their quote, if any, is older). */
type Watch = { quotes: Record<string, Quote>; failed: string[] };

export const watchlist = defineWidget<WatchConfig, Remote<Watch>>({
  type: "finance-watchlist",
  name: tr("widgets.finance.markets.stockList"),
  description: tr("widgets.finance.markets.upTo4Tickers"),
  category: "finance",
  defaultConfig: { tickers: "AAPL, MSFT, NVDA", display: "original", change: "day", range: "5d", click: "panel", refresh: "5" },
  settings: [
    { kind: "text", key: "tickers", label: tr("widgets.finance.markets.tickers"), description: tr("widgets.finance.markets.commaSeparatedUpTo"), placeholder: "AAPL, MSFT, NVDA" },
    displaySetting,
    changeSetting,
    { ...rangeSetting, label: tr("widgets.finance.markets.changeWindow"), when: (c) => c.change === "window" },
    clickSetting,
    refreshSetting,
  ],
  setup(ctx) {
    const state: Remote<Watch> = remote(ctx, {
      sample: () => ({ quotes: DEMO_WATCH, failed: [] }),
      load(c) {
        const tickers = tickersOf(String(c.tickers || ""));
        if (tickers.length === 0) return null;
        const change = stockChange(c.change);
        const range: StockRange = change === "window" ? asStockRange(c.range || "5d") : "1d";
        return Promise.allSettled(tickers.map(async (t) => convertQuote(await stockQuote(t, range, change), c.display))).then((results) => {
          const before = state.demo ? {} : (state.data?.quotes ?? {});
          const quotes: Record<string, Quote> = {};
          const failed: string[] = [];
          let error: unknown;
          results.forEach((r, i) => {
            const t = tickers[i]!;
            if (r.status === "fulfilled") quotes[t] = r.value;
            else {
              failed.push(t);
              error ??= r.reason;
              if (before[t]) quotes[t] = before[t];
            }
          });
          // None read is a failed read (the last quotes stay, marked by the error).
          if (failed.length === tickers.length) throw error;
          return { quotes, failed };
        });
      },
      account: (c) => tickersOf(String(c.tickers || "")),
      minutes: 5,
      expire: () => invalidate("yahoo:"),
    });
    return state;
  },
  menu: ({ state, ctx }) => [
    tickersOf(String(ctx.config.tickers || "")).flatMap((t) => [
        { label: tr("widgets.finance.markets.openChart", { t }), icon: { fluent: 0xe9d2 }, onSelect: () => toggleWatch(ctx, t) },
        { label: tr("widgets.finance.markets.openSourceWebsite", { t }), icon: "star", onSelect: () => launch(yahooUrl(t)) },
    ]),
    [refreshItem(state)],
  ],
  View({ state, ctx, preview }) {
    const c = ctx.config;
    const configured = tickersOf(String(c.tickers || ""));
    const quotes = state.data?.quotes ?? {};
    const tickers = state.demo ? Object.keys(quotes) : configured.filter((t) => quotes[t]);
    const failed = state.demo ? [] : state.error ? configured : (state.data?.failed ?? []);
    const error = state.error || (failed.length ? tr("widgets.finance.markets.failedCount", { count: failed.length }) : "");
    const showChange = c.change !== "none";
    const tip = () => [
      ...tickers.map((t) => {
        const q = quotes[t]!;
        const currency = shownCurrency(c.display, q) ?? q.currency;
        const change = stockChangeLine(q, c.change, c.range, currency);
        return `${t}: ${amountText(q.price, currency)}${change ? ` · ${change}` : ""}${q.closed ? tr("widgets.finance.markets.marketClosedTag") : ""}${failed.includes(t) ? tr("widgets.finance.markets.couldntReadTag") : ""}`;
      }),
      ...failed.filter((t) => !quotes[t]).map((t) => `${t}: —${tr("widgets.finance.markets.couldntReadTag")}`),
      state.demo ? tr("widgets.finance.markets.sampleDataYahooFinance") : tr("widgets.finance.markets.sourceYahooFinanceMay"),
      c.click === "site" ? tr("widgets.finance.markets.clickTickerToOpen") : tr("widgets.finance.markets.clickTickerToOpenIts"),
    ];
    // Minimal tile: the first ticker's change.
    const lead = tickers[0] ? quotes[tickers[0]] : undefined;
    return (
      <Tile
        icon={<FluentGlyph code={0xe9d2} size={ui.app.icon - 4} color={ui.blue} />}
        value={lead ? columnValue(changeText(lead.change), changeText(lead.change, 1), changeText(lead.change, 0)) : "—"}
        valueColor={lead ? (lead.change >= 0 ? ui.green : ui.danger) : undefined} gap={4} tip={{ id: tileAnchor(ctx), lines: tip }} preview={preview}>
        {tickers.map((t) => {
          const q = quotes[t]!;
          const up = q.change >= 0;
          const currency = shownCurrency(c.display, q);
          return (
            <Pressable
              id={`${tileAnchor(ctx)}:${t}`}
              focusable={false}
              onClick={preview ? undefined : chartClick(c.click, yahooUrl(t), () => watchSource(ctx, t))}
              style={{
                direction: "column",
                gap: 0,
                minWidth: 62,
                padding: { left: 4, right: 4, top: 1, bottom: 1 },
                radius: 4,
                cursor: preview ? "default" : "pointer",
                hover: preview ? undefined : { background: veil(0.07) },
              }}
            >
              <Row style={{ align: "center", gap: 4 }}>
                <Text size={10} weight={700} color={ui.muted} style={{ flex: 1, lineHeight: 1.15 }}>
                  {t.replace(/\.SA$/, "")}
                </Text>
                {showChange ? <Delta value={q.change} digits={2} inline /> : null}
              </Row>
              <Text size={12} weight={700} color={failed.includes(t) ? ui.faint : ui.text} style={{ ...numeric, lineHeight: 1.15 }}>
                {currency ? priceIn(q.price, currency) : price(q.price)}
              </Text>
            </Pressable>
          );
        })}
        {state.data ? null : (
          <Text size={12} weight={700} color={ui.muted} style={numeric}>
            {"—"}
          </Text>
        )}
        {tickers.length === 0 || state.demo || error ? <DemoTag demo={state.demo} error={error} /> : null}
      </Tile>
    );
  },
});

// ---------- currency ----------

/** Currencies Frankfurter (ECB) publishes: price, change and chart all come from it. */
const FX_CODES = ["BRL", "USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "MXN", "CNY", "INR", "KRW", "TRY", "ZAR", "SEK", "NOK", "DKK", "PLN", "NZD", "SGD", "HKD"];

const amountOf = (text: string) => {
  const n = parseAmount(String(text || "1"));
  return Number.isFinite(n) && n > 0 ? n : 1;
};

const FX_CHANGE_TEXT: Record<FxChange, string> = { close: tr("widgets.finance.markets.sincePreviousClose2"), "7d": tr("widgets.finance.markets.in7Days"), "30d": tr("widgets.finance.markets.in30Days"), window: tr("widgets.finance.markets.sinceStartOfChart3"), none: "" };
const FX_WINDOW_TEXT: Record<FxWindow, string> = {
  "1w": duration(1, "week"),
  "1m": tr("widgets.finance.markets.n1Month"),
  "3m": duration(3, "month"),
  "6m": duration(6, "month"),
  "1y": duration(1, "year"),
  "5y": duration(5, "year"),
};

const asFxChange = (v: unknown): FxChange => (v === "7d" || v === "30d" || v === "window" || v === "none" ? v : "close");
const asFxWindow = (v: unknown): FxWindow => (typeof v === "string" && v in FX_WINDOW_TEXT ? (v as FxWindow) : "1m");

/** The chart panel's ranges for currencies (Frankfurter's time series, one fix per business day). */
const FX_RANGES: readonly PanelOption[] = [
  { value: "1w", label: tr("widgets.finance.markets.weeksShort", { n: 1 }) },
  { value: "1m", label: tr("widgets.finance.markets.monthsShort", { n: 1 }) },
  { value: "3m", label: tr("widgets.finance.markets.monthsShort", { n: 3 }) },
  { value: "6m", label: tr("widgets.finance.markets.monthsShort", { n: 6 }) },
  { value: "1y", label: tr("widgets.finance.markets.yearsShort", { n: 1 }) },
  { value: "5y", label: tr("widgets.finance.markets.yearsShort", { n: 5 }) },
];

const FX_COMPARES: readonly PanelOption[] = [
  { value: "none", label: tr("widgets.finance.markets.none") },
  { value: "previous", label: tr("widgets.finance.markets.previousPeriod") },
  { value: "year", label: tr("widgets.finance.markets.lastYear") },
];

export function currencySource(ctx: { instanceId: string; config: CurrencyConfig; save(): void }): ChartSource {
  const c = ctx.config;
  const [from, to] = pairShown(c);
  const digits = c.decimals === "auto" || !c.decimals ? undefined : Number(c.decimals);
  return {
    key: ctx.instanceId,
    anchor: tileAnchor(ctx),
    title: `${from}/${to}`,
    brand: { color: "#0a84ff", letter: from === "USD" ? "$" : from === "EUR" ? "€" : from === "GBP" ? "£" : from.slice(0, 1) },
    mode: "price",
    ranges: FX_RANGES,
    range: asFxWindow(c.window),
    compares: FX_COMPARES,
    compare: "none",
    load: (r) => fxHistory(from, to, asFxWindow(r)),
    loadCompare: async (r, compare) => (compare === "none" ? null : fxHistoryBefore(from, to, asFxWindow(r), compare === "year" ? "year" : "previous")),
    format: (v) => priceIn(v, to, digits ?? (Math.abs(v) < 10 ? 4 : 2)),
    source: tr("widgets.finance.markets.ecbViaFrankfurter1"),
    url: googleFxUrl(c),
    apply: (r) => {
      c.window = r;
      if (c.change !== "none") c.change = "window";
      ctx.save();
    },
    applied: () => appliedRange(c.change, asFxWindow(c.window)),
  };
}

type CurrencyConfig = {
  from: string;
  to: string;
  amount: string;
  show: string;
  invert: boolean;
  change: string;
  chart: string;
  window: string;
  decimals: string;
  click: string;
  refresh: string;
};

/** The pair as shown, [base, quote], after "Inverter par". */
function pairShown(c: CurrencyConfig): [string, string] {
  const from = String(c.from || "USD").toUpperCase();
  const to = String(c.to || "BRL").toUpperCase();
  return c.invert ? [to, from] : [from, to];
}

function googleFxUrl(c: CurrencyConfig) {
  const [a, b] = pairShown(c);
  return `https://www.google.com/finance/quote/${a}-${b}`;
}

const DAY = 86_400_000;

export const currency = defineWidget<CurrencyConfig, Remote<Quote>>({
  type: "finance-currency",
  name: tr("widgets.finance.markets.exchangeRate"),
  description: tr("widgets.finance.markets.europeanCentralBankReference"),
  category: "finance",
  defaultConfig: { from: "USD", to: "BRL", amount: "1", show: "", invert: false, change: "close", chart: "line", window: "1m", decimals: "auto", click: "panel", refresh: "60" },
  settings: [
    { kind: "choice", key: "from", label: tr("widgets.finance.markets.from2"), options: currencyOptions(FX_CODES) },
    { kind: "choice", key: "to", label: tr("widgets.finance.markets.to"), options: currencyOptions(FX_CODES) },
    { kind: "toggle", key: "invert", label: tr("widgets.finance.markets.invertPair"), description: tr("widgets.finance.markets.howMuch1Of") },
    {
      kind: "choice",
      key: "show",
      label: tr("widgets.finance.markets.show"),
      options: [
        { value: "rate", label: tr("widgets.finance.markets.rate") },
        { value: "amount", label: tr("widgets.finance.markets.convertedAmount") },
      ],
    },
    { kind: "text", key: "amount", label: tr("widgets.finance.markets.amount"), description: tr("widgets.finance.markets.howMuchToConvert"), placeholder: "100", when: (c) => c.show === "amount" },
    {
      kind: "choice",
      key: "change",
      label: tr("widgets.finance.markets.change"),
      description: tr("widgets.finance.markets.everythingComesFromEcb"),
      options: [
        { value: "close", label: tr("widgets.finance.markets.sincePreviousClose") },
        { value: "7d", label: duration(7, "day") },
        { value: "30d", label: duration(30, "day") },
        { value: "window", label: tr("widgets.finance.markets.sinceStartOfChart") },
          { value: "none", label: tr("widgets.finance.markets.none2") },
        ],
    },
    chartSetting,
      {
      kind: "choice",
      key: "window",
      label: tr("widgets.finance.markets.chartWindow"),
        options: FX_RANGES.map((r) => ({ value: r.value, label: FX_WINDOW_TEXT[r.value as FxWindow] })),
        when: (c) => c.chart !== "none" || c.change === "window",
      },
    {
      kind: "choice",
      key: "decimals",
      label: tr("widgets.finance.markets.decimalPlaces"),
      options: [
        { value: "auto", label: tr("widgets.finance.markets.automatic") },
        { value: "0", label: "0" },
        { value: "2", label: "2" },
        { value: "4", label: "4" },
      ],
    },
    clickSetting,
    refreshSetting,
  ],
  setup(ctx) {
    // Before "Mostrar" existed, a value other than 1 meant the converted value.
    if (!ctx.config.show) ctx.config.show = amountOf(ctx.config.amount) === 1 ? "rate" : "amount";
    return quoteSetup(
      ctx,
      () => ({
        price: 5.78,
        change: 0.42,
        series: [5.43, 5.44, 5.49, 5.47, 5.47, 5.5, 5.52, 5.55, 5.56, 5.62, 5.66, 5.71, 5.76, 5.78],
        currency: "BRL",
        reference: 5.7558,
        referenceAt: Date.now() - DAY,
        asOf: Date.now(),
      }),
      (c) => {
        const [a, b] = pairShown(c);
        return fxSeries(a, b, asFxWindow(c.window), asFxChange(c.change));
      },
      pairShown,
      () => "fx",
      60,
    );
  },
  menu: ({ state, ctx }) => [[refreshItem(state), ...chartMenu(() => currencySource(ctx), googleFxUrl(ctx.config))]],
  View({ state, ctx, preview }) {
    const c = ctx.config;
    const [from, to] = pairShown(c);
    const amount = c.show === "amount" ? amountOf(c.amount) : 1;
    const digits = c.decimals === "auto" || !c.decimals ? undefined : Number(c.decimals);
    const change = asFxChange(c.change);
    const amountLabel = price(amount, Number.isInteger(amount) ? 0 : 2);
    const title = amount === 1 ? `${from}/${to}` : `${amountLabel} ${from}`;
    const q = state.data;
    const tip = () => {
      const q = state.data;
      const lines = [`1 ${from} = ${q ? priceIn(q.price, to, 4) : "—"}`];
      if (q && amount !== 1) lines.push(`${amountLabel} ${from} = ${priceIn(q.price * amount, to, currencyDigits(to))}`);
      if (q && change !== "none" && q.reference)
        lines.push(`${changeText(q.change)} ${FX_CHANGE_TEXT[change]}${tr("widgets.finance.markets.was", { p0: priceIn(q.reference, to, 4) })}${q.referenceAt ? ` (${dayLabel(q.referenceAt)})` : ""}`);
      if (c.chart !== "none") lines.push(tr("widgets.finance.markets.chartOnePointPer", { p0: FX_WINDOW_TEXT[asFxWindow(c.window)] }));
      lines.push(
        state.demo
          ? tr("widgets.finance.markets.sampleDataEcbHasnt")
          : state.error
            ? tr("widgets.finance.markets.europeanCentralBank", { error: state.error })
            : tr("widgets.finance.markets.sourceEuropeanCentralBank", { p0: q?.asOf ? dayLabel(q.asOf) : tr("widgets.finance.markets.today") }),
        c.click === "site" ? tr("widgets.finance.markets.clickToOpenOnGoogle") : tr("widgets.finance.markets.clickToOpenChart"),
      );
      return lines;
    };
    return (
      <QuoteTile
        title={title}
        state={{ ...state, data: q && { ...q, price: q.price * amount } }}
        color="#0a84ff"
        letter={from === "USD" ? "$" : from === "EUR" ? "€" : from === "GBP" ? "£" : from.slice(0, 1)}
        currency={amount === 1 ? undefined : to}
        digits={digits}
        chart={asChart(c.chart)}
        delta={change !== "none"}
        caption={change === "close" ? tr("widgets.finance.markets.sinceClose") : FX_CHANGE_TEXT[change]}
        tip={tip}
        tipId={`tip:${ctx.instanceId}`}
        preview={preview}
        onClick={preview ? undefined : chartClick(c.click, googleFxUrl(c), () => currencySource(ctx))}
      />
    );
  },
});
