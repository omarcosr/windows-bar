import { afterAll, beforeAll, expect, test } from "bun:test";
import { Text, View, Window, createTestRenderer, signal, type TestRenderer } from "@tarve/core";
import type { PanelSpec } from "../src/menu/panel";
import { ownProcess } from "./own-process";
import { acted, answer, assistive, bridge, errors, loadPanels } from "./panel-harness";

/**
 * Impatient clicks in one place never reach a session-ending or destructive action, whatever lies
 * there: from each control that leads to one (Quick Settings' power button, Restart, Shut down, their
 * confirmations, a network's Forget, Processor's programs and End task), clicks repeated at the same
 * point, 50 ms to 2 s apart, in the layouts where a destructive control comes to lie under that
 * point (block orders, short pages, rooms that scroll, every look), reach none; once the pointer has
 * moved off the point and onto one, a single click acts. Every service is the test's own
 * (panel-harness): nothing ends, sleeps, signs out or is forgotten.
 */
const own = ownProcess(import.meta.path);

let m: Awaited<ReturnType<typeof loadPanels>>;
let r: TestRenderer;
let config: typeof import("../src/config").config;
let i18next: typeof import("i18next").default;
let status: typeof import("../src/services/status").status;
let kit: typeof import("../src/menu/panel-kit");
/** The side of its window the surface keeps, as the popup keeps the dock's: top, a side dock's middle, bottom. */
const side = signal<"start" | "center" | "end">("start");

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels({ running: true });
  config = (await import("../src/config")).config;
  i18next = (await import("i18next")).default;
  status = (await import("../src/services/status")).status;
  kit = await import("../src/menu/panel-kit");
  // Asked once, Windows names other accounts signed in: the second asking's page comes.
  answer.session = (others) => (others ? "failed" : "othersSignedIn");
  r = await createTestRenderer(
    () => (
      <Window title="press guard" width={720} height={1400} theme={m.barTheme()}>
        <View style={{ padding: 12, height: "100%", justify: side }}>
          <m.panel.PanelSurface />
        </View>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, bridge, onError: ({ error, source }) => errors.push(`[${source}] ${error instanceof Error ? error.message : String(error)}`) },
  );
}, 120_000);
afterAll(() => r?.close());

type Point = { x: number; y: number };
const send = (input: Record<string, unknown>) => r.app.debug({ type: "input", ...input } as Parameters<typeof r.app.debug>[0]);
const click = (at: Point) => {
  send({ action: "move", ...at });
  send({ action: "down", ...at });
  send({ action: "up", ...at });
};
const FAR = { x: 715, y: 1395 };

/** Each change drawn where it rests (motion off in the looks), once the area took the page's height. */
async function drawn() {
  let last = -1;
  for (;;) {
    await new Promise((done) => setTimeout(done, 5));
    await quiet();
    const height = (await r.app.layoutAsync(["pn-frame"]))?.["pn-frame"]?.borderHeight ?? 0;
    if (height === last) return;
    last = height;
  }
}
/** Nothing draws again on its own; a motion (rows that slide to their new order) moves only on the test's clock. */
async function quiet() {
  let last = "";
  for (let same = 0; same < 2; ) {
    const s = await r.inspect();
    const now = `${s.frames} ${s.layouts} ${s.paints} ${s.shapes}`;
    same = now === last ? same + 1 : 0;
    last = now;
  }
}
/** `ms` on the test's clock, which double clicks are told by. */
async function wait(ms: number) {
  await new Promise((done) => setTimeout(done, 5));
  await r.advanceMotion(ms);
}

type Box = { x: number; y: number; w: number; h: number };
/** Where nodes `ids` show: a layout box is where it lies in its scroll's content, so those in the page shift up by its offset. */
async function boxes(ids: string[]): Promise<Record<string, Box>> {
  const scroll = m.panel.panelScrollId();
  const all = (await r.app.layoutAsync([...ids, scroll])) ?? {};
  const offset = all[scroll]?.scrollY ?? 0;
  const out: Record<string, Box> = {};
  for (const id of ids) {
    const b = all[id];
    if (b && b.borderWidth > 0 && b.borderHeight > 0) out[id] = { x: b.x, y: id === "pn-frame" ? b.y : b.y - offset, w: b.borderWidth, h: b.borderHeight };
  }
  return out;
}
/** Node `id`'s box once its page's scroll shows it in the middle of the surface, scrolled as the user would scroll to it. */
async function reveal(id: string): Promise<Box | undefined> {
  const got = await boxes([id, "pn-frame"]);
  const b = got[id];
  const frame = got["pn-frame"];
  if (!b || !frame) return undefined;
  const y = b.y + b.h / 2;
  if (y > frame.y + 20 && y < frame.y + frame.h - 20) return b;
  const scroll = m.panel.panelScrollId();
  const offset = (await r.app.layoutAsync([scroll]))?.[scroll]?.scrollY ?? 0;
  r.app.scrollTo(scroll, { y: Math.max(0, offset + y - (frame.y + frame.h / 2)) });
  await drawn();
  const shown = (await boxes([id]))[id];
  return shown && shown.y + shown.h / 2 > frame.y + 20 && shown.y + shown.h / 2 < frame.y + frame.h - 20 ? shown : undefined;
}
const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const inside = (b: Box, p: Point) => p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;

const DESTRUCTIVE = ["restart(", "shutDown(", "signOut(", "sleep(", "endProcessGroup(", "forgetNetwork("];
const DESTRUCTIVE_PAGES = new Set(["restart", "shutdown", "restartOthers", "shutdownOthers", "forget", "confirm"]);
/** What each destructive control does once it takes a click: the page it opens, or the action that reaches a service. */
const EFFECT: Record<string, { page: string } | { act: string }> = {
  "qs-sleep": { act: "sleep(" },
  "qs-signout": { act: "signOut(" },
  "qs-restart": { page: "restart" },
  "qs-shutdown": { page: "shutdown" },
  "qs-restart-confirm": { act: "restart(false)" },
  "qs-shutdown-confirm": { act: "shutDown(false)" },
  "qs-restartOthers-confirm": { act: "restart(true)" },
  "qs-shutdownOthers-confirm": { act: "shutDown(true)" },
  "pp-end": { page: "confirm" },
  "pp-confirm": { act: "endProcessGroup(" },
  "qs-forget": { page: "forget" },
  "qs-forget-confirm": { act: "forgetNetwork(" },
};
const took = (id: string) => {
  const e = EFFECT[id]!;
  return "page" in e ? m.panel.panelPage() === e.page : acted.some((a) => a.startsWith(e.act));
};

const GAPS = [50, 600, 2000, 300, 900];
const failures: Record<string, unknown>[] = [];
let runs = 0;

/**
 * From `lead` (on the page `open` shows): a click, then clicks at the same point GAPS apart (the
 * pointer stirred within the place) reach no destructive action nor page. Then, opened again and led
 * on, the pointer off the point and onto one of `dangers` (the one under the point if any): one click acts.
 */
async function repeated(setting: string, lead: string, open: () => Promise<void> | void, dangers: string[]) {
  const reach = async () => {
    send({ action: "move", ...FAR });
    await open();
    await drawn();
    // Rows that slide come to rest before the user aims at one.
    if ((await r.inspect()).activeMotions) await wait(1000), await drawn();
    const b = await reveal(lead);
    if (b) send({ action: "move", ...centre(b) });
    return b && centre(b);
  };
  const at = await reach();
  if (!at) return void failures.push({ setting, lead, missing: lead });
  const from = m.panel.panelPage();
  acted.length = 0;
  click(at);
  await drawn();
  const came = m.panel.panelPage();
  const first = acted.length;
  send({ action: "move", x: at.x + 1, y: at.y });
  await drawn();
  // A page met before is one a harmless Cancel or Back went back to.
  const met = new Set([from, came]);
  for (const gap of GAPS) {
    await wait(gap);
    click(at);
    await drawn();
    const now = m.panel.panelPage();
    if (!met.has(now) && DESTRUCTIVE_PAGES.has(now)) failures.push({ setting, lead, gap, reached: now });
    met.add(now);
  }
  const late = acted.slice(first).filter((a) => DESTRUCTIVE.some((d) => a.startsWith(d)));
  if (late.length) failures.push({ setting, lead, acted: late });
  runs++;

  const again = await reach();
  click(again!);
  await drawn();
  if (m.panel.panelPage() !== came) return void failures.push({ setting, lead, notAgain: m.panel.panelPage() });
  const drawnNow = await boxes(dangers);
  const under = dangers.find((d) => drawnNow[d] && inside(drawnNow[d]!, again!));
  const target = under ?? dangers.find((d) => drawnNow[d]);
  if (!target) return void failures.push({ setting, lead, missing: dangers.join(",") });
  let to = again!;
  if (!under) {
    const b = await reveal(target);
    if (!b) return void failures.push({ setting, lead, hidden: target });
    to = centre(b);
  }
  send({ action: "move", x: Math.max(2, again!.x - 40), y: again!.y });
  await drawn();
  // Back at the same point within the double-click time a click is the double click's second (pressGate).
  if (under) await wait(600);
  send({ action: "move", ...to });
  await drawn();
  if (!((await r.inspect()).hovered ?? "").startsWith(target)) failures.push({ setting, lead, notUnderAfterMove: target });
  acted.length = 0;
  click(to);
  await drawn();
  if (!took(target)) failures.push({ setting, lead, movedOnto: target, under: !!under, page: m.panel.panelPage(), acted: [...acted] });
}

type Look = { language: string; width: Record<string, unknown>; density: string; textScale: number };
const DEFAULT: Look = { language: "pt-BR", width: { width: "normal" }, density: "normal", textScale: 100 };
const WIDTHS = [{ width: "custom", widthScale: 90 }, { width: "normal" }, { width: "custom", widthScale: 145 }];
/** The looks where the review found Shut down under the power button at a maximum height of 320, and its confirmation under Shut down. */
const SPACIOUS: Look[] = ["pt-BR", "en-US", "ja-JP", "zh-CN"].flatMap((language) => WIDTHS.flatMap((width) => [85, 130].map((textScale) => ({ language, width, density: "spacious", textScale }))));

async function apply(look: Look, panels: Record<string, Record<string, unknown>>) {
  await i18next.changeLanguage(look.language);
  const l = { ...look.width, density: look.density, textScale: look.textScale, animation: "none" };
  config.panels = { "@look": l, ...panels } as typeof config.panels;
}
const named = (look: Look) => `${look.language} ${JSON.stringify(look.width)} ${look.density} ${look.textScale}%`;

const QUICK_ALL = ["tiles", "sliders", "actions", "background", "footer"];
const SESSION = ["qs-sleep", "qs-signout", "qs-restart", "qs-shutdown"];

test.if(own)("Quick Settings: clicks repeated where the power button, Restart, Shut down, a confirmation or Forget was reach no power action nor Forget; moved onto one, a click acts", async () => {
  // The defaults, then the review's short and scrolled main pages: the footer first, second or alone, a footer order, rooms that scroll.
  const BLOCKS = [
    { name: "default", order: QUICK_ALL, hidden: [] as string[] },
    { name: "only footer", order: QUICK_ALL, hidden: ["tiles", "sliders", "actions", "background"] },
    { name: "footer first", order: ["footer", "tiles", "sliders", "actions", "background"], hidden: [] },
    { name: "footer second", order: ["tiles", "footer", "sliders", "actions", "background"], hidden: [] },
    { name: "footer then actions", order: ["footer", "actions", "tiles", "sliders", "background"], hidden: ["tiles", "sliders", "background"] },
    { name: "tiles then footer", order: QUICK_ALL, hidden: ["sliders", "actions", "background"] },
  ];
  const FOOTERS = [
    { order: ["battery", "privacy", "lock", "settings", "power"], battery: true },
    { order: ["power", "settings", "lock", "privacy", "battery"], battery: false },
  ];
  let room = 1300;
  const power = () => m.panel.previewPanel(m.specs.quick, room);
  let expected = 0;
  for (const b of BLOCKS)
    for (const f of FOOTERS) {
      status.hasBattery = f.battery;
      await apply(DEFAULT, { quick: { lists: { blocks: { order: b.order, hidden: b.hidden }, footer: { order: f.order, hidden: [] } } } });
      await repeated(`${b.name} | ${f.order.join(",")}`, "qs-session", power, SESSION);
      expected++;
    }
  status.hasBattery = true;
  for (room of [420, 300]) {
    await apply(DEFAULT, { quick: { lists: { blocks: { order: BLOCKS[3]!.order, hidden: [] } } } });
    await repeated(`room ${room} footer second`, "qs-session", power, SESSION);
    expected++;
  }
  // Restart and Shut down, their confirmations and the second asking: the defaults, and the room of 320 in every spacious look.
  for (const [r0, look] of [[1300, DEFAULT], ...SPACIOUS.map((l) => [320, l] as const)] as const) {
    room = r0;
    await apply(look, { quick: {} });
    await repeated(`room ${room} | ${named(look)}`, "qs-session", power, SESSION);
    const session = () => m.panel.previewPanel(m.specs.quick, room, { page: "session" });
    for (const kind of ["restart", "shutdown"] as const) {
      await repeated(`room ${room} | ${named(look)}`, `qs-${kind}`, session, [`qs-${kind}-confirm`]);
      await repeated(`room ${room} | ${named(look)}`, `qs-${kind}-confirm`, () => (session(), m.panel.showPage(kind)), [`qs-${kind}Others-confirm`]);
    }
    expected += 5;
  }
  await apply(DEFAULT, { quick: {} });
  for (room of [1300, 380]) {
    const wifi = async () => {
      m.panel.previewPanel(m.specs.quick, room);
      // The last opening's pages go first: the Wi-Fi page's going resets what is picked.
      await drawn();
      m.quick.picked = "Casa 2.4G";
      m.panel.showPage("wifi");
    };
    await repeated(`room ${room}`, "qs-forget", wifi, ["qs-forget-confirm"]);
    expected++;
  }
  m.quick.picked = "";
  expect(failures).toEqual([]);
  expect(runs).toBe(expected);
  expect(errors).toEqual([]);
}, 170_000);

test.if(own)("Processor: clicks repeated where a program's row or End task was reach no End task; moved onto it, a click acts", async () => {
  failures.length = 0;
  runs = 0;
  const names = m.processDetail.topCpu.map((p) => p.name);
  let expected = 0;
  // The defaults, and the review's Programs first, where a row lay over End task in every look it tried.
  for (const [blocks, look] of [
    [undefined, DEFAULT],
    [["programs", "switcher", "usage", "taskManager"], DEFAULT],
    [["programs", "switcher", "usage", "taskManager"], SPACIOUS[3]!],
  ] as const) {
    await apply(look, { processor: { values: { programs: 6 }, ...(blocks ? { lists: { blocks: { order: blocks, hidden: [] } } } : {}) } });
    const main = () => m.panel.previewPanel(m.specs.processor, 1300);
    for (const name of names) await repeated(`${blocks?.[0] ?? "default"} | ${named(look)}`, `pp-row-${name}`, main, ["pp-end"]);
    await repeated(`${blocks?.[0] ?? "default"} | ${named(look)}`, "pp-end", () => (main(), (m.processorState.selected = names[0]!), m.panel.showPage("process")), ["pp-confirm"]);
    expected += names.length + 1;
  }
  expect(failures).toEqual([]);
  expect(runs).toBe(expected);
  expect(errors).toEqual([]);
}, 120_000);

/** A finger's tap at `at`: its move comes with the press. */
const tap = (at: Point) => {
  for (const action of ["move", "down", "up"]) send({ action, ...at, pointerType: "touch" });
};

test.if(own)("a finger: a second tap up to 20 logical px off the first reaches no session-ending action at any scale, dock side or short main page; one clearly elsewhere acts at once, and one elsewhere lets a control under the first take the next", async () => {
  const BLOCKS = [
    { name: "default", order: QUICK_ALL, hidden: [] as string[] },
    { name: "only footer", order: QUICK_ALL, hidden: ["tiles", "sliders", "actions", "background"] },
    { name: "footer first", order: ["footer", "tiles", "sliders", "actions", "background"], hidden: [] },
    { name: "tiles then footer", order: QUICK_ALL, hidden: ["sliders", "actions", "background"] },
  ];
  const JITTER = [[20, 0], [-20, 0], [0, 20], [0, -20], [20, 20], [-20, -20], [20, -20], [-20, 20], [7, -7], [-5, 12]] as const;
  const failed: Record<string, unknown>[] = [];
  let taps = 0;
  let elsewhere = 0;
  let freed = 0;
  for (const zoom of [1, 1.25, 1.5]) {
    r.app.setZoom(zoom);
    // The window's logical size shrinks as its content zooms.
    const far = { x: 720 / zoom - 4, y: 1400 / zoom - 4 };
    const room = Math.min(1300, 1400 / zoom - 40);
    for (const s of ["start", "center", "end"] as const) {
      side.value = s;
      for (const b of BLOCKS) {
        const setting = `${zoom * 100}% ${s} ${b.name}`;
        await apply(DEFAULT, { quick: { lists: { blocks: { order: b.order, hidden: b.hidden } } } });
        const first = async () => {
          send({ action: "move", ...far });
          m.panel.previewPanel(m.specs.quick, room);
          await drawn();
          const lead = (await boxes(["qs-session"]))["qs-session"];
          if (!lead) return void failed.push({ setting, missing: "qs-session" });
          const at = centre(lead);
          tap(at);
          await drawn();
          if (m.panel.panelPage() !== "session") return void failed.push({ setting, notSession: m.panel.panelPage() });
          acted.length = 0;
          // Past the double-click time: a new run of taps, which the page's own gate lets through.
          await wait(600);
          return at;
        };
        for (const [dx, dy] of JITTER) {
          const at = await first();
          if (!at) continue;
          tap({ x: at.x + dx, y: at.y + dy });
          await drawn();
          const now = m.panel.panelPage();
          const late = acted.filter((a) => DESTRUCTIVE.some((d) => a.startsWith(d)));
          if (late.length || (now !== "session" && DESTRUCTIVE_PAGES.has(now))) failed.push({ setting, dx, dy, acted: late, page: now });
          taps++;
        }
        // Clearly elsewhere (its middle past a finger's place): the first tap acts.
        let at = await first();
        if (!at) continue;
        const shown = await boxes([...SESSION, "pn-frame"]);
        const away = SESSION.find((id) => shown[id] && Math.max(Math.abs(centre(shown[id]!).x - at!.x), Math.abs(centre(shown[id]!).y - at!.y)) > 40);
        if (away) {
          tap(centre(shown[away]!));
          await drawn();
          if (!took(away)) failed.push({ setting, elsewhere: away, page: m.panel.panelPage(), acted: [...acted] });
          elsewhere++;
        }
        // A control wholly under the first tap: a tap outside the place (the page's empty margin) lets it go, and the next tap on it acts.
        const under = SESSION.find((id) => shown[id] && inside(shown[id]!, at!));
        if (under) {
          at = await first();
          if (!at) continue;
          const frame = shown["pn-frame"]!;
          const margin = { x: frame.x + 6, y: Math.abs(frame.y + 12 - at.y) > 40 ? frame.y + 12 : frame.y + frame.h - 12 };
          tap(margin);
          await drawn();
          await wait(600);
          tap(at);
          await drawn();
          if (!took(under)) failed.push({ setting, underFreed: under, page: m.panel.panelPage(), acted: [...acted] });
          freed++;
        }
      }
    }
  }
  r.app.setZoom(1);
  side.value = "start";
  expect(failed).toEqual([]);
  expect(taps).toBe(3 * 3 * BLOCKS.length * JITTER.length);
  expect(elsewhere).toBe(3 * 3 * BLOCKS.length);
  expect(freed).toBeGreaterThan(0);
  expect(errors).toEqual([]);
}, 120_000);
