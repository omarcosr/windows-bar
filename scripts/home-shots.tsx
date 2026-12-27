/**
 * Screenshot and frame harness for the Home panel (src/panels/home.tsx), as panel-shots.tsx does for
 * the other panels: the panel in a standalone window on the popups' CPU renderer with demo stores
 * only (no media session, no notification read, no Action Center call: the user's music and
 * notifications are never touched or shown), in the dark material and in white pearl. Then frame
 * intervals of a dismiss, a clear all, a page change and a month change, and the longest JS-thread
 * block while the real popup window opens (initPanels).
 *
 *   bun scripts/home-shots.tsx                   shots + measurements
 *   --no-measure                                 shots only
 *   --measure-only                               measurements only
 *   --out <dir>                                  default %EMPRYO_TMP%\home-shots
 *
 * The config lives in a sandbox APPDATA under <out>, so the user's dock config is never read or written.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "home-shots");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });
const measure = !argv.includes("--no-measure");

const { createApp, Window, View } = await import("@tarve/core");
type AppHandle = import("@tarve/core").AppHandle;
const { config } = await import("../src/config");
const { barTheme } = await import("../src/menu/popup");
const panel = await import("../src/menu/panel");
const { homePanel, homeHarness: H } = await import("../src/panels/home");
const { media, mediaSeek } = await import("../src/services/media");
const { notifications } = await import("../src/services/notifications");
const { quiet } = await import("../src/services/quiet");
const { mixer } = await import("../src/services/audio-mixer");
const { status } = await import("../src/services/status");
const { shareCalendar } = await import("../src/services/online-ical");
type PanelSpec = import("../src/menu/panel").PanelSpec;
type NotificationItem = import("../src/services/notifications").NotificationItem;

// ---------- demo pictures ----------

function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(Bun.hash.crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const mix = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v + (b[i]! - v) * t)) as [number, number, number];
const darkCover = png(240, 240, (x, y) => {
  const d = Math.hypot(x - 80, y - 90) / 240;
  return mix(mix([255, 92, 140], [64, 40, 160], Math.min(1, d * 1.6)), [10, 12, 40], y / 400);
});
const lightCover = png(240, 240, (x, y) => mix([255, 246, 196], [255, 214, 120], (x + y) / 480));
const dataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
const photo = join(out, "demo-photo.png");
writeFileSync(photo, png(96, 96, (x, y) => mix([60, 170, 255], [30, 200, 140], (x + y) / 192)));

// ---------- demo stores ----------

const PLAYER = "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic";
function demoMusic(art: Buffer | null, title = "Midnight City", artist = "M83") {
  Object.assign(media, {
    active: true,
    title,
    artist,
    album: "",
    app: PLAYER,
    playing: true,
    position: 74,
    duration: 243,
    sampledAt: Date.now(),
    art: art ? dataUrl(art) : "",
    sources: [
      { appId: PLAYER, title, artist, playing: true, current: true },
      { appId: "Chrome", title: "Lo-fi beats to study to", artist: "Lofi Girl", playing: false, current: false },
    ],
  });
  Object.assign(mediaSeek, { app: PLAYER, title, enabled: true });
}
function noMusic() {
  Object.assign(media, { active: false, title: "", artist: "", app: "", playing: false, position: 0, duration: 0, art: "", sources: [] });
}

const W = "C:\\Windows";
const APPS = [
  { app: "Mail", icon: `${W}\\explorer.exe` },
  { app: "Teams", icon: `${W}\\System32\\mmc.exe` },
  { app: "Notepad", icon: `${W}\\System32\\notepad.exe` },
  { app: "Windows Security", icon: `${W}\\System32\\SecurityHealthSystray.exe` },
  { app: "Calendar", icon: `${W}\\System32\\control.exe` },
];
const TEXTS = [
  ["Ana Souza", "Can we move the design review to 3 pm? I have a conflict at 2."],
  ["Build finished", "windows-bar #482 passed in 3 min 12 s."],
  ["Reminder", "Dentist tomorrow at 9:30."],
  ["Virus & threat protection", "No threats found in the last scan."],
  ["Team daily", "Starts in 15 minutes · Room 4"],
];
function demoItems(n: number, long = false): NotificationItem[] {
  const now = Date.now();
  const ages = [20_000, 4 * 60_000, 38 * 60_000, 2.5 * 3_600_000, 26 * 3_600_000, 3 * 86_400_000, 12 * 86_400_000];
  return Array.from({ length: n }, (_, i) => {
    const a = APPS[i % APPS.length]!;
    const [title, body] = TEXTS[i % TEXTS.length]!;
    return {
      id: 1000 + i,
      app: long && i === 0 ? "A notification sender with a remarkably long application name" : a.app,
      aumid: a.app,
      title: long ? "An extraordinarily long notification title that cannot possibly fit on one line of the panel" : title!,
      body: long
        ? "This body goes on and on: it has far more words than two lines can hold, so the panel must clamp it with an ellipsis instead of growing the row or pushing the time and the close button out of their places."
        : i % 6 === 5
          ? ""
          : body!,
      at: now - (ages[i] ?? ages[ages.length - 1]! + i * 60_000),
      icon: a.icon,
      ...(i === 1 ? { image: photo } : {}),
    };
  });
}
/**
 * A long day's worth, as a real Action Center holds it: most from one chat app (grouped into one
 * row), the rest from a few others, and one from Windows' own Storage settings (no app: its
 * registered icon, or the Windows glyph).
 */
function demoMany(n: number): NotificationItem[] {
  return demoItems(n).map((item, i) => {
    if (i === 2) {
      const { icon: _icon, image: _image, ...rest } = item;
      return { ...rest, app: "Configurações de armazenamento", aumid: "Windows.SystemToast.StorSvc", title: "Pouco espaço em disco", body: "Libere espaço para que o Windows continue funcionando bem." };
    }
    if (i > 3 && i % 4 !== 0) {
      const { image: _image, ...rest } = item;
      return { ...rest, app: "Teams", aumid: "Teams", icon: APPS[1]!.icon, title: `Ana Souza · canal ${1 + (i % 7)}`, body: "Pode revisar o PR antes da daily? Deixei dois comentários." };
    }
    return item;
  });
}
function demoNotes(status: "ok" | "denied" | "unavailable", items: NotificationItem[] = []) {
  Object.assign(notifications, { status, items, count: items.length });
}
// The demo store answers what Action Center would: a dismissed or cleared toast leaves it.
H.actionCenter.dismiss = async (id: number) => {
  const items = notifications.items.filter((item) => item.id !== id);
  Object.assign(notifications, { items, count: items.length });
  return true;
};
H.actionCenter.clear = async () => {
  Object.assign(notifications, { items: [], count: 0 });
  return true;
};
H.actionCenter.open = async () => false;
H.dndSource.hold = () => () => {};

function demoCalendar() {
  const d = new Date();
  const at = (day: number, h: number, m = 0) => new Date(d.getFullYear(), d.getMonth(), day, h, m).getTime();
  const today = d.getDate();
  const ev = (uid: string, title: string, start: number, mins: number, location = "", allDay = false) => ({ uid, title, location, start, end: start + mins * 60_000, allDay });
  shareCalendar("demo", {
    events: [
      ev("1", "Team daily", at(today, 9, 30), 15, "Room 4"),
      ev("2", "Design review", at(today, 15), 60, "Teams"),
      ev("3", "Christmas", at(25, 0), 24 * 60, "", true),
      ev("4", "1:1 with Ana", at(Math.min(28, today + 2), 11), 30),
      ev("5", "Release", at(Math.max(1, today - 5), 17), 60),
    ],
    from: new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime(),
    to: new Date(d.getFullYear(), d.getMonth() + 2, 1).getTime(),
  });
}

/** The Home panel's options as config.json would hold them (sandboxed APPDATA), then its header's text again. */
/** Home's content and the panels' look (`look`), as config.panels keeps them. */
function setHome(stored: (import("../src/panels/options").StoredPanel & { look?: Record<string, unknown> }) | undefined) {
  const { look, ...home } = stored ?? {};
  config.panels = stored ? { home, ...(look ? { "@look": look } : {}) } : {};
  H.tick();
}

function demoQuiet() {
  Object.assign(quiet, { dnd: false, canSetDnd: true, ready: true });
  Object.assign(mixer, {
    outputs: [
      { id: "a", name: "Speakers (Realtek(R) Audio)", headphones: false, active: true },
      { id: "b", name: "Headphones (WH-1000XM4)", headphones: true, active: false },
    ],
    ready: true,
  });
  Object.assign(status, { hasAudio: true, volume: 42, muted: false });
}

/**
 * The panel as the dock opens it, but holding only the demo stores: its clocks' text written, no
 * poller. In the popup its entrance settles it (onOpened); a preview has none, so it starts settled.
 */
const demo = (opens = false, start: "home" | "calendar" = "home"): PanelSpec => ({
  ...homePanel,
  acquire() {
    // A demo name: the account's own never reaches a screenshot.
    Object.assign(H.state, { settled: !opens, start, shown: 20, clearing: false, openGroups: [], menuFor: 0, name: "Ana" });
    H.tick();
    H.samplePosition();
    H.relNow.value = Date.now();
    return () => {};
  },
  onOpened() {
    openedAt = performance.now();
    homePanel.onOpened?.();
  },
});
/** When the last demo opening's entrance settled (performance.now), else -1. */
let openedAt = -1;

// ---------- the window ----------

const { DESK, looksFrom } = await import("./looks");
const { lightMaterial, modeShown } = await import("../src/theme");
const looks = looksFrom(argv);
const app = createApp(
  () => (
    <Window title="Home shots" width={600} height={1000} theme={barTheme()} style={{ background: lightMaterial() ? DESK.white : DESK.dark }}>
      <View style={{ padding: 24, align: "start" }}>
        <panel.PanelSurface />
      </View>
    </Window>
  ),
  { debug: true, renderer: "cpu", maxFps: null, renderAfterHandlers: false, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
await app.ready;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const box = (id: string) => app.layout([id])?.[id];
const move = (x: number, y: number) => app.debug({ type: "input", action: "move", x, y });
const click = (id: string) => {
  const b = box(id);
  if (!b) return false;
  const x = b.x + b.borderWidth / 2;
  const y = b.y + b.borderHeight / 2;
  move(x, y);
  app.debug({ type: "input", action: "down", x, y });
  app.debug({ type: "input", action: "up", x, y });
  return true;
};
const saved: string[] = [];
const shot = async (file: string) => {
  await sleep(800);
  const path = join(out, file);
  await app.capture(path);
  saved.push(path);
};

const guard = setTimeout(() => {
  console.error("home-shots: timed out");
  process.exit(2);
}, 300_000);

// ---------- measurements ----------

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : NaN;
};
const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]! : NaN;
};

/** The longest gap between two turns of the JS event loop while it runs: what held the thread. */
function blockWatch(start: () => number) {
  let last = performance.now();
  let on = true;
  let shownAt = -1;
  const blocks: { at: number; ms: number }[] = [];
  const tick = () => {
    const now = performance.now();
    if (now - last > 4) blocks.push({ at: Math.round(last - start()), ms: +(now - last).toFixed(1) });
    if (shownAt < 0 && panel.panelOpen()) shownAt = Math.round(now - start());
    last = now;
    if (on) setImmediate(tick);
  };
  setImmediate(tick);
  return () => {
    on = false;
    return { blocks, shownAt };
  };
}

/**
 * Frame intervals in `h` while `run` plays, over `ms`; the JS thread's blocks over 4 ms (when, how
 * long) and the longest one during an entrance: from the popup's show until the panel's onOpened,
 * else for `until` ms.
 */
async function frames(h: AppHandle, label: string, ms: number, run: () => unknown, until = ms) {
  openedAt = -1;
  await h.stats({ reset: true });
  const times: number[] = [];
  let on = true;
  const tick = (t: number) => {
    times.push(t);
    if (on) h.requestAnimationFrame(tick);
  };
  h.requestAnimationFrame(tick);
  await sleep(30);
  let start = performance.now();
  const stop = blockWatch(() => start);
  start = performance.now();
  await run();
  await sleep(Math.max(0, ms - (performance.now() - start)));
  const { blocks, shownAt } = stop();
  const opened = openedAt >= 0 ? Math.round(openedAt - start) : -1;
  // An entrance is timed from the popup's show: what blocks before it delays the opening but drops no frame of it.
  const entrance = until < ms && shownAt >= 0;
  const from = entrance ? shownAt : -Infinity;
  const to = entrance ? (opened >= 0 ? opened : shownAt + until) : until;
  const block = Math.max(0, ...blocks.filter((b) => b.at + b.ms > from && b.at < to).map((b) => b.ms));
  on = false;
  const stats = await h.stats();
  const shown = times.filter((t, i) => i === 0 || t - times[i - 1]! >= 2);
  const gaps = shown.slice(1).map((t, i) => t - shown[i]!);
  const row = {
    label,
    frames: shown.length,
    median: +median(gaps).toFixed(2),
    p95: +p95(gaps).toFixed(2),
    max: +Math.max(...gaps).toFixed(2),
    longestJsBlock: +block.toFixed(2),
    shownAt,
    openedAt: opened,
    blocks: blocks.map((b) => `${b.at}:${b.ms}`).join(" "),
    renderMax: +stats.js.render.max.toFixed(2),
    updateMax: +stats.js.update.max.toFixed(2),
    /** The native phases' longest (apply a JS update, layout, paint, present, the whole frame). */
    native: (["apply", "layout", "paint", "present", "frame"] as const).map((k) => `${k}:${(stats.native.phases?.[k]?.max ?? NaN).toFixed(1)}`).join(" "),
    late: shown
      .slice(1)
      .flatMap((t, i) => (t - shown[i]! > 8.4 ? [`${(shown[i]! - start).toFixed(0)}:+${(t - shown[i]!).toFixed(1)}`] : []))
      .join(" "),
  };
  console.log(JSON.stringify(row));
  return row;
}

try {
  const { screens } = await app.screens();
  console.log("scale", screens.map((s) => s.scale).join(","));
  demoQuiet();
  demoCalendar();
  for (const { material, light, tag } of argv.includes("--measure-only") ? [] : looks) {
    config.material = material;
    modeShown.light = light;
    move(2, 2);
    demoMusic(darkCover);
    demoNotes("ok", demoItems(6));
    panel.previewPanel(demo());
    await shot(`home-music-${tag}.png`);
    demoMusic(lightCover, "Here Comes the Sun", "The Beatles");
    await shot(`home-light-cover-${tag}.png`);
    demoMusic(null, "Podcast episode 214: a long conversation about nothing in particular", "A show with a very long name too");
    await shot(`home-no-cover-${tag}.png`);
    noMusic();
    await shot(`home-nomusic-${tag}.png`);
    demoMusic(darkCover);
    demoNotes("ok", demoItems(3, true));
    await shot(`home-long-${tag}.png`);
    noMusic();
    demoNotes("ok", []);
    await shot(`home-empty-${tag}.png`);
    demoNotes("denied");
    await shot(`home-denied-${tag}.png`);
    demoNotes("unavailable");
    await shot(`home-unavailable-${tag}.png`);
    demoMusic(darkCover);
    demoNotes("ok", demoItems(3));
    panel.previewPanel(demo());
    await shot(`home-3-${tag}.png`);
    demoNotes("ok", demoMany(30));
    panel.previewPanel(demo());
    await shot(`home-30-${tag}.png`);
    H.state.openGroups = ["Teams"];
    await shot(`home-30-open-${tag}.png`);
    app.scrollTo("hp-list", { y: 260 });
    await shot(`home-30-scrolled-${tag}.png`);
    demoNotes("ok", demoMany(120));
    panel.previewPanel(demo());
    await shot(`home-120-${tag}.png`);
    panel.showPage("calendar");
    await shot(`home-calendar-${tag}.png`);
    panel.previewPanel(demo());
    panel.showPage("players");
    await shot(`home-players-${tag}.png`);
    panel.previewPanel(demo());
    panel.showPage("output");
    await shot(`home-output-${tag}.png`);

    // The user's options (panels/options.ts), changed while the panel shows: unusual setups.
    demoMusic(darkCover);
    demoNotes("ok", demoMany(30));
    panel.previewPanel(demo());
    H.state.menuFor = 1001;
    await shot(`home-opt-menu-${tag}.png`);
    H.state.menuFor = 0;
    setHome({
      lists: { blocks: { order: ["clock", "notifications", "greeting", "date", "music", "calendar"], hidden: ["greeting", "date", "music", "calendar"] } },
      values: { grouping: false, lines: 1, pictures: false, maxItems: 3, dndSwitch: false, mutedApps: ["Teams"] },
      look: { width: "compact", density: "compact", textScale: 115 },
    });
    await shot(`home-opt-minimal-${tag}.png`);
    setHome({
      lists: { blocks: { order: ["date", "notifications", "music", "calendar", "greeting", "clock"], hidden: ["greeting", "clock"] }, music: { hidden: ["timeline", "output"] } },
      values: { coverTint: false, firstDay: "sunday", lines: 3 },
      look: { width: "wide", density: "spacious", corners: "custom", radius: 4, accent: "custom", accentColor: "#e3008c", material: "solid" },
    });
    await shot(`home-opt-reordered-${tag}.png`);
    setHome({
      lists: { blocks: { order: ["greeting", "music", "clock", "date", "notifications", "calendar"], hidden: ["clock", "date", "notifications", "calendar"] }, music: { hidden: ["player"] } },
      values: { greetingName: "custom", customName: "Ana Lúcia" },
      look: { textScale: 130, animation: "none" },
    });
    await shot(`home-opt-music-only-${tag}.png`);
    setHome({
      lists: { blocks: { order: ["calendar", "clock", "greeting", "date", "music", "notifications"], hidden: ["date", "music", "notifications"] } },
      values: { seconds: "on", hours: "h12", firstDay: "monday", greetingName: "none" },
    });
    await shot(`home-opt-calendar-first-${tag}.png`);
    setHome(undefined);
    await shot(`home-opt-default-${tag}.png`);
  }

  if (measure) {
    config.material = "default";
    modeShown.light = false;
    demoMusic(darkCover);
    demoNotes("ok", demoMany(30));
    panel.previewPanel(demo());
    await sleep(1000);
    const rows: unknown[] = [];
    rows.push(
      await frames(app, "wheel scroll (8 notches)", 900, async () => {
        const list = box("hp-list");
        if (!list) return;
        const x = list.x + 120;
        const y = list.y + 80;
        move(x, y);
        const before = box("hp-list")?.scrollY ?? NaN;
        for (let i = 0; i < 8; i++) {
          app.debug({ type: "input", action: "wheel", x, y, deltaY: 60 });
          await sleep(35);
        }
        await sleep(400);
        console.log("wheel moved the list by", ((box("hp-list")?.scrollY ?? NaN) - before).toFixed(0), "px");
        app.scrollTo("hp-list", { y: 0 });
      }),
    );
    await sleep(600);
    rows.push(await frames(app, "baseline: nothing moving", 500, () => {}));
    rows.push(
      await frames(app, "dismiss (X button)", 800, () => {
        const row = box("hp-note-1002");
        if (!row) return;
        const x = row.x + row.borderWidth - 17;
        const y = row.y + 21;
        move(x, y);
        app.debug({ type: "input", action: "down", x, y });
        app.debug({ type: "input", action: "up", x, y });
      }),
    );
    console.log("toasts after the X:", notifications.count);
    rows.push(
      await frames(app, "swipe dismiss", 900, async () => {
        const row = box("hp-note-1003");
        if (!row) return;
        const y = row.y + row.borderHeight / 2;
        const x0 = row.x + 60;
        move(x0, y);
        app.debug({ type: "input", action: "down", x: x0, y });
        for (let i = 1; i <= 30; i++) {
          await sleep(6);
          move(x0 + i * 8, y);
        }
        app.debug({ type: "input", action: "up", x: x0 + 240, y });
      }),
    );
    await sleep(600);
    rows.push(await frames(app, "page forward (calendar)", 600, () => panel.showPage("calendar")));
    rows.push(await frames(app, "month change", 500, () => click("hp-month-next")));
    rows.push(await frames(app, "page back", 600, () => panel.backPage()));
    await sleep(400);
    rows.push(await frames(app, "clear all (stagger)", 1100, () => click("hp-clear")));
    // The real popup window: its entrance with the demo stores, on Home and on the calendar (the first opening reads icons and the cover).
    app.hide();
    demoNotes("ok", demoItems(40));
    const popup = await panel.initPanels(app);
    for (const start of ["home", "calendar"] as const) {
      const prefix = start === "home" ? "open" : "calendar open";
      for (let i = 0; i < 6; i++) {
        rows.push(await frames(popup, `${prefix} #${i + 1}`, 900, () => panel.openPanel(demo(true, start), "", { page: start }), 420));
        rows.push(await frames(popup, `close #${i + 1}`, 250, () => panel.closePanel()));
        await sleep(400);
      }
    }
    // For comparison, what the popup's own entrance and exit hold the thread for: the processor panel, without its pollers.
    const { processorPanel } = await import("../src/panels/processor");
    for (let i = 0; i < 6; i++) {
      rows.push(await frames(popup, `processor open #${i + 1}`, 900, () => panel.openPanel({ ...processorPanel, acquire: undefined }, ""), 420));
      rows.push(await frames(popup, `processor close #${i + 1}`, 250, () => panel.closePanel()));
      await sleep(400);
    }
    const entrance = (prefix: string) => {
      const blocks = (rows as { label: string; longestJsBlock: number }[]).filter((r) => r.label.startsWith(prefix)).map((r) => r.longestJsBlock);
      return { median: median(blocks), max: Math.max(...blocks), all: blocks.join(" ") };
    };
    console.log(JSON.stringify({ entranceBlock: { home: entrance("open #"), calendar: entrance("calendar open #"), processor: entrance("processor open #") } }));
  }
} catch (error) {
  console.error(error);
  process.exit(1);
}
clearTimeout(guard);
console.log(saved.join("\n"));
app.close();
process.exit(0);
