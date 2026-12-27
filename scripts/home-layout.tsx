/**
 * Home's layout under the user's options, asserted on laid-out sizes: every on/off combination of
 * its blocks in several orders, 1 and 31 toasts (short and long text, grouped and not), the default
 * and the smallest maximum height. Each case draws the panel twice, as a reopening does (Tarve keeps
 * the native nodes of the same ids: nothing may depend on a size event the first drawing had), the
 * last cases through the real popup over a preview, as Settings shows one. Demo stores only: no
 * poller runs and no real notification is read or touched.
 *
 *   bun scripts/home-layout.tsx [--quick]
 *
 * Prints each failing case and exits 1 if any.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const out = join(process.env.EMPRYO_TMP ?? tmpdir(), "home-layout");
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });
const quick = process.argv.includes("--quick");

const { createApp, Window, View } = await import("@tarve/core");
type AppHandle = import("@tarve/core").AppHandle;
type LayoutBox = NonNullable<ReturnType<AppHandle["layout"]>>[string];
const { config, configDir } = await import("../src/config");
if (!configDir.toLowerCase().startsWith(process.env.APPDATA.toLowerCase())) throw new Error(`config outside the sandbox: ${configDir}`);
const { barTheme } = await import("../src/menu/popup");
const panel = await import("../src/menu/panel");
const { homePanel, homeHarness: H } = await import("../src/panels/home");
const { notifications } = await import("../src/services/notifications");
const { media, mediaSeek } = await import("../src/services/media");
const { quiet } = await import("../src/services/quiet");
const { LOOK_KEY, visibleIds } = await import("../src/panels/options");
type PanelSpec = import("../src/menu/panel").PanelSpec;
type StoredPanels = import("../src/panels/options").StoredPanels;
type NotificationItem = import("../src/services/notifications").NotificationItem;

// ---------- demo stores ----------

const PLAYER = "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic";
Object.assign(media, {
  active: true,
  title: "Midnight City",
  artist: "M83",
  album: "",
  app: PLAYER,
  playing: true,
  position: 74,
  duration: 243,
  sampledAt: Date.now(),
  art: "",
  sources: [{ appId: PLAYER, title: "Midnight City", artist: "M83", playing: true, current: true }],
});
Object.assign(mediaSeek, { app: PLAYER, title: "Midnight City", enabled: true });
Object.assign(quiet, { dnd: false, canSetDnd: true, ready: true, checked: true });
// What the panel would ask of Action Center answers here, and changes nothing.
H.actionCenter.dismiss = async () => false;
H.actionCenter.clear = async () => false;
H.actionCenter.open = async () => false;
H.dndSource.hold = () => () => {};

const APPS = ["Mail", "Teams", "Notepad", "Windows Security", "Calendar", "Chrome", "Slack"];
const LONG_TITLE = "An extraordinarily long notification title that cannot possibly fit on one line of the panel";
const LONG_BODY = "This body goes on and on: it has far more words than two lines can hold, so the panel must clamp it instead of growing the row.";
function toasts(n: number, long: boolean): NotificationItem[] {
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => ({
    id: 1000 + i,
    app: APPS[i % APPS.length]!,
    aumid: APPS[i % APPS.length]!,
    title: long ? LONG_TITLE : `Message ${i + 1}`,
    body: long ? LONG_BODY : "Short text.",
    at: now - (i + 1) * 60_000,
    icon: "",
  }));
}

/**
 * The panel on the demo stores, taken and settled as the real one is: Settings' preview takes it and
 * settles it at once (gallery/Panels.tsx); the dock's opening keeps what the preview took
 * (menu/panel-life.ts) and settles it when its entrance is over.
 */
let openedAt = -1;
const demo: PanelSpec = {
  ...homePanel,
  acquire() {
    Object.assign(H.state, { settled: false, start: "home", shown: 20, clearing: false, openGroups: [], menuFor: 0, name: "Ana" });
    H.tick();
    H.samplePosition();
    H.relNow.value = Date.now();
    return () => {};
  },
  onOpened() {
    openedAt = performance.now();
    homePanel.onOpened?.();
  },
};
const preview = () => {
  panel.previewPanel(demo, 900);
  demo.onOpened?.();
};

// ---------- the cases ----------

const BLOCKS = ["greeting", "clock", "date", "music", "notifications", "calendar"] as const;
type Block = (typeof BLOCKS)[number];
const ORDERS: Block[][] = [
  ["greeting", "clock", "date", "music", "notifications", "calendar"],
  ["calendar", "notifications", "music", "date", "clock", "greeting"],
  ["notifications", "greeting", "music", "calendar", "clock", "date"],
  ["date", "music", "greeting", "notifications", "clock", "calendar"],
];
interface Scenario {
  n: number;
  long: boolean;
  maxHeight: number;
  grouping: boolean;
}
const SCENARIOS: Scenario[] = [
  { n: 1, long: false, maxHeight: 0, grouping: true },
  { n: 31, long: true, maxHeight: 0, grouping: true },
  { n: 31, long: false, maxHeight: 320, grouping: false },
  { n: 1, long: true, maxHeight: 320, grouping: true },
  { n: 31, long: false, maxHeight: 0, grouping: true },
];
interface Case {
  mask: number;
  order: Block[];
  scenario: Scenario;
  popup: boolean;
}
const shownOf = (mask: number, order: Block[]) => order.filter((id) => mask & (1 << BLOCKS.indexOf(id)));
const cases: Case[] = [];
for (let mask = 0; mask < 64; mask++) for (const scenario of SCENARIOS) cases.push({ mask, order: ORDERS[0]!, scenario, popup: false });
for (const [o, order] of ORDERS.slice(1).entries()) for (let mask = 0; mask < 64; mask++) cases.push({ mask, order, scenario: SCENARIOS[(mask + o) % SCENARIOS.length]!, popup: false });
// Through the popup: greeting, music, notifications and the calendar on and off, the clock and the date on.
const bit = (id: Block) => 1 << BLOCKS.indexOf(id);
for (let m = 0; m < 16; m++) {
  const mask = bit("clock") | bit("date") | (m & 1 ? bit("greeting") : 0) | (m & 2 ? bit("music") : 0) | (m & 4 ? bit("notifications") : 0) | (m & 8 ? bit("calendar") : 0);
  for (const scenario of [SCENARIOS[1]!, SCENARIOS[2]!, SCENARIOS[4]!]) cases.push({ mask, order: ORDERS[0]!, scenario, popup: true });
}

function stored(c: Case): StoredPanels {
  return {
    home: {
      lists: { blocks: { order: [...c.order], hidden: c.order.filter((id) => !(c.mask & bit(id))) } },
      values: { grouping: c.scenario.grouping },
    },
    [LOOK_KEY]: c.scenario.maxHeight ? { maxHeight: c.scenario.maxHeight } : {},
  };
}

// ---------- the window ----------

const app = createApp(
  () => (
    <Window title="Home layout" width={600} height={1000} theme={barTheme()}>
      <View style={{ padding: 24, align: "start" }}>
        <panel.PanelSurface />
      </View>
    </Window>
  ),
  { debug: true, renderer: "cpu", maxFps: null, renderAfterHandlers: false, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
await app.ready;
const popup = await panel.initPanels(app);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frames = (h: AppHandle, n: number) =>
  new Promise<void>((resolve) => {
    let left = n;
    const tick = () => (--left <= 0 ? resolve() : h.requestAnimationFrame(tick));
    h.requestAnimationFrame(tick);
  });
/** The boxes once nothing moves (a height easing, a page coming in): the same twice in a row, within 3 s. */
async function settled(h: AppHandle) {
  let last = "";
  const until = performance.now() + 3000;
  for (;;) {
    await frames(h, 3);
    await sleep(30);
    const boxes = (await h.layoutAsync(IDS)) ?? {};
    const now = JSON.stringify(boxes);
    if (now === last || performance.now() > until) return boxes;
    last = now;
  }
}

const IDS = ["pn-frame", "hp-customise", "hp-block-greeting", "hp-block-clock", "hp-block-date", "hp-date", "hp-music-box", "hp-music", "hp-play", "hp-block-notifications", "hp-clear", "hp-list-box", "hp-list", "hp-note-1000", "hp-block-calendar", "hp-month-next"];
/** The box each shown block is drawn in, top to bottom. */
const blockBox: Record<Block, string> = {
  greeting: "hp-block-greeting",
  clock: "hp-block-clock",
  date: "hp-block-date",
  music: "hp-music-box",
  notifications: "hp-block-notifications",
  calendar: "hp-block-calendar",
};
/** Under a block's box, what must be in reach for it to be usable. */
const controls: Record<Block, (shown: Block[]) => string[]> = {
  greeting: () => [],
  clock: () => [],
  date: (shown) => (shown.includes("calendar") ? [] : ["hp-date"]),
  music: () => ["hp-music", "hp-play"],
  notifications: () => ["hp-clear", "hp-list", "hp-note-1000"],
  calendar: () => ["hp-month-next"],
};
const LIST_MIN = 150;

function check(c: Case, boxes: Record<string, LayoutBox>): string[] {
  const shown = c.mask ? shownOf(c.mask, c.order) : (visibleIds("home", "blocks") as Block[]);
  const problems: string[] = [];
  const has = (id: string) => {
    const b = boxes[id];
    return !!b && b.borderHeight > 0.5 && b.borderWidth > 0.5;
  };
  if (!has("hp-customise")) problems.push("Customise button not drawn");
  for (const block of BLOCKS) {
    const id = blockBox[block];
    if (!shown.includes(block)) {
      if (boxes[id]) problems.push(`${block} off but drawn`);
      continue;
    }
    if (!has(id)) problems.push(`${block} on but ${id} is ${boxes[id] ? `${boxes[id]!.borderHeight.toFixed(0)} px tall` : "missing"}`);
    for (const control of controls[block](shown)) if (!has(control)) problems.push(`${block}: ${control} ${boxes[control] ? `${boxes[control]!.borderHeight.toFixed(0)} px tall` : "missing"}`);
  }
  // In the order the user set.
  const ys = shown.map((block) => boxes[blockBox[block]]?.y ?? NaN);
  if (ys.some((y, i) => i > 0 && !(y > ys[i - 1]!))) problems.push(`blocks out of order: ${shown.map((b, i) => `${b}@${ys[i]?.toFixed(0)}`).join(" ")}`);
  // A box that follows its content clips none of it.
  const music = boxes["hp-music"];
  const musicBox = boxes["hp-music-box"];
  if (music && musicBox && musicBox.borderHeight + 0.5 < music.borderHeight) problems.push(`music card clipped: box ${musicBox.borderHeight.toFixed(0)} < card ${music.borderHeight.toFixed(0)}`);
  const list = boxes["hp-list"];
  const listBox = boxes["hp-list-box"];
  if (shown.includes("notifications") && list && listBox) {
    if (listBox.borderHeight + 0.5 < list.borderHeight) problems.push(`list clipped: box ${listBox.borderHeight.toFixed(0)} < list ${list.borderHeight.toFixed(0)}`);
    const content = list.borderHeight + (list.scrollMaxY ?? 0);
    if (list.borderHeight + 0.5 < Math.min(content, LIST_MIN)) problems.push(`list too short: ${list.borderHeight.toFixed(0)} of ${content.toFixed(0)}`);
    const row = boxes["hp-note-1000"];
    if (row && (row.y < list.y - 0.5 || row.y + row.borderHeight > list.y + list.borderHeight + 0.5)) problems.push("the first toast is not inside the list's view");
  }
  // The panel within its maximum height, every block in it when it fits.
  const frame = boxes["pn-frame"];
  if (!frame) problems.push("no panel frame");
  else if (c.scenario.maxHeight && frame.borderHeight > c.scenario.maxHeight + 0.5) problems.push(`panel ${frame.borderHeight.toFixed(0)} px over its maximum ${c.scenario.maxHeight}`);
  else if (!c.scenario.maxHeight)
    for (const block of shown) {
      const b = boxes[blockBox[block]];
      if (b && b.y + b.borderHeight > frame.y + frame.borderHeight + 0.5) problems.push(`${block} below the panel's bottom`);
    }
  return problems;
}

/** The music stops in `h`'s panel, its card at `boxes`: what goes wrong with its box's close; the music then plays again. */
async function musicStops(h: AppHandle, boxes: Record<string, LayoutBox>): Promise<string[]> {
  const problems: string[] = [];
  const full = boxes["hp-music-box"]?.borderHeight ?? 0;
  Object.assign(media, { active: false, title: "" });
  await sleep(70);
  const midway = (await h.layoutAsync(["hp-music-box"]))?.["hp-music-box"]?.borderHeight ?? -1;
  if (!(midway > 0.5 && midway < full - 0.5)) problems.push(`music card's box did not shrink smoothly: ${midway.toFixed(0)} px of ${full.toFixed(0)} after 70 ms`);
  const end = await settled(h);
  if ((end["hp-music-box"]?.borderHeight ?? 0) > 0.5) problems.push(`music card's box not closed: ${end["hp-music-box"]!.borderHeight.toFixed(0)} px`);
  if (end["hp-music"]) problems.push("the last track still drawn in the closed box");
  Object.assign(media, { active: true, title: "Midnight City", sampledAt: Date.now() });
  return problems;
}

const describe = (c: Case) =>
  `${c.popup ? "popup" : "preview"} [${(c.mask ? shownOf(c.mask, c.order) : ["(none: min)"]).join(",")}] ${c.scenario.n} toast(s)${c.scenario.long ? " long" : ""}${c.scenario.grouping ? "" : " ungrouped"}${c.scenario.maxHeight ? ` max ${c.scenario.maxHeight}` : ""}`;

const guard = setTimeout(() => {
  console.error("home-layout: timed out");
  process.exit(2);
}, 900_000);

let failed = 0;
const only = process.argv.indexOf("--case");
const run = only >= 0 ? [cases[Number(process.argv[only + 1])]!] : quick ? cases.filter((_, i) => i % 7 === 0) : cases;
const started = performance.now();
try {
  for (const c of run) {
    config.panels = stored(c);
    H.tick();
    const items = toasts(c.scenario.n, c.scenario.long);
    Object.assign(notifications, { status: "ok", items, count: items.length });
    // Drawn once, then again as a reopening: the second drawing is the one checked.
    preview();
    await settled(app);
    let h: AppHandle = app;
    if (c.popup) {
      openedAt = -1;
      await panel.openPanel(demo, "", { page: "home" });
      const until = performance.now() + 3000;
      while (openedAt < 0 && performance.now() < until) await sleep(20);
      h = popup;
    } else preview();
    const boxes = await settled(h);
    const problems = check(c, boxes);
    // Reopened over what the preview drew, the music stops: its box shrinks, closes and lets the card go.
    if (c.popup && c.mask & bit("music")) problems.push(...(await musicStops(h, boxes)));
    if (problems.length) {
      failed++;
      console.log(`FAIL #${cases.indexOf(c)} ${describe(c)}\n  ${problems.join("\n  ")}`);
    }
    if (only >= 0) {
      console.log(JSON.stringify(Object.fromEntries(Object.entries(boxes).map(([id, b]) => [id, `y${b.y.toFixed(0)} h${b.borderHeight.toFixed(0)}`]))));
      await h.capture(join(out, "case.png"));
      console.log(join(out, "case.png"));
    }
    if (c.popup) {
      await panel.closePanel();
      await sleep(250);
    }
  }
} catch (error) {
  console.error(error);
  process.exit(1);
}
clearTimeout(guard);
console.log(`${run.length - failed} of ${run.length} cases pass (${((performance.now() - started) / 1000).toFixed(0)} s)`);
app.close();
process.exit(failed ? 1 : 0);
