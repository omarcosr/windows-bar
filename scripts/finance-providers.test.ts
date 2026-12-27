import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { dodoRevenue, gumroadRevenue, invalidate, lemonRevenue, paddleRevenue, priceIn, shopifyRevenue, stripeRevenue } from "../src/services/finance-providers";
import { currencyDigits, formatNumber } from "../src/native/locale-format";

const NOW = new Date(2026, 4, 20, 15, 0, 0);
/** A local time `daysAgo` days before NOW; with the default 31 days, today is daily[30]. */
const at = (daysAgo: number, hour = 12) => new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - daysAgo, hour);
const midnight = (daysAgo: number) => at(daysAgo, 0).getTime();

const realFetch = globalThis.fetch;
beforeEach(() => setSystemTime(NOW));
afterEach(() => {
  globalThis.fetch = realFetch;
  setSystemTime();
  invalidate();
});

type Route = (url: URL, init?: RequestInit) => unknown;
/**
 * Answers each request with the route of its host (a Response as it is, anything else as JSON) and
 * counts the requests by host and path; any other host fails the test.
 */
function serve(routes: Record<string, Route>) {
  const hits: Record<string, number> = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const route = routes[url.host];
    if (!route) throw new Error(`unexpected request to ${url.host}`);
    const path = url.host + url.pathname;
    hits[path] = (hits[path] ?? 0) + 1;
    const answer = route(url, init);
    return answer instanceof Response ? answer : Response.json(answer);
  }) as typeof fetch;
  return hits;
}

const fx = (rates: Record<string, Record<string, number>>): Route => (url) => ({ result: "success", rates: rates[url.pathname.split("/").pop()!] });

test("Shopify keeps the newest orders when the read stops at its bound, and says which days are partial", async () => {
  const order = (when: Date, amount: string) => ({ createdAt: when.toISOString(), amount });
  const oldestFirst = [...Array.from({ length: 10_000 }, () => order(at(10), "2.00")), ...Array.from({ length: 300 }, () => order(at(0, 9), "1.00"))];
  const newestFirst = [...oldestFirst].reverse();
  let requests = 0;
  serve({
    "shop.myshopify.com": (_url, init) => {
      requests++;
      const { query, variables } = JSON.parse(String(init!.body));
      const first = Number(/first:\s*(\d+)/.exec(query)![1]);
      const sorted = /reverse:\s*true/.test(query) ? newestFirst : oldestFirst;
      const start = variables.cursor ? Number(variables.cursor) : 0;
      const end = Math.min(start + first, sorted.length);
      const nodes = sorted.slice(start, end).map((o) => ({
        createdAt: o.createdAt,
        cancelledAt: null,
        totalPriceSet: { shopMoney: { amount: o.amount } },
        currentTotalPriceSet: { shopMoney: { amount: o.amount, currencyCode: "USD" } },
        currentTotalTaxSet: { shopMoney: { amount: "0.00" } },
      }));
      return { data: { orders: { pageInfo: { hasNextPage: end < sorted.length, endCursor: String(end) }, nodes } } };
    },
  });
  const r = await shopifyRevenue("shop.myshopify.com", "token");
  // 40 pages of 250: all 300 of today's orders, then 9,700 of the 10,000 from 10 days ago.
  expect(requests).toBe(40);
  expect(r.daily[30]).toBe(300);
  expect(r.daily[20]).toBe(9_700 * 2);
  expect(r.completeFrom).toBe(midnight(9));
});

test("Shopify read to its last page is complete", async () => {
  const orders = Array.from({ length: 600 }, (_, i) => ({ createdAt: at(i % 3).toISOString() }));
  serve({
    "shop.myshopify.com": (_url, init) => {
      const { variables } = JSON.parse(String(init!.body));
      const start = variables.cursor ? Number(variables.cursor) : 0;
      const end = Math.min(start + 250, orders.length);
      const nodes = orders.slice(start, end).map((o) => ({
        createdAt: o.createdAt,
        cancelledAt: null,
        totalPriceSet: { shopMoney: { amount: "12.00" } },
        currentTotalPriceSet: { shopMoney: { amount: "11.00", currencyCode: "BRL" } },
        currentTotalTaxSet: { shopMoney: { amount: "1.00" } },
      }));
      return { data: { orders: { pageInfo: { hasNextPage: end < orders.length, endCursor: String(end) }, nodes } } };
    },
  });
  const r = await shopifyRevenue("https://shop.myshopify.com/admin", "token");
  expect(r.currency).toBe("brl");
  expect([r.daily[28], r.daily[29], r.daily[30]]).toEqual([2_000, 2_000, 2_000]);
  expect([r.gross![28], r.gross![29], r.gross![30]]).toEqual([2_400, 2_400, 2_400]);
  expect(r.completeFrom).toBeUndefined();
});

type StripeTx = { id: string; type: string; amount: number; net: number; created: number; currency: string };
let stripeIds = 0;
const stripeTx = (daysAgo: number, currency: string, amount: number, net = amount, type = "charge"): StripeTx => ({
  id: `txn_${stripeIds++}`,
  type,
  amount,
  net,
  created: Math.floor(at(daysAgo).getTime() / 1000),
  currency,
});
/**
 * GET /v1/account with `main` as its default currency, refused as to a restricted key without one;
 * GET /v1/balance holding `balance`; GET /v1/balance_transactions newest first from created[gte], paged by starting_after.
 */
const stripeRoute = (txs: StripeTx[], balance = ["eur"], main?: string): Route => (url) => {
  if (url.pathname === "/v1/account") return main ? { object: "account", default_currency: main } : Response.json({ error: { type: "invalid_request_error" } }, { status: 403 });
  if (url.pathname === "/v1/balance") return { object: "balance", available: balance.map((currency) => ({ amount: 0, currency })), pending: [] };
  const since = Number(url.searchParams.get("created[gte]") ?? 0);
  const list = txs.filter((t) => t.created >= since).sort((a, b) => b.created - a.created);
  const limit = Number(url.searchParams.get("limit"));
  const after = url.searchParams.get("starting_after");
  const start = after ? list.findIndex((t) => t.id === after) + 1 : 0;
  return { data: list.slice(start, start + limit), has_more: start + limit < list.length };
};

test("Stripe reads every page and converts a second settlement currency instead of adding it as is", async () => {
  const txs = [...Array.from({ length: 150 }, () => stripeTx(0, "eur", 1_000, 950)), stripeTx(0, "eur", -5_000, -5_000, "payout"), stripeTx(1, "jpy", 1_000, 900)];
  const hits = serve({ "api.stripe.com": stripeRoute(txs), "open.er-api.com": fx({ EUR: { JPY: 160 } }) });
  const r = await stripeRevenue("rk_test");
  expect(hits["api.stripe.com/v1/balance_transactions"]).toBe(2);
  expect(r.currency).toBe("eur");
  expect(r.daily[30]).toBeCloseTo(150 * 9.5, 9);
  expect(r.gross![30]).toBeCloseTo(150 * 10, 9);
  // ¥900 net and ¥1,000 gross (JPY has no minor unit) at ¥160 a euro.
  expect(r.daily[29]).toBeCloseTo(5.625, 9);
  expect(r.gross![29]).toBeCloseTo(6.25, 9);
  expect(r.completeFrom).toBeUndefined();
});

test("Stripe amounts of a yen account are whole yen", async () => {
  serve({ "api.stripe.com": stripeRoute([stripeTx(0, "jpy", 1_500, 1_400)], ["jpy"]) });
  const r = await stripeRevenue("rk_test");
  expect(r.currency).toBe("jpy");
  expect(r.daily[30]).toBe(1_400);
  expect(r.gross![30]).toBe(1_500);
});

test("Stripe asks for one rate table however many currencies come in, and a failed rate keeps the pages", async () => {
  const others = ["usd", "gbp", "chf", "cad", "aud", "brl", "mxn", "sek", "nok", "dkk", "pln", "czk", "nzd", "sgd", "hkd"];
  const txs = [stripeTx(0, "eur", 1_000), ...others.map((currency) => stripeTx(0, currency, 1_000))];
  let rates = false;
  const table = fx({ EUR: Object.fromEntries(others.map((c) => [c.toUpperCase(), 2])) });
  const hits = serve({ "api.stripe.com": stripeRoute(txs), "open.er-api.com": (url) => (rates ? table(url) : new Response("", { status: 500 })) });
  await expect(stripeRevenue("rk_test")).rejects.toThrow();
  rates = true;
  const r = await stripeRevenue("rk_test");
  // €10 and 15 × 10.00 at 2 a euro.
  expect(r.daily[30]).toBeCloseTo(10 + 15 * 5, 9);
  expect(hits["api.stripe.com/v1/balance_transactions"]).toBe(1);
  await stripeRevenue("rk_test", 62);
  expect(Object.entries(hits).filter(([path]) => path.startsWith("open.er-api.com"))).toEqual([["open.er-api.com/v6/latest/EUR", 2]]);
});

test("Stripe keeps the account's currency when a sale in another one comes in, over any window", async () => {
  const txs = [...Array.from({ length: 3 }, () => stripeTx(40, "usd", 10_000)), stripeTx(2, "eur", 190_000)];
  serve({ "api.stripe.com": stripeRoute(txs), "open.er-api.com": fx({ EUR: { USD: 1.25 } }) });
  const before = await stripeRevenue("rk_test");
  expect(before.currency).toBe("eur");
  expect(before.daily[28]).toBe(1_900);
  txs.push(stripeTx(0, "usd", 100));
  invalidate();
  const tile = await stripeRevenue("rk_test");
  const chart = await stripeRevenue("rk_test", 62);
  expect([tile.currency, chart.currency]).toEqual(["eur", "eur"]);
  // $1 at $1.25 a euro; the chart also holds the three $100 sales of 40 days ago.
  expect(tile.daily[30]).toBeCloseTo(0.8, 9);
  expect(tile.daily[28]).toBe(1_900);
  expect(chart.daily[61]).toBeCloseTo(0.8, 9);
  expect(chart.daily[61 - 40]).toBeCloseTo(240, 9);
});

test("Stripe reads in the account's default currency, whatever else its balance holds", async () => {
  serve({
    "api.stripe.com": stripeRoute([stripeTx(0, "usd", 5_000), stripeTx(0, "cad", 1_500)], ["cad", "usd"], "usd"),
    "open.er-api.com": fx({ USD: { CAD: 1.5 } }),
  });
  const r = await stripeRevenue("sk_test");
  expect(r.currency).toBe("usd");
  // $50 and C$15 at C$1.50 a dollar.
  expect(r.daily[30]).toBeCloseTo(60, 9);
});

test("Stripe does not settle on another currency because the account could not be read once", async () => {
  const route = stripeRoute([stripeTx(0, "usd", 5_000)], ["eur", "usd"], "usd");
  let down = true;
  serve({ "api.stripe.com": (url, init) => (down && url.pathname === "/v1/account" ? new Response("", { status: 500 }) : route(url, init)) });
  await expect(stripeRevenue("sk_test")).rejects.toThrow("Stripe 500");
  down = false;
  expect((await stripeRevenue("sk_test")).currency).toBe("usd");
});

test("Dodo reads a euro seller in euros with no exchange rate, also over days without a sale and after one sale in dollars", async () => {
  const payment = (daysAgo: number, currency: string) => ({ created_at: at(daysAgo).toISOString(), currency, total_amount: 1_000 });
  const payments = Array.from({ length: 5 }, () => payment(40, "EUR"));
  const rates: Record<string, Route> = {};
  serve({
    "live.dodopayments.com": (url) => {
      const since = url.searchParams.get("created_at_gte");
      return { items: Number(url.searchParams.get("page_number")) ? [] : payments.filter((p) => !since || p.created_at >= since) };
    },
    get "open.er-api.com"() {
      return rates.eur!;
    },
  });
  const [tile, chart] = [await dodoRevenue("dodo_live_x"), await dodoRevenue("dodo_live_x", false, 62)];
  expect([tile.currency, chart.currency]).toEqual(["eur", "eur"]);
  expect(chart.daily[61 - 40]).toBe(50);
  payments.unshift(payment(0, "USD"));
  rates.eur = fx({ EUR: { USD: 1.25 } });
  invalidate();
  const after = await dodoRevenue("dodo_live_x");
  expect(after.currency).toBe("eur");
  expect(after.daily[30]).toBeCloseTo(8, 9);
});

test("Dodo converts payments in other currencies to USD, scaling zero- and three-decimal amounts", async () => {
  const payment = (currency: string, total_amount: number) => ({ created_at: at(0).toISOString(), currency, total_amount });
  serve({
    "live.dodopayments.com": (url) =>
      url.searchParams.get("page_number") === "0"
        ? { items: [payment("EUR", 1_000), payment("JPY", 1_500), payment("EUR", 2_550), payment("USD", 450), payment("KWD", 1_250)] }
        : { items: [] },
    "open.er-api.com": fx({ USD: { EUR: 0.8, JPY: 160, KWD: 0.32 } }),
  });
  const r = await dodoRevenue("dodo_live_x");
  expect(r.currency).toBe("usd");
  // €35.50 at €0.80 a dollar + $4.50 + ¥1,500 at ¥160 + KWD 1.250 at KWD 0.32
  expect(r.daily[30]).toBeCloseTo(44.375 + 4.5 + 9.375 + 3.90625, 9);
});

test("Dodo marks days partial only when a payment is left past its bound", async () => {
  const payment = (daysAgo: number, total_amount: number) => ({ created_at: at(daysAgo).toISOString(), currency: "USD", total_amount });
  const read = async (older: number) => {
    invalidate();
    const payments = [...Array.from({ length: 100 }, () => payment(0, 100)), ...Array.from({ length: older }, () => payment(3, 200))];
    const hits = serve({
      "live.dodopayments.com": (url) => {
        const size = Number(url.searchParams.get("page_size"));
        const page = Number(url.searchParams.get("page_number"));
        return { items: payments.slice(page * size, (page + 1) * size) };
      },
    });
    return { r: await dodoRevenue("dodo_live_x"), requests: hits["live.dodopayments.com/payments"] };
  };
  // Exactly 60 full pages: today's 100 at $1, then 5,900 at $2 from 3 days ago; the page after them, and the currency.
  const exact = await read(5_900);
  expect(exact.requests).toBe(62);
  expect(exact.r.daily[30]).toBe(100);
  expect(exact.r.daily[27]).toBe(11_800);
  expect(exact.r.completeFrom).toBeUndefined();
  const over = await read(5_950);
  expect(over.r.daily[27]).toBe(11_800);
  expect(over.r.completeFrom).toBe(midnight(2));
});

test("Lemon Squeezy marks days partial only when orders of the window are left past its bound", async () => {
  const read = async (inWindow: number) => {
    invalidate();
    const orders = [...Array<number>(100).fill(0), ...Array<number>(inWindow).fill(5), ...Array<number>(300).fill(40)].map((daysAgo) => at(daysAgo).toISOString());
    const hits = serve({
      "api.lemonsqueezy.com": (url) => {
        const size = Number(url.searchParams.get("page[size]"));
        const number = Number(url.searchParams.get("page[number]") ?? 1);
        const start = (number - 1) * size;
        const data = orders.slice(start, start + size).map((created_at) => ({ attributes: { created_at, status: "paid", total_usd: 1_000, tax_usd: 100, refunded_amount_usd: 0 } }));
        const next = start + size < orders.length ? `https://api.lemonsqueezy.com/v1/orders?page[number]=${number + 1}&page[size]=${size}&sort=-created_at` : undefined;
        return { data, links: next ? { next } : {} };
      },
    });
    return { r: await lemonRevenue("lemon_key"), requests: hits["api.lemonsqueezy.com/v1/orders"] };
  };
  // 60 pages hold the window's 6,000 orders at $9 net; the 61st starts 40 days ago, before the window.
  const exact = await read(5_900);
  expect(exact.requests).toBe(61);
  expect(exact.r.daily[30]).toBe(900);
  expect(exact.r.gross![30]).toBe(1_000);
  expect(exact.r.daily[25]).toBe(5_900 * 9);
  expect(exact.r.completeFrom).toBeUndefined();
  const over = await read(5_950);
  expect(over.r.daily[25]).toBe(5_900 * 9);
  expect(over.r.completeFrom).toBe(midnight(4));
});

test("Shopify without read_all_orders marks the days before its 60 as partial, and claims nothing it cannot know", async () => {
  const read = async (scopes: string[] | null, days: number) => {
    invalidate();
    serve({
      "shop.myshopify.com": (_url, init) => {
        const { query, variables } = JSON.parse(String(init!.body));
        const head = variables.head && /currentAppInstallation/.test(query) && scopes;
        return {
          data: {
            ...(head ? { shop: { currencyCode: "EUR" }, currentAppInstallation: { accessScopes: scopes.map((handle) => ({ handle })) } } : {}),
            orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          },
        };
      },
    });
    return shopifyRevenue("shop.myshopify.com", "token", days);
  };
  const limited = await read(["read_orders"], 93);
  expect(limited.currency).toBe("eur");
  // Orders of the last 60 days: 60 days before NOW (15:00) is mid-day, so the first whole day is the next one.
  expect(limited.completeFrom).toBe(midnight(59));
  expect((await read(["read_orders", "read_all_orders"], 93)).completeFrom).toBeUndefined();
  expect((await read(["read_orders"], 31)).completeFrom).toBeUndefined();
  expect((await read(null, 93)).completeFrom).toBeUndefined();
});

type PaddleTx = { id: string; created_at: string; billed_at: string; earnings: string; grand_total: string; currency_code: string };
const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
/**
 * Paddle's list: refuses per_page above 30 (its documented maximum), filters by created_at/billed_at
 * [GTE], sorts by order_by (id breaks ties), and `next` keeps the request's own parameters.
 */
function paddleServer(txs: PaddleTx[]) {
  let requests = 0;
  serve({
    "api.paddle.com": (url) => {
      requests++;
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      if (perPage > 30) return Response.json({ error: { type: "request_error", code: "invalid_field" } }, { status: 400 });
      const [, field, dir] = /^(\w+)\[(ASC|DESC)\]$/.exec(url.searchParams.get("order_by") ?? "id[DESC]")!;
      const key = field as "id" | "created_at" | "billed_at";
      const sorted = txs
        .filter((t) => (["created_at", "billed_at"] as const).every((f) => !url.searchParams.get(`${f}[GTE]`) || Date.parse(t[f]) >= Date.parse(url.searchParams.get(`${f}[GTE]`)!)))
        .sort((a, b) => (dir === "DESC" ? -1 : 1) * (order(a[key], b[key]) || order(a.id, b.id)));
      const after = url.searchParams.get("after");
      const start = after ? sorted.findIndex((t) => t.id === after) + 1 : 0;
      const page = sorted.slice(start, start + perPage);
      const next = new URL(url);
      next.searchParams.set("after", page[page.length - 1]?.id ?? after ?? "");
      return {
        data: page.map((t) => ({
          created_at: t.created_at,
          billed_at: t.billed_at,
          details: { totals: { earnings: null, currency_code: "BRL" }, payout_totals: { earnings: t.earnings, grand_total: t.grand_total, currency_code: t.currency_code } },
        })),
        meta: { pagination: { per_page: perPage, next: next.toString(), has_more: start + perPage < sorted.length, estimated_total: sorted.length } },
      };
    },
  });
  return () => requests;
}

test("Paddle counts, orders and bounds transactions by billed_at", async () => {
  const tx = (i: number, createdAgo: number, billedAgo: number, earnings: string): PaddleTx => ({
    id: `txn_${String(i).padStart(5, "0")}`,
    created_at: at(createdAgo).toISOString(),
    billed_at: at(billedAgo).toISOString(),
    earnings,
    grand_total: earnings,
    currency_code: "USD",
  });
  // 30 invoices issued 40 days ago and paid today; 1,200 checkouts opened 6 days ago and paid the day after.
  const requests = paddleServer([...Array.from({ length: 30 }, (_, i) => tx(i, 40, 0, "1000")), ...Array.from({ length: 1_200 }, (_, i) => tx(100 + i, 6, 5, "500"))]);
  const r = await paddleRevenue("pdl_live_apikey_x");
  // 40 pages of 30, newest billed first: today's 30 at $10, then 1,170 of the 1,200 at $5. One more request for the payout currency.
  expect(requests()).toBe(41);
  expect(r.daily[30]).toBe(300);
  expect(r.daily[25]).toBe(1_170 * 5);
  expect(r.completeFrom).toBe(midnight(4));
});

test("Paddle reads every page until has_more is false, in the payout currency's own minor unit", async () => {
  const txs = Array.from({ length: 75 }, (_, i): PaddleTx => ({
    id: `txn_${String(i).padStart(3, "0")}`,
    created_at: at(i % 2).toISOString(),
    billed_at: at(i % 2).toISOString(),
    earnings: "1500",
    grand_total: "1800",
    currency_code: "JPY",
  }));
  const requests = paddleServer(txs);
  const r = await paddleRevenue("pdl_live_apikey_y");
  // 3 pages and the payout currency.
  expect(requests()).toBe(4);
  expect(r.currency).toBe("jpy");
  expect(r.daily[30]).toBe(38 * 1_500);
  expect(r.daily[29]).toBe(37 * 1_500);
  expect(r.gross![30]).toBe(38 * 1_800);
  expect(r.completeFrom).toBeUndefined();
});

test("Paddle keeps the payout currency over days without a sale", async () => {
  const when = at(40).toISOString();
  paddleServer([{ id: "txn_1", created_at: when, billed_at: when, earnings: "1000", grand_total: "1200", currency_code: "EUR" }]);
  const tile = await paddleRevenue("pdl_live_apikey_z");
  const chart = await paddleRevenue("pdl_live_apikey_z", false, 62);
  expect([tile.currency, chart.currency]).toEqual(["eur", "eur"]);
  expect(tile.daily.every((v) => v === 0)).toBe(true);
  expect(chart.daily[61 - 40]).toBe(10);
});

test("Gumroad sends its token in the Authorization header, never in the URL", async () => {
  const token = "gumroad-test-token";
  const seen: { url: string; auth: string | null }[] = [];
  const sale = (price: number, fee: number, refunded = false) => ({ created_at: at(0).toISOString(), price, gumroad_fee: fee, refunded });
  serve({
    "api.gumroad.com": (url, init) => {
      seen.push({ url: url.toString(), auth: new Headers(init?.headers).get("authorization") });
      return url.searchParams.get("page_key") === "p2"
        ? { success: true, sales: [sale(500, 50), sale(800, 80, true)] }
        : { success: true, sales: Array.from({ length: 100 }, () => sale(1_000, 100)), next_page_key: "p2" };
    },
  });
  const r = await gumroadRevenue(token);
  expect(seen).toHaveLength(2);
  for (const request of seen) {
    expect(request.url).not.toContain(token);
    expect(request.auth).toBe(`Bearer ${token}`);
  }
  expect(r.daily[30]).toBeCloseTo(100 * 9 + 4.5, 9);
  expect(r.gross![30]).toBeCloseTo(100 * 10 + 5, 9);
});

test("a price in a currency written without decimals shows none, as Intl's own data says", () => {
  expect(["JPY", "KRW", "CLP", "BRL", "USD"].map(currencyDigits)).toEqual([0, 0, 0, 2, 2]);
  const digitsOf = (text: string) => text.match(/[.,](\d+)\D*$/)?.[1]?.length ?? 0;
  for (const code of ["JPY", "KRW", "CLP"]) expect(digitsOf(priceIn(123.45, code))).toBe(0);
  expect(priceIn(123.45, "BRL")).toContain(formatNumber(123.45, { minimumFractionDigits: 2 }));
});
