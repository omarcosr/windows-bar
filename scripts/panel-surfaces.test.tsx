import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { Row, Text, TestRenderer, View, Window, createTestRenderer, store } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * The dock's panel and the settings window's Panels page with its preview, drawn together (in one
 * window here: in the bar each has its own): every page of the four panels opened as the user
 * opens them, each page drawn over the ones before it, with the preview showing another panel; then
 * what each of the two shows and keeps, whatever the other does; and what the page's sliders cost the
 * panels as they move.
 */
// Behind scripts/no-effects.ts: it draws the settings' Panels page.
const own = ownProcess(import.meta.path, { walls: "renderer", moves: true });

const errors: string[] = [];
/** The tips asked for (menu/hover-tip.tsx hoverTipAt), by node id. */
const tips: string[] = [];
/** What reached the player and Action Center (both the test's own here), in order. */
const acted: string[] = [];
/** Whether the main window draws the dock's surface (a test draws it in a window of its own instead), and the preview in a column with no width. */
const shown = store({ dock: true, noRoom: false });

async function load() {
  // The player is the test's: nothing reaches the machine's media sessions.
  const media = await import("../src/services/media");
  mock.module("../src/services/media", () => ({
    ...media,
    useMedia: () => () => {},
    refreshSeekable: () => {},
    seekMedia: async (seconds: number) => (acted.push(`seek ${Math.round(seconds)}`), true),
    mediaControls: { playPause: () => void acted.push("playPause"), next: () => void acted.push("next"), previous: () => void acted.push("previous") },
    openPlayer: () => void acted.push("openPlayer"),
    selectSource: (appId: string) => void acted.push(`player ${appId}`),
  }));
  // Nor the machine's session: a restart or shutdown asked for is only written down.
  const session = await import("../src/services/session");
  mock.module("../src/services/session", () => ({
    ...session,
    restart: (others = false) => (acted.push(`restart ${others}`), "failed" as const),
    shutDown: (others = false) => (acted.push(`shutDown ${others}`), "failed" as const),
    signOut: () => void acted.push("signOut"),
    sleep: () => void acted.push("sleep"),
    lock: () => (acted.push("lock"), false),
  }));
  const hoverTip = await import("../src/menu/hover-tip");
  mock.module("../src/menu/hover-tip", () => ({ ...hoverTip, hoverTipAt: (id: string, _lines: unknown, on: boolean) => void (on && tips.push(id)) }));
  const notifications = await import("../src/services/notifications");
  // Nor the machine's notifications: the demo store's stay.
  notifications.notificationsPoller.acquire = () => () => {};
  const panel = await import("../src/menu/panel");
  const { barTheme } = await import("../src/menu/popup");
  const panels = await import("../src/gallery/Panels");
  const { processorPanel, processorState } = await import("../src/panels/processor");
  const { disksPanel } = await import("../src/panels/disks");
  const { quickPanel } = await import("../src/panels/quick");
  const { quickRuntime } = await import("../src/panels/quick-pages");
  const { homePanel, homeHarness } = await import("../src/panels/home");
  const demo = await import("./panel-demo");
  quickRuntime.live = false;
  homeHarness.dndSource.hold = () => () => {};
  demo.demoSystem();
  demo.demoProcesses();
  demo.demoDisks();
  // No poller of the machine's: what each panel holds while open stays out, the rest is the real panel.
  const specs = { processor: demo.still(processorPanel), disks: demo.still(disksPanel), quick: quickPanel, home: demo.still(homePanel) };
  panels.panelPreviews.processor = () => specs.processor;
  panels.panelPreviews.disks = () => specs.disks;
  panels.panelPreviews.quick = () => specs.quick;
  panels.panelPreviews.home = () => specs.home;
  const { config } = await import("../src/config");
  return { panel, barTheme, panels, processorState, specs, homePanel, homeHarness, config, notifications: notifications.notifications, media: media.media, mediaSeek: media.mediaSeek };
}

let m: Awaited<ReturnType<typeof load>>;
let r: TestRenderer;

beforeAll(async () => {
  if (!own) return;
  m = await load();
  const { panel, panels } = m;
  r = await createTestRenderer(
    () => (
      <Window title="panel surfaces" width={1800} height={1200} theme={m.barTheme()}>
        <Row style={{ gap: 24, align: "start", padding: 12 }}>
          <View style={{ width: 440, shrink: 0 }}>
            {shown.dock ? <panel.PanelSurface /> : null}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <panels.PanelsPage />
          </View>
          {shown.noRoom ? (
            <View style={{ width: 0, alignSelf: "stretch" }}>
              <panels.PanelsPreview />
            </View>
          ) : (
            <panels.PanelsPreview />
          )}
        </Row>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, onError: ({ error, source }) => errors.push(`[${source}] ${error instanceof Error ? error.message : String(error)}`) },
  );
  await settle();
}, 120_000);
afterAll(() => r?.close());

/** Until what a change set off is drawn, and every page movement has ended. */
async function settle() {
  await new Promise((done) => setTimeout(done, 10));
  for (let i = 0; i < 3; i++) await r.advanceMotion(1000);
  await r.waitForIdle();
}

const PANELS = ["processor", "disks", "quick", "home"] as const;
type Id = (typeof PANELS)[number];

/** Every page past the first, as the user reaches it (each path from the first page). */
const WALKS: { id: Id; first: string; paths: string[][] }[] = [
  { id: "processor", first: "main", paths: [["process", "confirm"]] },
  { id: "disks", first: "main", paths: [[]] },
  { id: "quick", first: "main", paths: [["wifi", "forget"], ["bluetooth"], ["sound"], ["power"], ["session", "restart"], ["session", "shutdown"], ["session", "restartOthers"], ["session", "shutdownOthers"]] },
  { id: "home", first: "home", paths: [["calendar"], ["players"], ["output"]] },
  { id: "home", first: "calendar", paths: [["home"]] },
];

test.if(own)("every page of the four panels draws, over the pages before it, beside the settings window's preview", async () => {
  const { panel, panels, processorState } = m;
  processorState.selected = "chrome";
  const failed: { step: string; errors: string[] }[] = [];
  const step = (name: string) => {
    if (errors.length) failed.push({ step: name, errors: errors.splice(0) });
  };
  let other = 0;
  for (const walk of WALKS) {
    for (const path of walk.paths) {
      // The preview on another panel each time (the same panel in one window would repeat its ids).
      do other = (other + 1) % PANELS.length;
      while (PANELS[other] === walk.id);
      panels.panelsPageState.panel = PANELS[other]!;
      await settle();
      panel.previewPanel(m.specs[walk.id], 900, { page: walk.first });
      await settle();
      step(`${walk.id}: ${walk.first}, preview ${PANELS[other]}`);
      expect(panels.panelsPreviewId()).toBe(PANELS[other]!);
      for (const page of path) {
        panel.showPage(page);
        await settle();
        step(`${walk.id}: ${[walk.first, ...path.slice(0, path.indexOf(page) + 1)].join(" > ")}`);
        expect({ page: panel.panelPage(), depth: panel.panelDepth() }).toEqual({ page, depth: path.indexOf(page) + 2 });
      }
    }
  }
  expect(failed).toEqual([]);
}, 120_000);

test.if(own)("each page's own back button: its own node, and its tip goes to it", async () => {
  const { panel, panels, processorState } = m;
  panels.panelsPageState.panel = "home";
  processorState.selected = "chrome";
  panel.previewPanel(m.specs.processor);
  panel.showPage("process");
  panel.showPage("confirm");
  await settle();
  // Their own nodes, not those inside them (ids under theirs).
  const backs = (await r.locator((n) => typeof n.id === "string" && n.id.startsWith("kit-icon:") && !n.id.includes("/"), "kit icon buttons").all()).map((n) => n.id);
  // The program's page waits drawn under the confirmation: two back buttons, one node each.
  expect(backs.length).toBe(2);
  expect(new Set(backs).size).toBe(2);
  const shown = backs.find((id) => id.includes(":confirm:"))!;
  tips.length = 0;
  await r.getById(shown).hover();
  await r.waitForIdle();
  expect(tips).toEqual([shown]);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("back and on at once: a page still fading out beside the next one draws no node twice", async () => {
  const { panel, panels, processorState } = m;
  processorState.selected = "chrome";
  const failed: { step: string; errors: string[] }[] = [];
  for (const walk of WALKS) {
    if (walk.paths.filter((path) => path.length).length < 2) continue;
    // The preview on a panel the dock shows neither now nor next (the same panel in one window would repeat its ids).
    panels.panelsPageState.panel = PANELS.find((id) => id !== walk.id && id !== panel.panelShownId())!;
    await settle();
    for (const from of walk.paths) {
      for (const to of walk.paths) {
        if (from === to || !from.length || !to.length) continue;
        panel.previewPanel(m.specs[walk.id], 900, { page: walk.first });
        for (const page of from) panel.showPage(page);
        await settle();
        // Back to the first page, and on along another path before the page closed has faded out.
        panel.backPage(from.length);
        for (const page of to) panel.showPage(page);
        await new Promise((done) => setTimeout(done, 10));
        await r.advanceMotion(16);
        if (errors.length) failed.push({ step: `${walk.id}: ${[walk.first, ...from].join(" > ")}, back, ${to.join(" > ")}`, errors: errors.splice(0) });
        await settle();
      }
    }
  }
  expect(failed).toEqual([]);
}, 120_000);

/** Quick Settings on its power menu, Restart and Shut down shown. */
async function sessionPage() {
  m.panels.panelsPageState.panel = "home";
  m.panel.previewPanel(m.specs.quick, 900);
  m.panel.showPage("session");
  await settle();
  acted.length = 0;
}

test.if(own)("clicks already on their way to a page just covered act on nothing: no second confirmation over the first", async () => {
  const { panel } = m;
  await sessionPage();
  const centre = async (id: string) => {
    const b = (await r.app.layoutAsync([id]))![id]!;
    return { x: b.x + b.borderWidth / 2, y: b.y + b.borderHeight / 2 };
  };
  // Restart, then Shut down, clicked before the page Restart brings in is drawn (the bar busy with its slide).
  const rows = [await centre("qs-restart"), await centre("qs-shutdown")];
  for (const at of rows) for (const action of ["move", "down", "up"] as const) r.app.debug({ type: "input", action, ...at });
  await settle();
  expect({ page: panel.panelPage(), depth: panel.panelDepth() }).toEqual({ page: "restart", depth: 3 });
  expect(errors).toEqual([]);
  expect(acted).toEqual([]);
}, 60_000);

test.if(own)("keys already on their way to a page just covered act on nothing: no second confirmation over the first", async () => {
  const { panel } = m;
  await sessionPage();
  // Enter on Restart, then Tab and Enter on Shut down, before the page Restart brings in is drawn.
  r.app.focus("qs-restart");
  await r.waitForIdle();
  for (const text of ["Enter", "Tab", "Enter"]) r.app.debug({ type: "input", action: "key", text });
  await settle();
  expect({ page: panel.panelPage(), depth: panel.panelDepth() }).toEqual({ page: "restart", depth: 3 });
  expect(errors).toEqual([]);
  expect(acted).toEqual([]);
}, 60_000);

test.if(own)("the settings preview and the dock's panel each keep their panel, page, look and state", async () => {
  const { panel, panels, processorState } = m;
  // Settings on Home; the CPU & RAM tile opens the processor panel in the dock.
  panels.panelsPageState.panel = "home";
  await settle();
  panel.previewPanel(m.specs.processor);
  processorState.segment = "memory";
  await settle();
  expect({ dock: panel.panelShownId(), preview: panels.panelsPreviewId() }).toEqual({ dock: "processor", preview: "home" });
  expect(await r.getById("pp-seg-cpu").count()).toBe(1);
  expect(await r.getById("hp-customise").count()).toBe(1);
  // The dock's pages and the program picked there are its own: the preview moving to another panel changes neither.
  processorState.selected = "chrome";
  panel.showPage("process");
  await settle();
  panels.panelsPageState.panel = "disks";
  await settle();
  expect({ dock: panel.panelShownId(), page: panel.panelPage(), selected: processorState.selected, segment: processorState.segment, preview: panels.panelsPreviewId() }).toEqual({
    dock: "processor",
    page: "process",
    selected: "chrome",
    segment: "memory",
    preview: "disks",
  });
  expect(await r.getById("pd-customise").count()).toBe(1);
  // Storage in the dock while Settings is on Home: the dock shows storage, the preview Home.
  panels.panelsPageState.panel = "home";
  await settle();
  panel.previewPanel(m.specs.disks);
  await settle();
  expect({ dock: panel.panelShownId(), preview: panels.panelsPreviewId() }).toEqual({ dock: "disks", preview: "home" });
  expect(await r.getById("pd-customise").count()).toBe(1);
  expect(await r.getById("hp-customise").count()).toBe(1);
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("a panel's state (panelStore) and pages are each surface's: the same panel in the dock and in the preview", async () => {
  const { panel, panels } = m;
  // No node ids of its own: the same panel twice in one window.
  const counts = panel.panelStore(() => ({ n: 0, opened: 0 }));
  // In the preview as the disks panel (the settings page shows its panel by id).
  const twice: (typeof m.specs)["disks"] = {
    id: "disks",
    width: 300,
    acquire: () => {
      counts.opened++;
      return () => {};
    },
    View: () => <Text>{`twice ${panel.panelPage()} ${panel.panelDepth()} n=${counts.n} opened=${counts.opened}`}</Text>,
  };
  panels.panelPreviews.disks = () => twice;
  panels.panelsPageState.panel = "disks";
  await settle();
  panel.previewPanel(twice);
  await settle();
  // A click's change, outside any drawing, is the dock's.
  counts.n = 7;
  panel.showPage("more");
  await settle();
  const texts = async () => (await r.locator((n) => typeof n.text === "string" && n.text.startsWith("twice "), "twice").all()).map((n) => n.text).sort();
  // The preview's first page; the dock's first page, drawn under its second, and its second: each page reads its own.
  expect(await texts()).toEqual(["twice main 1 n=0 opened=1", "twice main 1 n=7 opened=1", "twice more 2 n=7 opened=1"]);
  // The preview shown again (another panel, then this one): its acquire counts in its own state; the dock's page and state stay.
  panels.panelsPageState.panel = "home";
  await settle();
  panels.panelsPageState.panel = "disks";
  await settle();
  expect(await texts()).toEqual(["twice main 1 n=0 opened=2", "twice main 1 n=7 opened=1", "twice more 2 n=7 opened=1"]);
  panels.panelPreviews.disks = () => m.specs.disks;
  expect(errors).toEqual([]);
}, 60_000);

test.if(own)("Home's toast list and timeline are each surface's, and the preview acts on no toast or player", async () => {
  const { panel, panels, homePanel, homeHarness, config, notifications, media, mediaSeek } = m;
  const items = ["Mail", "Teams", "Slack", "Chrome", "Notepad"].map((app, i) => ({ id: 2000 + i, app, aumid: app, title: `Message ${i + 1}`, body: "Short text.", at: Date.now() - (i + 1) * 60_000, icon: "" }));
  const track = { appId: "Player", title: "Midnight City", artist: "M83", playing: false, current: true };
  const states: [Record<string, unknown>, Record<string, unknown>][] = [
    [notifications, { status: "ok", items, count: items.length }],
    [media, { active: true, title: track.title, artist: track.artist, album: "", app: track.appId, playing: false, position: 74, duration: 200, sampledAt: Date.now(), art: "", sources: [track] }],
    [mediaSeek, { app: track.appId, title: track.title, enabled: true }],
  ];
  // Put back as they were once it ends: toasts left in Home's list would fill the room the music card frees in the next test.
  const before = states.map(([shared, mine]) => Object.fromEntries(Object.keys(mine).map((key) => [key, shared[key]])));
  for (const [shared, mine] of states) Object.assign(shared, mine);
  const center = homeHarness.actionCenter;
  const real = { ...center };
  // Windows takes its time: the dock's dismissal is still under way while the preview comes and goes.
  center.dismiss = (id: number) => (acted.push(`dismiss ${id}`), new Promise<boolean>(() => {}));
  center.clear = async () => (acted.push("clear"), true);
  center.open = async (id: number) => (acted.push(`open ${id}`), true);
  acted.length = 0;
  // The dock's panel in a window of its own, as the bar's popup; Settings on Home with its preview, holding what the real panel holds.
  shown.dock = false;
  panels.panelPreviews.home = () => homePanel;
  const handle = r.app.openWindow(
    () => (
      <Window title="dock" width={480} height={1100} theme={m.barTheme()}>
        <View style={{ padding: 12, align: "start" }}>
          <panel.PanelSurface />
        </View>
      </Window>
    ),
    { id: "dock-surface" },
  );
  const d = new TestRenderer(handle);
  try {
    await handle.ready;
    /** A window still drawing after its motion has run: the two surfaces' heights pulling at each other. */
    const restless = new Set<string>();
    const both = async () => {
      await new Promise((done) => setTimeout(done, 10));
      for (const [name, w] of [["settings", r], ["dock", d]] as const) {
        for (let i = 0; i < 3; i++) await w.advanceMotion(1000);
        await w.waitForIdle({ timeout: 2000 }).catch(() => restless.add(name));
      }
    };
    const input = (action: "move" | "down" | "up", x: number, y: number) => handle.debug({ type: "input", action, x, y });
    const box = async (id: string) => (await handle.layoutAsync([id]))![id]!;
    panels.panelsPageState.panel = "home";
    panel.previewPanel(homePanel);
    homePanel.onOpened?.();
    await both();
    expect(panels.panelsPreviewId()).toBe("home");
    // A press counts on a list that has been still (the aim guard's real time).
    await new Promise((done) => setTimeout(done, 450));
    // In the dock: the first toast's X, and the timeline dragged from a quarter of its length, held.
    const row = await box("hp-note-2000");
    input("move", row.x + row.borderWidth - 17, row.y + 21);
    input("down", row.x + row.borderWidth - 17, row.y + 21);
    input("up", row.x + row.borderWidth - 17, row.y + 21);
    await both();
    expect(acted).toEqual(["dismiss 2000"]);
    const seek = await box("hp-seek");
    const sx = seek.x + seek.borderWidth / 4;
    const sy = seek.y + seek.borderHeight / 2;
    input("move", sx, sy);
    input("down", sx, sy);
    for (let i = 1; i <= 6; i++) input("move", sx + i * 4, sy);
    await both();
    expect((await d.getById("hp-position").node()).text).not.toBe("1:14");
    // The preview: its own time, and the toast the dock is sending away still in its place.
    expect((await r.getById("hp-position").node()).text).toBe("1:14");
    const [first, second] = await Promise.all([r.getById("hp-note-2000").node(), r.getById("hp-note-2001").node()]);
    expect(second.y - first.y).toBeGreaterThan(40);
    // Settings leaves Home: the preview lets its panel go, and with it nothing of the dock's.
    panels.panelsPageState.panel = "disks";
    await both();
    expect(acted).toEqual(["dismiss 2000"]);
    // The dock's drag goes on to where it is let go.
    input("up", sx + 24, sy);
    await both();
    expect(acted).toEqual(["dismiss 2000", `seek ${Math.round(((seek.borderWidth / 4 + 24) / seek.borderWidth) * 200)}`]);
    expect([...restless]).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    Object.assign(center, real);
    // The dock's Home keeps its list's height by surface (Grow): it draws the stores put back before its window goes, at once, or the next
    // Home on the dock's surface opens at the toasts' height and shrinks, a second move of its panel after settle's motion has run.
    config.panels = { "@look": { animation: "none" } };
    states.forEach(([shared], i) => Object.assign(shared, before[i]));
    await d.waitForIdle();
    config.panels = {};
    handle.close();
    shown.dock = true;
    panels.panelPreviews.home = () => m.specs.home;
    panel.previewPanel(m.specs.processor);
    await settle();
  }
}, 60_000);

test.if(own)("the music card's box closes all the way when the music stops: smoothly after a reopen, at once without motion", async () => {
  const { panel, panels, specs, media, config } = m;
  const play = () => Object.assign(media, { active: true, title: "Midnight City", artist: "M83", album: "", app: "Player", playing: false, position: 74, duration: 200, sampledAt: Date.now(), art: "", sources: [] });
  const stop = () => Object.assign(media, { active: false, title: "", artist: "", app: "", playing: false });
  const height = async () => (await r.getById("hp-music-box").node()).height;
  const open = async () => {
    panel.previewPanel(specs.home);
    specs.home.onOpened?.();
    await settle();
  };
  panels.panelsPageState.panel = "disks";
  try {
    // Opened, then opened again with the card as it was.
    play();
    await open();
    await open();
    const full = await height();
    expect(full).toBeGreaterThan(100);
    stop();
    await new Promise((done) => setTimeout(done, 20));
    await r.advanceMotion(60);
    const midway = await height();
    expect(midway).toBeGreaterThan(0);
    expect(midway).toBeLessThan(full);
    await settle();
    expect(await height()).toBe(0);
    // Closed, it lets the last track go: no card left drawn in the closed box.
    expect(await r.getById("hp-music").count()).toBe(0);
    // Animation "None": no shrink, and the close still ends.
    config.panels = { "@look": { animation: "none" } };
    play();
    await open();
    expect(await height()).toBeGreaterThan(100);
    stop();
    await settle();
    expect(await height()).toBe(0);
    expect(await r.getById("hp-music").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    config.panels = {};
    stop();
    panel.previewPanel(specs.processor);
    await settle();
  }
}, 60_000);

/**
 * Arrow keys on slider `id`, `presses` in a burst: the value shown follows each, while the panels get it
 * a few times. Returns how many times the panels' options were saved before the last value showed,
 * and what that many presses may cost: one save per `every` ms they took, and the first.
 */
async function burst(id: string, key: string, presses: number, last: string, every: number) {
  const { onConfigSaved } = await import("../src/config");
  let saves = 0;
  const off = onConfigSaved(() => saves++);
  try {
    r.app.focus(id);
    await r.waitForIdle();
    const start = performance.now();
    for (let i = 0; i < presses; i++) r.app.debug({ type: "input", action: "key", text: key });
    await r.getByText(last).waitFor({ timeout: 5000 });
    return { saves, allowed: Math.ceil((performance.now() - start) / every) + 1 };
  } finally {
    off();
  }
}

test.if(own)("a slider's value shows at each step, and reaches the panels a few times while it moves and as it ends", async () => {
  const { panels, config } = m;
  const options = await import("../src/panels/options");
  config.panels = {};
  // Not the dock's panel (processor): the same panel twice in one window would repeat its node ids.
  panels.panelsPageState.panel = "disks";
  await settle();
  try {
    // Text size, 100 % to 130 %: each value lays all of the preview's text out anew.
    const text = await burst("pn-range:look:textScale", "ArrowRight", 6, "130%", 400);
    expect(text.saves).toBeLessThanOrEqual(text.allowed);
    // Corners of its own, 14 px to 32 px, one at a time.
    options.updateLook((l) => options.setLook(l, "corners", "custom"));
    await settle();
    const corners = await burst("pn-range:look:radius", "ArrowRight", 18, "32 px", 100);
    expect(corners.saves).toBeLessThanOrEqual(corners.allowed);
    expect(corners.saves).toBeLessThan(18);
    // The last value, exactly, once the keys stop.
    await new Promise((done) => setTimeout(done, 450));
    await settle();
    expect(options.sharedLook()).toMatchObject({ textScale: 130, radius: 32 });
    expect(options.panelLook("disks").radius).toBe(32);
    expect(errors).toEqual([]);
  } finally {
    config.panels = {};
    await settle();
  }
}, 60_000);

test.if(own)("the preview in a column with no width keeps a scale: nothing errs", async () => {
  m.panels.panelsPageState.panel = "disks";
  shown.noRoom = true;
  await settle();
  try {
    expect(errors).toEqual([]);
    expect((await r.getById("pn-preview").node()).width).toBeGreaterThan(0);
  } finally {
    shown.noRoom = false;
    await settle();
  }
}, 60_000);
