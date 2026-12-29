import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { Pressable as TarvePressable, Text, View, Window, createTestRenderer, type TestRenderer } from "@tarve/core";
import type { PanelSpec } from "../src/menu/panel";
import { ownProcess } from "./own-process";
import { LEFT, acted, answer, assistive, bridge, coverPage, errors, loadPanels, panelWalks, type PanelWalk } from "./panel-harness";

/**
 * The four panels' pages, each left (closed, or covered by the next) while input is still on its way
 * to it, as when the bar is busy with the slide: every press, key and text aimed at its controls
 * before it was drawn inert acts on nothing. Every service the panels reach is the test's own here:
 * nothing restarts, sleeps, locks, joins a network or changes a volume or a track.
 */
const own = ownProcess(import.meta.path);

const load = () => loadPanels();

let m: Awaited<ReturnType<typeof load>>;
let r: TestRenderer;

beforeAll(async () => {
  if (!own) return;
  m = await load();
  WALKS = panelWalks(m.quick);
  r = await createTestRenderer(
    () => (
      <Window title="page gate" width={520} height={1100} theme={m.barTheme()}>
        <View style={{ width: 440, padding: 12 }}>
          <m.panel.PanelSurface />
        </View>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, bridge, onError: ({ error, source }) => errors.push(`[${source}] ${error instanceof Error ? error.message : String(error)}`) },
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

type Id = PanelWalk["id"];
type Point = { x: number; y: number };

const coverable = (spec: PanelSpec) => coverPage(m.panel, spec);

/** Every page of the four panels as the user reaches it (a path from its first page), with what it shows set up. */
let WALKS: PanelWalk[] = [];

/** A node's id without its surface's opening (panel.tsx openedId): the same node in every opening. */
const unopened = (id: string) => id.replace(/^pn-frame-\d+-/, "pn-frame-");

/** The surface's nodes as the user sees them (their ids and texts), its page and depth, and what reached a service. */
async function state() {
  const nodes = (await r.inspect()).nodes.map((n) => `${unopened(n.id)} ${JSON.stringify(n.text)}`);
  return { page: m.panel.panelPage(), depth: m.panel.panelDepth(), nodes, acted: [...acted], errors: [...errors] };
}

type Targets = { points: Point[]; pressables: string[]; nodes: string[] };

/**
 * What a user can press, touch or type into (by where it is) and what assistive technology can act on
 * (by id, but those of `skip`, without their opening): every control drawn, the page's and those of the pages under it.
 */
async function controls(skip = new Set<string>()): Promise<Targets> {
  const nodes = (await r.inspect()).nodes;
  const points = new Map<string, Point>();
  for (const n of nodes) {
    if ((n.kind !== "pressable" && n.kind !== "input") || !n.width || !n.height || n.y + n.height / 2 >= 1100) continue;
    points.set(`${Math.round(n.x + n.width / 2)},${Math.round(n.y + n.height / 2)}`, { x: n.x + n.width / 2, y: n.y + n.height / 2 });
  }
  const ids = nodes.filter((n) => !skip.has(unopened(n.id)));
  return { points: [...points.values()], pressables: ids.filter((n) => n.kind === "pressable").map((n) => n.id), nodes: ids.map((n) => n.id) };
}

const send = (input: Record<string, unknown>) => r.app.debug({ type: "input", ...input } as Parameters<typeof r.app.debug>[0]);

/**
 * Sent before the page change is drawn (all of it reaches the controls as they were): a click, a
 * touch and a right click on each control, the keyboard going through them all, each activated,
 * stepped and typed into, and assistive technology's Invoke on each control and a slider's steps on
 * every node. Then the pointer leaves.
 */
function input(t: Targets) {
  for (const at of t.points) {
    send({ action: "move", ...at });
    send({ action: "down", ...at });
    send({ action: "up", ...at });
    send({ action: "down", ...at, pointerType: "touch" });
    send({ action: "up", ...at, pointerType: "touch" });
    send({ action: "down", ...at, button: 2 });
    send({ action: "up", ...at, button: 2 });
  }
  for (let i = 0; i < t.points.length + 4; i++) {
    send({ action: "key", text: "Tab" });
    for (const text of ["Enter", "Space", "ArrowRight"]) send({ action: "key", text });
    send({ action: "text", text: "x" });
  }
  for (const id of t.pressables) assistive({ type: "click", id });
  for (const id of t.nodes) for (const action of ["increment", "decrement", "setValue"] as const) assistive({ type: "accessibleAction", id, node: id, action, value: action === "setValue" ? 50 : undefined });
  send({ action: "move", x: 515, y: 1095 });
}

/** Page `walk` reached, then left (`back` closes it, `cover` opens another over it); unless `quiet`, with all of `input` aimed at its controls as it goes. */
async function leave(walk: (typeof WALKS)[number], depth: number, how: "back" | "cover", quiet = false) {
  const reach = async (depth: number) => {
    m.panel.previewPanel(coverable(m.specs[walk.id]), 1100, { page: walk.first });
    // The last opening's pages go first: the Wi-Fi page's going resets what is picked.
    await settle();
    walk.setup?.();
    for (const page of walk.path.slice(0, depth)) m.panel.showPage(page);
    await settle();
  };
  // Assistive technology reaches a node by id, the pointer only the top page: the page a back shows again is the user's again, its nodes are left out.
  const under = new Set<string>();
  if (how === "back" && !quiet) {
    await reach(depth - 1);
    for (const n of (await r.inspect()).nodes) under.add(unopened(n.id));
  }
  await reach(depth);
  acted.length = 0;
  errors.length = 0;
  const targets = quiet ? undefined : await controls(under);
  if (how === "back") m.panel.backPage();
  else m.panel.showPage(LEFT);
  if (targets) input(targets);
  else send({ action: "move", x: 515, y: 1095 });
  await settle();
  return { left: await state(), points: targets?.points ?? [] };
}

test.if(own)("the kit and the panels draw only page-held controls, never Tarve's own", () => {
  const files = ["src/menu/panel-kit.tsx", ...readdirSync("src/panels").filter((f) => f.endsWith(".tsx")).map((f) => `src/panels/${f}`)];
  const raw = files.flatMap((file) => {
    const imports = [...readFileSync(file, "utf8").matchAll(/import\s*\{([^}]*)\}\s*from\s*"@tarve\/core"/g)].flatMap((m) => m[1]!.split(",").map((name) => name.trim()));
    return imports.filter((name) => ["Pressable", "View", "Input"].includes(name)).map((name) => `${file}: ${name}`);
  });
  expect(raw).toEqual([]);
});

test.if(own)("input sent to a page before its change is drawn reaches its controls: Tarve's own act on it, page-held ones do not", async () => {
  const probe: PanelSpec = {
    id: "disks",
    width: 300,
    View: () =>
      m.panel.panelPage() === "main" ? (
        <>
          <TarvePressable id="probe-raw" onClick={() => void acted.push("raw")} style={{ height: 40 }}>
            <Text>raw</Text>
          </TarvePressable>
          <m.Pressable id="probe-held" onClick={() => void acted.push("held")} style={{ height: 40 }}>
            <Text>held</Text>
          </m.Pressable>
        </>
      ) : (
        <Text>left</Text>
      ),
  };
  m.panel.previewPanel(probe, 1100);
  await settle();
  const targets = await controls();
  acted.length = 0;
  m.panel.showPage(LEFT);
  input(targets);
  await settle();
  expect(acted.includes("raw")).toBe(true);
  expect(acted.includes("held")).toBe(false);
  // Assistive technology alone: its Invoke reaches both.
  m.panel.previewPanel(probe, 1100);
  await settle();
  acted.length = 0;
  m.panel.showPage(LEFT);
  assistive({ type: "click", id: "probe-raw" });
  assistive({ type: "click", id: "probe-held" });
  await settle();
  expect(acted).toEqual(["raw"]);
});

test.if(own)("no control of any page of the four panels acts on what reaches it once the page was left, closed or covered", async () => {
  const failed: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let pressed = 0;
  for (const walk of WALKS) {
    for (let depth = 0; depth <= walk.path.length; depth++) {
      const page = [walk.first, ...walk.path.slice(0, depth)].join(" > ");
      for (const how of depth ? (["back", "cover"] as const) : (["cover"] as const)) {
        const name = `${walk.id}: ${page}${walk.setup ? " (set up)" : ""}, ${how}`;
        if (seen.has(name)) continue;
        seen.add(name);
        // The same change with no input, then with it: they must leave the same.
        const quiet = await leave(walk, depth, how, true);
        const busy = await leave(walk, depth, how).catch((error: Error) => error);
        if (busy instanceof Error) {
          failed.push({ name, error: busy.message, acted: [...acted] });
          continue;
        }
        pressed += busy.points.length;
        if (JSON.stringify(busy.left) !== JSON.stringify(quiet.left)) {
          const only = (a: string[], b: string[]) => a.filter((n) => !b.includes(n));
          failed.push({ name, page: [quiet.left.page, busy.left.page], depth: [quiet.left.depth, busy.left.depth], acted: busy.left.acted, errors: busy.left.errors, shown: only(busy.left.nodes, quiet.left.nodes), gone: only(quiet.left.nodes, busy.left.nodes) });
        }
      }
    }
  }
  expect(failed).toEqual([]);
  expect(seen.size).toBeGreaterThan(30);
  expect(pressed).toBeGreaterThan(300);
}, 170_000);

test.if(own)("a drag begun before its page was covered stops there and ends cancelled; back on the page the control works", async () => {
  const { status } = await import("../src/services/status");
  m.panel.previewPanel(coverable(m.specs.quick), 1100);
  await settle();
  const b = (await r.app.layoutAsync(["qs-volume/c"]))!["qs-volume/c"]!;
  const y = b.y + b.borderHeight / 2;
  const x = (f: number) => b.x + 20 + f * (b.borderWidth - 40);
  acted.length = 0;
  send({ action: "move", x: x(0.2), y });
  send({ action: "down", x: x(0.2), y });
  for (let i = 1; i <= 4; i++) send({ action: "move", x: x(0.2 + i * 0.05), y });
  await settle();
  expect(acted.length).toBeGreaterThan(2);
  // Covered while the button is still down: the drag goes on over the page that came, then ends.
  m.panel.showPage(LEFT);
  await settle();
  acted.length = 0;
  for (let i = 1; i <= 4; i++) send({ action: "move", x: x(0.4 + i * 0.05), y });
  send({ action: "up", x: x(0.6), y });
  await settle();
  expect(acted).toEqual([]);
  // Back: a press there sets the volume again, and the slider follows a volume set elsewhere.
  m.panel.backPage();
  status.volume = 42;
  await settle();
  send({ action: "move", x: x(0.9), y });
  send({ action: "down", x: x(0.9), y });
  send({ action: "up", x: x(0.9), y });
  await settle();
  expect(acted).toEqual(["changeVolume(90)"]);
  expect(errors).toEqual([]);
});

test.if(own)("a seek dragged on Home's music card when a page covers it ends cancelled: no seek, the time shown is the track's again", async () => {
  m.panel.previewPanel(coverable(m.specs.home), 1100, { page: "home" });
  await settle();
  const shownTime = async () => (await r.getById("hp-position").node()).text;
  const before = await shownTime();
  const b = (await r.app.layoutAsync(["hp-seek/c"]))!["hp-seek/c"]!;
  const y = b.y + b.borderHeight / 2;
  const x = (f: number) => b.x + f * b.borderWidth;
  acted.length = 0;
  send({ action: "move", x: x(0.2), y });
  send({ action: "down", x: x(0.2), y });
  for (let i = 1; i <= 4; i++) send({ action: "move", x: x(0.2 + i * 0.1), y });
  await settle();
  // The time shown follows the drag.
  expect(await shownTime()).not.toBe(before);
  m.panel.showPage(LEFT);
  await settle();
  for (let i = 1; i <= 2; i++) send({ action: "move", x: x(0.6 + i * 0.1), y });
  send({ action: "up", x: x(0.8), y });
  await settle();
  expect(acted).toEqual([]);
  m.panel.backPage();
  await settle();
  expect(await shownTime()).toBe(before);
  // Back on its page a click seeks.
  send({ action: "move", x: x(0.5), y });
  send({ action: "down", x: x(0.5), y });
  send({ action: "up", x: x(0.5), y });
  await settle();
  expect(acted).toEqual(["seekMedia(100)"]);
  expect(errors).toEqual([]);
});

test.if(own)("a press on what the page now shown shows counts during its slide: Home's date, 100 ms after Esc came back from the calendar", async () => {
  const failed: Record<string, unknown>[] = [];
  let seen = 0;
  // The test's clock (advanceMotion) is also the one double clicks are told by.
  const wait = async (ms: number) => {
    await new Promise((done) => setTimeout(done, 10));
    await r.advanceMotion(ms);
  };
  for (const [opened, ms] of [[150, 100], [250, 100], [150, 0], [150, 250], [3000, 100]] as const) {
    m.panel.previewPanel(m.specs.home, 1100, { page: "home" });
    // The header's text, which the panel's acquire (left out here) keeps current.
    (await import("../src/panels/home")).homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());
    await settle();
    const d = (await r.app.layoutAsync(["hp-date"]))!["hp-date"]!;
    // The date opens the calendar; Esc comes back `opened` ms later (its handler is the popup's: backPage's).
    click({ x: d.x + d.borderWidth / 2, y: d.y + d.borderHeight / 2 });
    await wait(opened);
    if (m.panel.panelPage() !== "calendar") failed.push({ ms, opened: m.panel.panelPage() });
    m.panel.backPage();
    await wait(ms);
    // Where the date is drawn now, mid-slide: the second click of a double click by the system's clock.
    const areaId = m.panel.panelAreaId();
    const boxes = (await r.app.layoutAsync(["hp-date", areaId]))!;
    const b = boxes["hp-date"]!;
    const area = boxes[areaId]!;
    const at = { x: b.x + b.borderWidth / 2, y: b.y + b.borderHeight / 2 };
    // The page that came back lies where it rests; the area's edge, still moving, may not show the date yet.
    const shown = at.y > area.y && at.y < area.y + area.borderHeight;
    send({ action: "move", ...at });
    const under = (await r.inspect()).hovered;
    click(at);
    await settle();
    if (shown ? under !== "hp-date" || m.panel.panelPage() !== "calendar" : under === "hp-date") failed.push({ opened, ms, shown, under, page: m.panel.panelPage() });
    if (shown) seen++;
    send({ action: "move", x: 515, y: 1095 });
  }
  expect(failed).toEqual([]);
  expect(seen).toBeGreaterThanOrEqual(4);
  expect(errors).toEqual([]);
}, 60_000);

const started = () => void (answer.session = () => "started");
const notificationsAre = (status: string) => async () => Object.assign((await import("../src/services/notifications")).notifications, { status });

/** Each control whose action closes the panel, on its page (`path` from `first`), and the action: what the service it reaches notes. */
const CLOSERS: { id: Id; first?: string; path?: string[]; control: string; act: string; setup?: () => unknown }[] = [
  { id: "quick", control: "qs-snip", act: "openScreenSnip" },
  { id: "quick", control: "qs-picker", act: "pickColor" },
  { id: "quick", control: "qs-cast", act: "openCast" },
  { id: "quick", control: "qs-lock", act: "lock" },
  { id: "quick", control: "qs-settings", act: "launch" },
  { id: "quick", control: "qs-customise", act: "openPanelSettings" },
  { id: "quick", control: "qs-privacy-microphone", act: "launch" },
  { id: "quick", path: ["wifi"], control: "qs-wifi-settings", act: "launch" },
  { id: "quick", path: ["bluetooth"], control: "qs-bt-settings", act: "launch" },
  { id: "quick", path: ["sound"], control: "qs-sound-settings", act: "launch" },
  { id: "quick", path: ["sound"], control: "qs-mixer-settings", act: "launch" },
  { id: "quick", path: ["power"], control: "qs-power-settings", act: "launch" },
  { id: "quick", path: ["session"], control: "qs-sleep", act: "sleep" },
  { id: "quick", path: ["session"], control: "qs-signout", act: "signOut" },
  { id: "quick", path: ["session", "restart"], control: "qs-restart-confirm", act: "restart", setup: started },
  { id: "quick", path: ["session", "shutdown"], control: "qs-shutdown-confirm", act: "shutDown", setup: started },
  { id: "home", first: "home", control: "hp-settings", act: "openBarSettings" },
  { id: "home", first: "home", control: "hp-customise", act: "openPanelSettings" },
  { id: "home", first: "home", control: "hp-art", act: "openPlayer" },
  { id: "home", first: "home", control: "hp-note-3000", act: "open" },
  { id: "home", first: "home", control: "hp-privacy", act: "openUri", setup: notificationsAre("denied") },
  { id: "home", first: "home", control: "hp-center", act: "openNotificationCenter", setup: notificationsAre("unavailable") },
  { id: "home", first: "home", path: ["output"], control: "hp-sound-settings", act: "openUri" },
  { id: "processor", control: "pp-customise", act: "openPanelSettings" },
  { id: "disks", control: "pd-customise", act: "openPanelSettings" },
];

const click = (at: Point) => {
  send({ action: "move", ...at });
  send({ action: "down", ...at });
  send({ action: "up", ...at });
};
/** What the user does twice to a control, as fast as the bar takes it: the second comes while the panel fades out. */
const TWICE: Record<string, (id: string, at: Point) => void> = {
  "double click": (_, at) => (click(at), click(at)),
  "Enter twice": (id) => (r.app.focus(id), send({ action: "key", text: "Enter" }), send({ action: "key", text: "Enter" })),
  "click, then Enter": (id, at) => (r.app.focus(id), click(at), send({ action: "key", text: "Enter" })),
  "click, then assistive technology's Invoke": (id, at) => (click(at), assistive({ type: "click", id })),
};

/** Panel `c.id` on the closer's page, with what it shows set up; the control's centre. */
async function onCloser(c: (typeof CLOSERS)[number]) {
  m.panel.previewPanel(m.specs[c.id], 1100, { page: c.first });
  await c.setup?.();
  for (const page of c.path ?? []) m.panel.showPage(page);
  await settle();
  const b = (await r.app.layoutAsync([c.control]))?.[c.control];
  acted.length = 0;
  errors.length = 0;
  return b && b.borderWidth > 0 ? { x: b.x + b.borderWidth / 2, y: b.y + b.borderHeight / 2 } : undefined;
}

const restore = async () => {
  answer.session = () => "failed";
  await notificationsAre("ok")();
  send({ action: "move", x: 515, y: 1095 });
};

test.if(own)("once a panel begins to close, no control of it takes more input: an action that closes it runs once, however fast it is asked twice", async () => {
  const failed: Record<string, unknown>[] = [];
  let ran = 0;
  for (const c of CLOSERS) {
    for (const [how, twice] of Object.entries(TWICE)) {
      try {
        const at = await onCloser(c);
        if (!at) {
          failed.push({ control: c.control, missing: true });
          break;
        }
        twice(c.control, at);
        await settle();
        ran++;
        const acts = acted.filter((a) => a.startsWith(`${c.act}(`));
        if (acts.length !== 1 || errors.length) failed.push({ control: c.control, how, acted: [...acted], errors: [...errors] });
      } finally {
        await restore();
      }
    }
  }
  expect(failed).toEqual([]);
  expect(ran).toBe(CLOSERS.length * Object.keys(TWICE).length);
}, 170_000);

test.if(own)("a panel closing refuses a slider's steps from assistive technology, and a page's keys; opened again it takes them at once", async () => {
  const { status } = await import("../src/services/status");
  try {
    status.volume = 42;
    await onCloser({ id: "quick", control: "qs-volume", act: "changeVolume" });
    void m.panel.closePanel();
    assistive({ type: "accessibleAction", id: "qs-volume", node: "qs-volume", action: "increment" });
    assistive({ type: "accessibleAction", id: "qs-volume", node: "qs-volume", action: "setValue", value: 80 });
    r.app.focus("qs-volume");
    send({ action: "key", text: "ArrowRight" });
    assistive({ type: "click", id: "qs-snip" });
    await settle();
    expect(acted).toEqual([]);
    // Opened again: the same steps act.
    m.panel.previewPanel(m.specs.quick, 1100);
    await settle();
    assistive({ type: "accessibleAction", id: "qs-volume", node: "qs-volume", action: "setValue", value: 80 });
    await settle();
    expect(acted).toEqual(["changeVolume(80)"]);
    acted.length = 0;
    assistive({ type: "click", id: "qs-snip" });
    await settle();
    expect(acted).toEqual(["openScreenSnip()"]);
    expect(errors).toEqual([]);
  } finally {
    await restore();
  }
});
