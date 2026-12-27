/**
 * What the services the widgets ask would answer while the PC is live, made up in each one's own
 * format, for scripts/no-effects.ts's `feedFetch`: the weather (ipwho.is, Open-Meteo), the markets
 * (Binance, Yahoo, Frankfurter, open.er-api) and Claude's usage; {} for the rest. Nothing of it
 * reaches the network.
 */
export const DAY = 86_400_000;
export const HOUR = 3_600_000;

/** A 200 answer with `body` as JSON. */
export const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
/** `n` values around `base` that rise and fall, as a chart's do. */
export const wave = (n: number, base: number, swing: number) => Array.from({ length: n }, (_, i) => +(base + Math.sin(i / 3) * swing + (i / n) * swing).toFixed(2));
const local = (ms: number) => new Date(ms).toISOString().slice(0, 16);

export function liveAnswer(url: URL): unknown {
  const now = Date.now();
  const q = url.searchParams;
  if (url.hostname === "ipwho.is") return { success: true, latitude: 38.72, longitude: -9.14, city: "Lisboa" };
  if (url.hostname === "api.open-meteo.com") {
    const start = now - (now % HOUR);
    const hours = Array.from({ length: 120 }, (_, i) => start + i * HOUR);
    const days = Array.from({ length: 5 }, (_, i) => start + i * DAY);
    return {
      utc_offset_seconds: 0,
      current: { time: local(start), interval: 900, temperature_2m: 21.4, apparent_temperature: 20.8, weather_code: 2, is_day: 1, relative_humidity_2m: 64, wind_speed_10m: 13.2, wind_direction_10m: 240, precipitation: 0 },
      hourly: { time: hours.map(local), temperature_2m: wave(120, 19, 4), weather_code: hours.map((_, i) => [0, 1, 2, 3, 61][i % 5]), precipitation_probability: hours.map((_, i) => (i * 7) % 100) },
      daily: {
        time: days.map((d) => local(d).slice(0, 10)),
        weather_code: [2, 61, 3, 0, 80],
        temperature_2m_max: [24, 22, 19, 26, 23],
        temperature_2m_min: [15, 14, 12, 16, 15],
        precipitation_probability_max: [10, 80, 40, 0, 60],
        precipitation_sum: [0, 6.2, 1.1, 0, 3.4],
        sunrise: days.map((d) => local(d - (d % DAY) + 7 * HOUR)),
        sunset: days.map((d) => local(d - (d % DAY) + 20 * HOUR)),
      },
    };
  }
  if (url.hostname === "api.binance.com" && url.pathname.endsWith("/ticker/24hr")) return { lastPrice: "64250.12", openPrice: "63010.50", openTime: now - DAY, closeTime: now };
  if (url.hostname === "api.binance.com") {
    const n = Number(q.get("limit")) || 24;
    return wave(n, 63000, 900).map((v, i) => [now - (n - i) * HOUR, String(v), String(v + 120), String(v - 120), String(v + 40)]);
  }
  if (url.hostname === "query1.finance.yahoo.com") {
    const close = wave(78, 186, 2.4);
    return {
      chart: {
        result: [{ meta: { regularMarketPrice: 187.42, regularMarketTime: Math.floor(now / 1000), chartPreviousClose: 185.1, previousClose: 185.1, currency: "USD", shortName: "Apple Inc." }, timestamp: close.map((_, i) => Math.floor((now - (78 - i) * 300_000) / 1000)), indicators: { quote: [{ close }] } }],
        error: null,
      },
    };
  }
  if (url.hostname === "api.frankfurter.dev") {
    const to = q.get("to") ?? "EUR";
    return { rates: Object.fromEntries(wave(40, 0.92, 0.01).map((v, i) => [local(now - (40 - i) * DAY).slice(0, 10), { [to]: v }])) };
  }
  if (url.hostname === "open.er-api.com") return { result: "success", rates: { USD: 1.08, EUR: 1, BRL: 5.62, GBP: 0.85, JPY: 168.2, CHF: 0.97, CNY: 7.81, CAD: 1.47, AUD: 1.63, INR: 90.1, MXN: 19.8 } };
  if (url.hostname === "api.anthropic.com") {
    const window = (used: number, ms: number) => ({ utilization: used, resets_at: new Date(now + ms).toISOString() });
    return { five_hour: window(42, 2 * HOUR), seven_day: window(18, 3 * DAY), seven_day_sonnet: window(9, 3 * DAY) };
  }
  return {};
}

/** For feedFetch: every request answered as above. */
export const liveFeed = (url: string) => json(liveAnswer(new URL(url)));
