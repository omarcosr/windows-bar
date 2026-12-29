import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import * as tarve from "@tarve/core";
import { Column, Row, View, Window, createTestRenderer, store, type TestRenderer } from "@tarve/core";
import type { NodeSnapshot } from "@tarve/core/protocol";
import { ownProcess, type Language } from "./own-process";
import { DAY, json, liveFeed, wave } from "./sample-feeds";

/**
 * Every widget on the bar, at 40, 48 and 80 px, in a row and in a side-edge column: no text runs
 * past a box it lies in, overlaps another text or is narrower than it is long (cut), except text
 * that ends in "…" (a name; in the column only one without a digit, as values must fit there); and
 * the column's minimal tile shows an icon and a value. A text's own length is read in a second
 * pass that renders every Text free of what narrows it (shrink, width, maxWidth).
 *
 * Each widget is mounted as on the bar, behind scripts/no-effects.ts: nothing hosts the notification
 * area, reaches the network, opens a secret or reads the user's profile. Its data is fed, in one
 * process per state: "live" (the PC's readings and every service answering made-up values; the
 * remote tiles without an account show their sample, as the bar does), "empty" (nothing playing, no
 * icons, no sensor; signed-in services answering nothing), "loading" (their answers never come) and
 * "error" (they fail). The gallery's row of previews is checked with "live".
 *
 * The clocks follow this PC's regional format there, and its interface language. More processes
 * (live) hold the clock at a set minute in a region's own format, whatever this PC's: a 12-hour time
 * with its day period after it ("12:59 AM") and before it ("오후 12:59"), and a 24-hour one ("23:59",
 * another city's "tomorrow"), each in every interface language; there the tiles that draw a time are
 * judged. In the column each draws a 12-hour time at 40 px with its day period on a line of its own,
 * and a 24-hour one whole on one line.
 */
const STATES = ["live", "empty", "loading", "error"] as const;
type State = (typeof STATES)[number];
const CLOCKS = { "12h": { locale: "en-US", hour: 0 }, "12h-first": { locale: "ko-KR", hour: 12 }, "24h": { locale: "en-GB", hour: 23 } } as const;
const LANGUAGES: Language[] = ["pt-BR", "en-US", "ja-JP", "zh-CN"];
const own = ownProcess(import.meta.path, {
  walls: "renderer",
  variants: [...STATES, ...Object.keys(CLOCKS).flatMap((c) => LANGUAGES.map((l) => `${c} ${l}`))],
  language: (v) => LANGUAGES.find((l) => v.endsWith(` ${l}`)),
  timeout: 600_000,
});
const variant = process.env.WINDOWSBAR_OWN_VARIANT || "live";
const clock = CLOCKS[variant.split(" ")[0] as keyof typeof CLOCKS] as (typeof CLOCKS)[keyof typeof CLOCKS] | undefined;
const state = (clock ? "live" : variant) as State;
/** The tiles that draw a time in the column: the clocks', and the sun's sunrise or sunset. */
const TIMES = ["tray-clock", "clocks-clock", "clock-weather", "clocks-world-time", "weather-media-sun"];

// The clock held at the minute's middle (time stands still, timers run), its times in the region's format.
const locale = own && clock ? { ...(await import("../src/native/locale-format")) } : null;
if (locale && clock) {
  const RealDate = Date;
  const at = new RealDate();
  at.setHours(clock.hour, 59, 30, 0);
  const fixed = at.getTime();
  globalThis.Date = class extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length) super(...(args as [number]));
      else super(fixed);
    }
    static override now() {
      return fixed;
    }
  } as unknown as DateConstructor;
  mock.module("../src/native/locale-format", () => ({ ...locale, formatTime: (d: Date, o: Parameters<typeof locale.formatTime>[1] = {}) => locale.formatTime(d, { ...o, locale: o.locale ?? clock.locale }) }));
}
/** The region's day periods ("AM", "PM"; "오전", "오후"); none in 24 hours. */
const periods = new Set(
  locale && clock
    ? [6, 18].map((h) => {
        const d = new Date(2000, 0, 1, h);
        return locale.formatTime(d, { locale: clock.locale }).replace(locale.formatTime(d, { locale: clock.locale, marker: false }), "").trim();
      }).filter(Boolean)
    : [],
);

const RealText = tarve.Text;
const pass = { natural: false, ellipsis: new Set<string>() };
/** Marks a text drawn at opacity 0 (one that only keeps room, as Metric's widest value): it shows nothing to cut or overlap. */
const HIDDEN = "\u200b";
const textOf = (children: unknown): string => (Array.isArray(children) ? children.map(textOf).join("") : typeof children === "string" || typeof children === "number" ? String(children) : "");
function FitText(props: Parameters<typeof RealText>[0]) {
  const style = (props.style ?? {}) as Record<string, unknown>;
  const text = textOf(props.children);
  const children = style.opacity === 0 && text ? HIDDEN + text : props.children;
  if (!pass.natural) {
    if (style.textOverflow === "ellipsis") pass.ellipsis.add(text);
    return <RealText {...props}>{children}</RealText>;
  }
  return (
    <RealText {...props} style={{ ...style, maxWidth: undefined, minWidth: undefined, width: undefined, flex: undefined, shrink: 0 } as never}>
      {children}
    </RealText>
  );
}
// Only in its own process (behind the walls): `bun test scripts` shares one module registry between files.
if (own) mock.module("@tarve/core", () => ({ ...tarve, Text: FitText }));
// Windows has an additional clock (the world time shows it, hidden without one), whatever this PC has set.
const clocks = own ? { ...(await import("../src/native/clocks")) } : null;
if (clocks) mock.module("../src/native/clocks", () => ({ ...clocks, additionalClocks: () => [{ name: "Tokyo", offset: 540 }] }));

/** The bar's modules, loaded only behind the walls. */
async function loadBar() {
  const guard = await import("./no-effects.ts");
  const { config } = await import("../src/config");
  await import("../src/widgets/builtin");
  const { allWidgets } = await import("../src/widgets/registry");
  const { mountWidget, setWidgetApp } = await import("../src/widgets/host");
  const { ui, COMPACT_PAD } = await import("../src/theme");
  const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
  const { setDockCovered } = await import("../src/services/poller");
  const { media } = await import("../src/services/media");
  const { status } = await import("../src/services/status");
  const { system } = await import("../src/services/system");
  const { actions } = await import("../src/services/actions-state");
  const { thermal } = await import("../src/services/thermal");
  const { tray } = await import("../src/services/taskbar-host");
  const { desktop } = await import("../src/services/windows");
  const { taskbarPins } = await import("../src/services/taskbar-pins");
  const fs = await import("node:fs");
  const { join } = await import("node:path");
  return { guard, config, allWidgets, mountWidget, setWidgetApp, ui, COMPACT_PAD, taskbarPrefs, setDockCovered, media, status, system, actions, thermal, tray, desktop, taskbarPins, fs, join };
}
const bar = own ? await loadBar() : null;

const HEIGHTS = [40, 48, 80];
/** No number to show: buttons, the taskbar's own items, players, notes and faces whose look is the value. */
const NO_VALUE = new Set([
  "start", "apps", "tray", "tray-status", "tray-language", "now-playing", "weather-media-now-compact", "weather-media-now-mini", "weather-media-now-bar",
  "actions-theme", "actions-notifications", "actions-show-desktop", "actions-touch-keyboard", "actions-screenshot", "actions-wallpaper", "actions-microphone",
  "launcher-search", "launcher-commands", "launcher-recent", "productivity-notes", "productivity-todos", "productivity-timer", "productivity-pomodoro",
  "clocks-analog", "clocks-world", "hardware-battery-core", "hardware-battery-dots", "hardware-network", "online-github-activity", "productivity-year",
]);

/** Icons drawn with boxes, which the check above cannot tell from the tile: the battery's outline and fill. */
const DRAWN_ICON = new Set(["hardware-battery"]);

const defs = bar ? bar.allWidgets() : [];
type Def = (typeof defs)[number];
type Mounted = NonNullable<ReturnType<NonNullable<typeof bar>["mountWidget"]>>;
/** `gallery`: the gallery's previews (sample data); `dock`: the widgets as mounted on the bar in this state. */
const view = store({ vertical: false, key: 0, form: "dock" as "gallery" | "dock" });
const mounts = { gallery: new Map<string, Mounted>(), dock: new Map<string, Mounted>() };
let r: TestRenderer;
const errors: string[] = [];

/** What fetch answers in each state (scripts/sample-feeds.ts while live); nothing of it reaches the network. */
const FEEDS: Record<State, (url: string) => Promise<Response>> = {
  live: liveFeed,
  empty: () => json({}),
  loading: () => new Promise<Response>(() => {}),
  error: () => Promise.reject(new TypeError("fetch failed")),
};

/** A widget's settings in this state: past "live" every service it can sign in to has a (made-up) account. */
function configFor(d: Def): Record<string, unknown> {
  const c = structuredClone(d.defaultConfig) as Record<string, unknown>;
  if (state === "live") return c;
  for (const s of (d.settings ?? []) as { kind: string; key: string; secret?: boolean }[]) if (s.kind === "text" && (s.secret || !c[s.key])) c[s.key] = s.secret ? "no-effects-key" : "sample";
  return c;
}

/** The AI tools' sign-ins, in the sandbox's profile (the walls point USERPROFILE there): Claude Code's and Gemini CLI's. */
function signIns() {
  const { fs, join } = bar!;
  const home = process.env.USERPROFILE!;
  const write = (path: string[], body: unknown) => {
    fs.mkdirSync(join(home, ...path.slice(0, -1)), { recursive: true });
    fs.writeFileSync(join(home, ...path), JSON.stringify(body));
  };
  write([".claude", ".credentials.json"], { claudeAiOauth: { accessToken: "no-effects", expiresAt: Date.now() + DAY, subscriptionType: "pro" } });
  write([".gemini", "oauth_creds.json"], { access_token: "no-effects", expiry_date: Date.now() + DAY });
  write([".gemini", "settings.json"], { selectedAuthType: "oauth-personal" });
}

/** The PC's own readings, live: a song playing, two tray icons, a pinned and a running app, a GPU, a battery. */
function liveReadings() {
  const b = bar!;
  const now = Date.now();
  Object.assign(b.media, { active: true, title: "Clair de lune", artist: "Claude Debussy", album: "Suite bergamasque", app: "Spotify.exe", playing: true, position: 84, duration: 300, sampledAt: now, sources: [{ appId: "Spotify.exe", title: "Clair de lune" }] });
  Object.assign(b.status, { network: "wifi", internet: true, signal: 3, ssid: "Home", hasAudio: true, audioDevice: "Speakers (Realtek(R) Audio)", volume: 64, muted: false, hasBattery: true, battery: 76, plugged: false, charging: false, batterySeconds: 9_000, language: "ENG", layout: "US", languageName: "English (United States)" });
  Object.assign(b.system, { cpu: 23, ram: 58, ramUsedGb: 9.3, ramTotalGb: 16, cpuHistory: wave(40, 25, 10), ramHistory: wave(40, 57, 3), battery: { hasBattery: true, percent: 76, plugged: false, charging: false } });
  Object.assign(b.actions, { hasMic: true, micDevice: "Microphone (Realtek(R) Audio)", micLevel: 0.3, brightness: 70, recycleItems: 12, recycleBytes: 340_000_000, recycleRead: true });
  Object.assign(b.thermal, { gpuRead: true, gpus: [{ name: "NVIDIA GeForce RTX 4070", celsius: 58, warningC: 0, maxC: 89, fanRpm: 1450 }], gpuHistory: wave(30, 56, 3), zonesRead: true, zone: 47 });
  const icon = (key: string, promoted: boolean) => ({ key, hwnd: 0x2345, uid: 1, guid: "", callback: 0, version: 4, versionKnown: true, tip: `${key} tip`, image: "", hidden: false, exe: "C:\\made-up\\tray.exe", promoted, showTip: true });
  b.tray.icons = [icon("shown", true), icon("hidden", false)] as never;
  // Their icons are drawn from these files: the bar's own picture stands in for both programs.
  const picture = b.join(import.meta.dir, "..", "assets", "icon.png");
  b.taskbarPins.items = [{ path: picture, key: "c:\\made-up\\pinned.exe", program: "c:\\made-up\\pinned.exe", exe: picture, name: "Pinned" }] as never;
  b.desktop.apps = [{ key: "c:\\made-up\\running.exe", exe: picture, program: "c:\\made-up\\running.exe", explicitId: false, name: "Running", windows: [{ hwnd: 0x1234, title: "Running window", minimized: false }], recent: [0x1234] }] as never;
}

/** Every widget mounted as on the bar in this state, its data fed; then the PC's readings stay as set (the pollers rest). */
async function prepare() {
  const b = bar!;
  b.guard.feedFetch(FEEDS[state]);
  signIns();
  for (const d of defs) {
    const w = b.mountWidget({ id: `fit:${d.type}`, type: d.type, config: configFor(d) });
    if (w) mounts.dock.set(d.type, w);
    if (variant === "live") {
      const g = b.mountWidget({ id: `preview:${d.type}`, type: d.type, config: structuredClone(d.defaultConfig) as Record<string, unknown> });
      if (g) mounts.gallery.set(d.type, g);
    }
  }
  // The first reads and requests answered (the weather tries again after 2 s).
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  // As behind a full-screen app: the pollers rest, so the readings set below are the ones drawn.
  b.setDockCovered(true);
  if (state === "live" || state === "error") liveReadings();
}

function Cell(props: { def: Def }) {
  const d = props.def;
  const gallery = view.form === "gallery";
  const w = mounts[view.form].get(d.type);
  if (!w || (!gallery && d.hidden?.({ state: w.state, ctx: w.ctx }))) return null;
  const W = d.View;
  const { ui, COMPACT_PAD } = bar!;
  return view.vertical ? (
    <View id={`cell:${d.type}`} style={{ width: ui.dock.height, padding: { top: 6, bottom: 6, left: COMPACT_PAD, right: COMPACT_PAD }, direction: "column", align: "center" }}>
      <W state={w.state} ctx={w.ctx} preview={false} />
    </View>
  ) : (
    <Row id={`cell:${d.type}`} style={{ height: ui.dock.height, padding: ui.dock.padding, align: "center", width: 700 }}>
      <W state={w.state} ctx={w.ctx} preview={gallery} />
    </Row>
  );
}

function Sheet() {
  const per = view.vertical ? 16 : 32;
  const groups = Array.from({ length: Math.ceil(defs.length / per) }, (_, i) => defs.slice(i * per, (i + 1) * per));
  return (
    <View key={String(view.key)} style={{ direction: view.vertical ? "column" : "row", gap: 12, padding: 8, align: "start" }}>
      {groups.map((g, i) => (
        <View key={String(i)} style={{ direction: view.vertical ? "row" : "column", gap: 6, align: "start" }}>
          {g.map((d) => (
            <Cell key={d.type} def={d} />
          ))}
        </View>
      ))}
    </View>
  );
}

beforeAll(async () => {
  if (!own) return;
  r = await createTestRenderer(
    () => (
      <Window title="widget fit" width={2300} height={3000}>
        <Column>
          <Sheet />
        </Column>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, onError: ({ error, source }) => errors.push(`${source}: ${String(error)}`) },
  );
  // Before any widget mounts: the wheel and the apps' presses subscribe to its events.
  bar!.setWidgetApp(bar!.guard.walledApp(r.app));
  await prepare();
  await r.waitForIdle();
}, 120_000);
afterAll(() => r?.close());

type Placed = NodeSnapshot & { cell: string };

/** The window's nodes in tree order, each with the widget whose cell it lies in (a dock tile's id restarts the id path). */
async function nodes(natural: boolean) {
  pass.natural = natural;
  if (!natural) pass.ellipsis.clear();
  view.key++;
  // Number rolls and fades end; endless motions (the liquid battery) keep the window from going idle.
  await new Promise((resolve) => setTimeout(resolve, 100));
  await r.advanceMotion(5000);
  let cell = "";
  const out = new Map<string, Placed>();
  for (const n of (await r.inspect()).nodes) {
    if (n.id.startsWith("cell:")) cell = n.id.slice(5).split("/")[0]!;
    else if (!cell || n.id.startsWith("root")) continue;
    out.set(n.id, { ...n, cell });
  }
  return out;
}

const crosses = (a: NodeSnapshot, b: NodeSnapshot) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;

async function problems(vertical: boolean, height: number) {
  const { config, taskbarPrefs } = bar!;
  view.vertical = vertical;
  Object.assign(config, { mode: vertical ? "full" : "floating", barHeight: height });
  taskbarPrefs.edge = vertical ? "left" : "bottom";
  taskbarPrefs.height = height;
  const shown = await nodes(false);
  const natural = await nodes(true);
  pass.natural = false;
  const where = `${variant}${view.form === "gallery" ? " gallery" : ""} ${vertical ? "column" : "row"} ${height}`;
  if (process.env.FIT_DEBUG) for (const [id, n] of shown) if (n.cell === process.env.FIT_DEBUG) console.log(where, n.kind, id, n.x, n.y, n.width, n.height, natural.get(id)?.width, JSON.stringify(n.text));
  const out: string[] = [];
  // A held clock is judged on the tiles that draw a time; every tile is, as this PC has it, in the states.
  const texts = [...shown.values()].filter((n) => n.kind === "text" && n.text.trim() && !n.text.startsWith(HIDDEN) && (!clock || TIMES.includes(n.cell)));
  for (const t of texts) {
    const free = natural.get(t.id);
    const ellipsized = pass.ellipsis.has(t.text) && !(vertical && /\d/.test(t.text));
    if (free && t.width < free.width - 1 && !ellipsized) out.push(`${where} ${t.cell}: "${t.text}" cut (${t.width} of ${free.width})`);
    const parts = t.id.split("/");
    const boxes = [...parts.slice(1).map((_, i) => shown.get(parts.slice(0, i + 1).join("/"))), shown.get(`cell:${t.cell}`)];
    const past = boxes.find((box) => box && box.cell === t.cell && box.width > 0 && box.height > 0 && (t.x < box.x - 1 || t.x + t.width > box.x + box.width + 1));
    if (past) out.push(`${where} ${t.cell}: "${t.text}" runs past ${past.id}`);
  }
  // Icon-font glyphs are drawn over one another on purpose (a battery's outline and its fill).
  const words = texts.filter((n) => !/^[\ue000-\uf8ff]+$/.test(n.text));
  for (let i = 0; i < words.length; i++)
    for (let j = i + 1; j < words.length; j++)
      if (words[i]!.cell === words[j]!.cell && crosses(words[i]!, words[j]!)) out.push(`${where} ${words[i]!.cell}: "${words[i]!.text}" overlaps "${words[j]!.text}"`);
  // A value to show is there once the readings are: while loading, failing or empty the tile may show none.
  if (vertical && state === "live" && !clock)
    for (const d of defs) {
      // Clocks and calendars: the time or the day is the tile (the calendar's icon is the day's page).
      if (NO_VALUE.has(d.type) || d.sideForm === "full" || d.type.startsWith("clocks-") || d.type === "clock-weather" || d.type === "online-calendar") continue;
      const cell = [...shown.values()].filter((n) => n.cell === d.type && n.id !== `cell:${d.type}`);
      if (!cell.length) continue;
      const value = cell.some((n) => n.kind === "text" && /[\d—]/.test(n.text) && !/[\ue000-\uf8ff]/.test(n.text));
      const icon = DRAWN_ICON.has(d.type) || cell.some((n) => n.kind === "svg" || n.kind === "image" || (n.kind === "text" && /^([\ue000-\uf8ff]|[A-Z$◎])$/.test(n.text)));
      if (!value || !icon) out.push(`${where} ${d.type}: column tile without ${value ? "an icon" : "a value"}`);
    }
  if (vertical && clock)
    for (const type of TIMES) {
      const lines = texts.filter((n) => n.cell === type).map((n) => n.text.trim());
      const twelve = periods.size > 0;
      if (twelve ? height === 40 && !lines.some((line) => periods.has(line)) : !lines.some((line) => /^\d{1,2}:\d\d$/.test(line)))
        out.push(`${where} ${type}: ${twelve ? "the day period not on a line of its own" : "the time not whole on one line"} (${lines.join(" | ")})`);
    }
  return out;
}

test.if(own)(`every widget's text fits its tile and the column shows an icon and a value, at 40, 48 and 80 px (${variant})`, async () => {
  const found: string[] = [];
  if (variant === "live") {
    view.form = "gallery";
    for (const h of HEIGHTS) found.push(...(await problems(false, h)));
    view.form = "dock";
  }
  for (const vertical of [false, true]) for (const h of HEIGHTS) found.push(...(await problems(vertical, h)));
  expect({ errors, found }).toEqual({ errors: [], found: [] });
}, 600_000);
