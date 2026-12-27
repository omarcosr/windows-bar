import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA whose config is in `language`, behind scripts/no-effects.ts (it mounts widgets; fetch answers only `stubFetch`). */
function run<T>(code: string, language = "en-US"): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-remote-"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ language, widgets: [] }));
    const result = Bun.spawnSync([process.execPath, "--preload", "./scripts/no-effects-preload.ts", "-e", `(async () => {\n${code}\n})().catch((e) => { console.error(e); process.exit(1); });`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    const out = new TextDecoder().decode(result.stdout);
    if (result.exitCode !== 0) throw new Error(`${out}\n${new TextDecoder().decode(result.stderr)}`);
    return JSON.parse(out) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

const PRELUDE = `
  const { store, toRaw } = await import("@tarve/core");
  const shared = await import("./src/widgets/builtin/finance/shared.tsx");
  const { saveConfig } = await import("./src/config.ts");
  const settings = await import("./src/widgets/settings.ts");
  const flush = () => new Promise((r) => setTimeout(r, 20));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tile = (id, config) => ({ instanceId: id, config: store(config), save: saveConfig, onDispose() {} });
  const snap = (state) => ({ data: state.data, demo: state.demo, error: state.error });
  // A real tile of the widget: its defaults with \`config\` over them.
  const mount = (definition, id, config) => {
    const ctx = tile(id, { ...structuredClone(definition.defaultConfig), ...config });
    return { ctx, state: definition.setup(ctx) };
  };
  // fetch answers \`reply(url, init)\` (a status and a JSON body), fed through the walls, and records every request.
  const { feedFetch } = await import("./scripts/no-effects.ts");
  const sent = [];
  const stubFetch = (reply) => {
    feedFetch(async (url, init) => {
      sent.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") ?? "" });
      const [status, body] = reply(new URL(String(url)), init);
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    });
  };
  const stripe = (url) =>
    url.pathname === "/v1/account" ? [200, { default_currency: "usd" }]
    : [200, { data: [{ id: "txn_1", type: "charge", amount: 1000, net: 900, created: Math.floor(Date.now() / 1000) - 3600, currency: "usd" }], has_more: false }];
`;

test("a tile with an account shows no invented value when its first read fails, and keeps its last real data on a later failure", () => {
  const out = run<Record<string, { data: unknown; demo: boolean; error: string }>>(`${PRELUDE}
    let next = () => Promise.reject(new Error("401 revoked key"));
    const ctx = tile("w-1", { key: "rk_1" });
    const state = shared.remote(ctx, { sample: () => ({ n: 7 }), load: (c) => (c.key ? next() : null), account: (c) => c.key, minutes: 15 });
    await flush();
    const out = { firstFailure: snap(state) };
    next = () => Promise.resolve({ n: 3 });
    await shared.refreshers.get(toRaw(state))();
    next = () => Promise.reject(new Error("offline"));
    await shared.refreshers.get(toRaw(state))();
    out.laterFailure = snap(state);
    const unconfigured = shared.remote(tile("w-2", { key: "" }), { sample: () => ({ n: 7 }), load: (c) => (c.key ? next() : null), account: (c) => c.key, minutes: 15 });
    out.noAccount = snap(unconfigured);
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(out.firstFailure!.data).toBeNull();
  expect(out.firstFailure!.demo).toBe(false);
  expect(out.firstFailure!.error).not.toBe("");
  expect(out.laterFailure!.data).toEqual({ n: 3 });
  expect(out.laterFailure!.error).not.toBe("");
  expect(out.noAccount).toEqual({ data: { n: 7 }, demo: true, error: "" });
}, 30_000);

test("a new key reloads once confirmed, drops the old account's data and ignores its late answer", () => {
  const out = run<{ requested: string[]; afterSettle: unknown; afterLate: unknown; final: unknown }>(`${PRELUDE}
    const pending = [];
    const ctx = tile("w-3", { key: "old" });
    const state = shared.remote(ctx, {
      sample: () => "sample",
      load: (c) => (c.key ? new Promise((resolve) => pending.push({ key: c.key, resolve })) : null),
      account: (c) => c.key,
      minutes: 15,
    });
    pending[0].resolve("old data");
    await flush();
    // A refresh of the old account is still on its way when the key changes.
    void shared.refreshers.get(toRaw(state))();
    for (const typed of ["n", "ne", "new"]) {
      settings.typeSetting(ctx, "key", typed);
      await sleep(100);
    }
    settings.confirmSetting(ctx, "key");
    await sleep(1200);
    const out = { requested: pending.map((p) => p.key), afterSettle: state.data };
    pending[1].resolve("old late");
    await flush();
    out.afterLate = state.data;
    pending.find((p) => p.key === "new").resolve("new data");
    await flush();
    out.final = state.data;
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(out.requested).toEqual(["old", "old", "new"]);
  expect(out.afterSettle).toBeNull();
  expect(out.afterLate).toBeNull();
  expect(out.final).toBe("new data");
}, 30_000);

test("a key typed in a field that never lost the focus is used once the gallery closes", () => {
  const out = run<{ typing: string[]; closed: string[]; final: unknown }>(`${PRELUDE}
    const asked = [];
    const ctx = tile("w-close", { key: "" });
    const state = shared.remote(ctx, {
      sample: () => "sample",
      load: (c) => (c.key ? (asked.push(c.key), Promise.resolve("data of " + c.key)) : null),
      account: (c) => c.key,
      minutes: 15,
    });
    settings.typeSetting(ctx, "key", "pasted");
    await sleep(1200);
    const out = { typing: [...asked] };
    if (settings.confirmTyped([ctx.config])) ctx.save();
    await sleep(1200);
    await flush();
    out.closed = [...asked];
    out.final = state.data;
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(out).toEqual({ typing: [], closed: ["pasted"], final: "data of pasted" });
}, 30_000);

test("typed amounts read the same in both conventions and in both interface languages, as the old version saved them", () => {
  const code = `${PRELUDE}
    const texts = ["10.000", "10,000", "10.000,50", "10,000.50", "1,5", "1.5", "R$ 10.000", "1.234", "1,234", "1,000", "0.125", "0,125"];
    console.log(JSON.stringify(Object.fromEntries(texts.map((t) => [t, shared.parseAmount(t)]))));
    process.exit(0);`;
  // A single mark before exactly three digits after a non-zero integer part groups thousands; after a 0 it is decimal.
  const expected = {
    "10.000": 10000,
    "10,000": 10000,
    "10.000,50": 10000.5,
    "10,000.50": 10000.5,
    "1,5": 1.5,
    "1.5": 1.5,
    "R$ 10.000": 10000,
    "1.234": 1234,
    "1,234": 1234,
    "1,000": 1000,
    "0.125": 0.125,
    "0,125": 0.125,
  };
  expect(run<Record<string, number>>(code, "pt-BR")).toEqual(expected);
  expect(run<Record<string, number>>(code, "en-US")).toEqual(expected);
}, 30_000);

test("a gallery preview shows its labelled sample without reading the network or the key", () => {
  const out = run<{ loads: number; state: { data: unknown; demo: boolean; error: string } }>(`${PRELUDE}
    let loads = 0;
    const state = shared.remote(tile("preview:finance-stripe", { key: "rk_live_secret" }), {
      sample: () => "sample",
      load: () => (loads++, Promise.resolve("real")),
      account: (c) => c.key,
      minutes: 15,
    });
    await flush();
    console.log(JSON.stringify({ loads, state: snap(state) }));
    process.exit(0);`);
  expect(out).toEqual({ loads: 0, state: { data: "sample", demo: true, error: "" } });
}, 30_000);

test("a revenue total whose days were not all read in full says it is partial", () => {
  const out = run<Record<string, string[]>>(`${PRELUDE}
    const midnight = (daysAgo) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime(); };
    const tip = (completeFrom, compare) =>
      shared.revenueTip({ label: "Stripe", daily: new Array(93).fill(10), currency: "USD", completeFrom, config: { period: "30d", compare, compareTo: "previous", format: "full", value: "net" }, source: "Stripe API", demo: false, error: "" });
    console.log(JSON.stringify({
      complete: tip(undefined, false),
      periodCut: tip(midnight(10), false),
      beforePeriod: tip(midnight(40), false),
      comparedSpanCut: tip(midnight(40), true),
    }));
    process.exit(0);`);
  const partial = (lines: string[]) => lines.some((line) => line.startsWith("Partial:"));
  expect(partial(out.complete!)).toBe(false);
  // The 30 days start 29 days ago: a history complete only from 10 days ago leaves them short.
  expect(partial(out.periodCut!)).toBe(true);
  expect(partial(out.beforePeriod!)).toBe(false);
  // The change compares with the 30 days before, back to 59 days ago.
  expect(partial(out.comparedSpanCut!)).toBe(true);
}, 30_000);

test("the chart panel of a revenue tile says when the range or the span it compares with was not read in full", () => {
  const out = run<Record<string, string | null>>(`${PRELUDE}
    const midnight = (daysAgo) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime(); };
    const source = (completeFrom) => shared.revenueSource({
      key: "w-1", anchor: "w-1", title: "Stripe", brand: { color: "#000", letter: "S" }, source: "Stripe API",
      config: { period: "30d", compare: true, compareTo: "previous", format: "full" }, save() {},
      loadDaily: async (days) => ({ daily: new Array(days).fill(10), currency: "USD", demo: false, completeFrom }),
    });
    const note = (h) => h?.marks?.map((m) => m.note).join(" | ") || null;
    console.log(JSON.stringify({
      complete: note(await source(undefined).load("30d")),
      rangeCut: note(await source(midnight(10)).load("30d")),
      rangeWhole: note(await source(midnight(40)).load("30d")),
      comparedCut: note(await source(midnight(40)).loadCompare("30d", "previous")),
      comparedWhole: note(await source(midnight(70)).loadCompare("30d", "previous")),
    }));
    process.exit(0);`);
  expect(out.complete).toBeNull();
  // The 30 days start 29 days ago; the span compared with goes back to 59 days ago.
  expect(out.rangeCut).toStartWith("Partial:");
  expect(out.rangeWhole).toBeNull();
  expect(out.comparedCut).toStartWith("Partial:");
  expect(out.comparedWhole).toBeNull();
}, 30_000);

test("a credential goes only to a host and key whose field was confirmed: not while typing, on a refresh or after a restart", () => {
  const out = run<{ sent: { url: string; auth: string }[]; whileTyping: { demo: boolean }; restarted: { demo: boolean }; confirmed: { demo: boolean } }>(`${PRELUDE}
    const { default: services } = await import("./src/widgets/builtin/online/services.tsx");
    const plausible = services.find((w) => w.type === "online-plausible");
    stubFetch(() => [200, { results: [{ dimensions: ["2024-01-01"], metrics: [5] }] }]);
    const { ctx, state } = mount(plausible, "w-plausible", { apiKey: "fake-key", siteId: "example.com", host: "https://old.example.com" });
    await sleep(100);
    // A new host is being typed; the typist pauses at "https://stats.example.co".
    settings.typeSetting(ctx, "host", "https://stats.example.co");
    await sleep(1200);
    await shared.refreshers.get(toRaw(state))();
    const whileTyping = snap(state);
    // Quit and started again in the middle of typing: the config on disk lists the field as typing.
    const restarted = mount(plausible, "w-plausible-2", structuredClone(toRaw(ctx.config)));
    await sleep(100);
    settings.typeSetting(ctx, "host", "https://stats.example.com");
    settings.confirmSetting(ctx, "host");
    await sleep(1200);
    // A half-typed key is held the same way.
    settings.typeSetting(ctx, "apiKey", "fake-key-");
    await sleep(1200);
    await shared.refreshers.get(toRaw(state))();
    const confirmed = snap(state);
    console.log(JSON.stringify({ sent, whileTyping, restarted: snap(restarted.state), confirmed }));
    process.exit(0);`);
  const hosts = [...new Set(out.sent.map((s) => new URL(s.url).host))];
  expect(hosts).toEqual(["old.example.com", "stats.example.com"]);
  expect([...new Set(out.sent.map((s) => s.auth))]).toEqual(["Bearer fake-key"]);
  expect(out.whileTyping.demo).toBe(true);
  expect(out.restarted.demo).toBe(true);
  expect(out.confirmed.demo).toBe(true);
}, 30_000);

test("a key of spaces counts as no key: the tile shows its labelled sample and sends nothing", () => {
  const out = run<{ sent: unknown[]; tiles: Record<string, { demo: boolean }> }>(`${PRELUDE}
    const { stripeChart } = await import("./src/widgets/builtin/finance/providers.tsx");
    const { default: keyed } = await import("./src/widgets/builtin/providers2/keyed.tsx");
    const { default: total } = await import("./src/widgets/builtin/finance/total.tsx");
    const { default: revenue } = await import("./src/widgets/builtin/revenue.tsx");
    stubFetch(() => [401, { error: "invalid key" }]);
    const tiles = {
      stripe: mount(stripeChart, "w-s", { key: "   " }).state,
      deepseek: mount(keyed.find((w) => w.type === "ai-deepseek-balance"), "w-d", { key: " " }).state,
      datafast: mount(keyed.find((w) => w.type === "online-datafast"), "w-f", { key: "\\t" }).state,
      total: mount(total, "w-t", { stripe: "  ", polar: " ", shopify: " ", shopifyDomain: "shop.example.com" }).state,
      revenue: mount(revenue, "w-r", { stripeKey: "  " }).state,
    };
    await sleep(200);
    console.log(JSON.stringify({ sent, tiles: Object.fromEntries(Object.entries(tiles).map(([k, s]) => [k, snap(s)])) }));
    process.exit(0);`);
  expect(out.sent).toEqual([]);
  for (const state of Object.values(out.tiles)) expect(state.demo).toBe(true);
}, 30_000);

test("a ticker whose read fails after a real quote keeps that quote and is listed as failed", () => {
  const out = run<{ first: { quotes: Record<string, { price: number }>; failed: string[] }; after: { quotes: Record<string, { price: number }>; failed: string[] } }>(`${PRELUDE}
    const { watchlist } = await import("./src/widgets/builtin/finance/markets.tsx");
    const prices = { AAPL: 100, MSFT: 200 };
    const down = new Set();
    stubFetch((url) => {
      const ticker = decodeURIComponent(url.pathname.split("/").pop());
      if (down.has(ticker)) return [500, {}];
      const price = prices[ticker];
      const meta = { regularMarketPrice: price, chartPreviousClose: price - 1, previousClose: price - 1, currency: "USD" };
      return [200, { chart: { result: [{ meta, timestamp: [Math.floor(Date.now() / 1000)], indicators: { quote: [{ close: [price] }] } }], error: null } }];
    });
    const { state } = mount(watchlist, "w-watch", { tickers: "AAPL, MSFT", display: "original", change: "day" });
    await sleep(200);
    const first = state.data;
    prices.AAPL = 101;
    down.add("MSFT");
    await shared.refreshers.get(toRaw(state))();
    console.log(JSON.stringify({ first, after: state.data }));
    process.exit(0);`);
  expect(out.first.failed).toEqual([]);
  expect(out.after.quotes.AAPL!.price).toBe(101);
  expect(out.after.quotes.MSFT!.price).toBe(200);
  expect(out.after.failed).toEqual(["MSFT"]);
}, 30_000);

test("the total's chart panel says which provider it could not read instead of showing the rest as the whole", () => {
  const out = run<{ marks: { tag: string; note: string; danger?: boolean }[] }>(`${PRELUDE}
    const { totalSource } = await import("./src/widgets/builtin/finance/total.tsx");
    stubFetch((url) => (url.host === "api.stripe.com" ? stripe(url) : [500, {}]));
    const config = { ...structuredClone((await import("./src/widgets/builtin/finance/total.tsx")).default.defaultConfig), currency: "USD", stripe: "rk_fake", polar: "polar_fake" };
    const history = await totalSource({ instanceId: "w-total", config, save() {} }).load("30d");
    console.log(JSON.stringify({ marks: history.marks ?? [] }));
    process.exit(0);`);
  expect(out.marks).toEqual([{ tag: "1 failed", note: "Couldn't read: Polar", danger: true }]);
}, 30_000);

test("a cosmetic setting change neither clears nor reloads a real tile's data; a period change reloads it", () => {
  const out = run<{ loaded: boolean; sameAfterCosmetic: boolean; dataAfterCosmetic: unknown; sentAfterCosmetic: number; sentBefore: number; reloadedAfterPeriod: boolean }>(`${PRELUDE}
    const { stripeChart } = await import("./src/widgets/builtin/finance/providers.tsx");
    stubFetch(stripe);
    const { ctx, state } = mount(stripeChart, "w-stripe", { key: "rk_fake" });
    await sleep(200);
    const before = toRaw(state).data;
    const sentBefore = sent.length;
    settings.typeSetting(ctx, "label", "My Stripe");
    settings.confirmSetting(ctx, "label");
    settings.setSetting(ctx, "format", "full");
    settings.setSetting(ctx, "chart", "line");
    settings.setSetting(ctx, "click", "site");
    await sleep(1300);
    const out = { loaded: !!before && !state.demo, sameAfterCosmetic: toRaw(state).data === before, dataAfterCosmetic: state.data, sentAfterCosmetic: sent.length, sentBefore };
    settings.setSetting(ctx, "period", "90d");
    await sleep(1300);
    out.reloadedAfterPeriod = !!toRaw(state).data && toRaw(state).data !== before;
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(out.loaded).toBe(true);
  expect(out.sameAfterCosmetic).toBe(true);
  expect(out.dataAfterCosmetic).not.toBeNull();
  expect(out.sentAfterCosmetic).toBe(out.sentBefore);
  expect(out.reloadedAfterPeriod).toBe(true);
}, 30_000);
