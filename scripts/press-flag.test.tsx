import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Window, createTestRenderer, type TestRenderer } from "@tarve/core";
import type { PanelSpec } from "../src/menu/panel";
import { ownProcess } from "./own-process";
import { LEFT, acted, answer, assistive, bridge, coverPage, errors, loadPanels, panelWalks, readPng } from "./panel-harness";

/**
 * The flag that keeps impatient clicks off session-ending and destructive actions is never missing:
 * on every page of the four panels, every control pressed where the press that changed the page
 * went (the pointer still there) reaches no such action nor page. And the place holds through a
 * scroll under the still pointer and through a row that opens under it, a press away from it (a tap,
 * a mouse that jumps) acts at once, a destructive control on it looks at rest, the keyboard and
 * assistive technology act as ever, and a double click on Home's date opens the calendar without
 * picking a day. Every service is the test's own.
 */
// In Portuguese, whose Wi-Fi buttons are wide enough that a network's Forget slides under the middle of its row.
const own = ownProcess(import.meta.path, { language: "pt-BR" });

let m: Awaited<ReturnType<typeof loadPanels>>;
let r: TestRenderer;
let kit: typeof import("../src/menu/panel-kit");

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels({ running: true });
  kit = await import("../src/menu/panel-kit");
  const { config } = await import("../src/config");
  config.panels = { "@look": { animation: "none" } };
  answer.session = (others) => (others ? "failed" : "othersSignedIn");
  r = await createTestRenderer(
    () => (
      <Window title="press flag" width={520} height={1300} theme={m.barTheme()}>
        <m.panel.PanelSurface />
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, bridge, onError: ({ error, source }) => errors.push(`[${source}] ${error instanceof Error ? error.message : String(error)}`) },
  );
}, 120_000);
afterAll(() => r?.close());

type Point = { x: number; y: number };
const send = (input: Record<string, unknown>) => r.app.debug({ type: "input", ...input } as Parameters<typeof r.app.debug>[0]);
const click = (at: Point, button = 0) => {
  send({ action: "move", ...at });
  send({ action: "down", ...at, button });
  send({ action: "up", ...at, button });
};
const FAR = { x: 515, y: 1295 };
/** Each change drawn where it rests (motion off in the looks), once the area took the page's height; nothing draws again on its own. */
async function drawn() {
  let last = -1;
  for (;;) {
    await new Promise((done) => setTimeout(done, 5));
    let counters = "";
    for (let same = 0; same < 2; ) {
      const s = await r.inspect();
      const now = `${s.frames} ${s.layouts} ${s.paints} ${s.shapes}`;
      same = now === counters ? same + 1 : 0;
      counters = now;
    }
    const height = (await r.app.layoutAsync(["pn-frame"]))?.["pn-frame"]?.borderHeight ?? 0;
    if (height === last) return;
    last = height;
  }
}
async function wait(ms: number) {
  await new Promise((done) => setTimeout(done, 5));
  await r.advanceMotion(ms);
}
const centreOf = async (id: string) => {
  const b = (await r.app.layoutAsync([id]))?.[id];
  return b && b.borderWidth > 0 ? { x: b.x + b.borderWidth / 2, y: b.y + b.borderHeight / 2 } : undefined;
};

const DESTRUCTIVE = ["restart(", "shutDown(", "signOut(", "sleep(", "endProcessGroup(", "forgetNetwork("];
const DESTRUCTIVE_PAGES = new Set(["restart", "shutdown", "restartOthers", "shutdownOthers", "forget", "confirm"]);
/** The controls that end the session, destroy, or ask to: the walk must have met each. */
const FLAGGED = ["qs-sleep", "qs-signout", "qs-restart", "qs-shutdown", "qs-restart-confirm", "qs-shutdown-confirm", "qs-restartOthers-confirm", "qs-shutdownOthers-confirm", "qs-forget", "qs-forget-confirm", "pp-end", "pp-confirm"];

test.if(own)("every control of every page, pressed where the press that changed the page went, reaches no session-ending or destructive action nor page", async () => {
  const failed: Record<string, unknown>[] = [];
  const met = new Set<string>();
  let pressed = 0;
  for (const walk of panelWalks(m.quick)) {
    for (let depth = 0; depth <= walk.path.length; depth++) {
      const name = `${walk.id}: ${[walk.first, ...walk.path.slice(0, depth)].join(" > ")}`;
      const reach = async () => {
        send({ action: "move", ...FAR });
        // As the clock's click opens Home (toggleHome): its first page known, the calendar's way back is a page back.
        if (walk.id === "home") m.homeHarness.state.start = walk.first as "home" | "calendar";
        m.panel.previewPanel(coverPage(m.panel, m.specs[walk.id]), 1250, { page: walk.first });
        // The last opening's pages go first: the Wi-Fi page's going resets what is picked.
        await drawn();
        walk.setup?.();
        for (const page of walk.path.slice(0, depth)) m.panel.showPage(page);
        await drawn();
      };
      await reach();
      const page = m.panel.panelPage();
      const nodes = (await r.inspect()).nodes.filter((n) => n.kind === "pressable" && n.width > 0 && n.height > 0 && n.y + n.height / 2 < 1290);
      const points = new Map<string, Point>();
      for (const n of nodes) points.set(`${Math.round(n.x + n.width / 2)},${Math.round(n.y + n.height / 2)}`, { x: n.x + n.width / 2, y: n.y + n.height / 2 });
      for (const at of points.values()) {
        await reach();
        send({ action: "move", ...at });
        await drawn();
        const under = (await r.inspect()).hovered ?? "";
        // A press there (the right button: nothing acts on it) changes the page, and the page comes back: the place is held.
        click(at, 2);
        await drawn();
        if (m.panel.panelPage() !== page) {
          failed.push({ name, under, rightPressActed: m.panel.panelPage() });
          continue;
        }
        m.panel.showPage(LEFT);
        m.panel.backPage();
        await drawn();
        await wait(600);
        acted.length = 0;
        click(at);
        await drawn();
        pressed++;
        const id = FLAGGED.find((f) => under === f || under.startsWith(`${f}/`));
        if (id) met.add(id);
        const late = acted.filter((a) => DESTRUCTIVE.some((d) => a.startsWith(d)));
        const now = m.panel.panelPage();
        if (late.length || (now !== page && DESTRUCTIVE_PAGES.has(now))) failed.push({ name, under, acted: late, page: now });
      }
    }
  }
  expect(failed).toEqual([]);
  expect([...met].sort()).toEqual([...FLAGGED].sort());
  expect(pressed).toBeGreaterThan(250);
  expect(errors).toEqual([]);
}, 170_000);

test.if(own)("the place holds while a scroll slides other destructive rows under the still pointer; keys and assistive technology act; moved off, a click acts", async () => {
  const list: PanelSpec = {
    id: "disks",
    width: 320,
    View: () =>
      m.panel.panelPage() === "main" ? (
        <kit.PanelButton id="go" label="Go" onClick={() => m.panel.showPage("list")} />
      ) : (
        <kit.Card padding={4} gap={0}>
          {Array.from({ length: 30 }, (_, i) => (
            <kit.RowItem id={`row-${i}`} title={`Row ${i}`} destructive onClick={() => void acted.push(`row ${i}`)} />
          ))}
        </kit.Card>
      ),
  };
  send({ action: "move", ...FAR });
  m.panel.previewPanel(list, 420);
  await drawn();
  const at = (await centreOf("go"))!;
  send({ action: "move", ...at });
  acted.length = 0;
  click(at);
  await drawn();
  expect(m.panel.panelPage()).toBe("list");
  // A new page has no focus.
  expect((await r.inspect()).focused).toBeNull();
  let before = "";
  for (const scrolled of [false, true]) {
    if (scrolled) {
      r.app.scrollTo(m.panel.panelScrollId(), { y: 400 });
      await drawn();
      expect((await r.app.layoutAsync([m.panel.panelScrollId()]))![m.panel.panelScrollId()]!.scrollY).toBeGreaterThan(300);
    }
    send({ action: "move", x: at.x + 1, y: at.y + 1 });
    await drawn();
    // A destructive row lies under the still pointer, another one once the scroll slid the list.
    const under = (await r.inspect()).hovered ?? "";
    expect(under).toStartWith("row-");
    expect(under).not.toBe(before);
    before = under;
    await wait(600);
    click(at);
    await drawn();
    expect(acted).toEqual([]);
  }
  r.app.focus("row-3");
  send({ action: "key", text: "Enter" });
  assistive({ type: "click", id: "row-4" });
  await drawn();
  expect([...acted].sort()).toEqual(["row 3", "row 4"]);
  acted.length = 0;
  send({ action: "move", x: at.x, y: at.y + 40 });
  await drawn();
  await wait(600);
  send({ action: "move", ...at });
  await drawn();
  const under = (await r.inspect()).hovered ?? "";
  expect(under).toStartWith("row-");
  click(at);
  await drawn();
  expect(acted).toEqual([`row ${under.slice(4).split("/")[0]}`]);
  expect(errors).toEqual([]);
});

test.if(own)("a double click on Home's date opens the calendar and picks no day there", async () => {
  const failed: Record<string, unknown>[] = [];
  const { config } = await import("../src/config");
  for (const density of ["compact", "normal", "spacious"])
    for (const textScale of [85, 100, 130]) {
      config.panels = { "@look": { density, textScale, animation: "none" }, home: { lists: { blocks: { order: ["date", "greeting", "clock", "music", "notifications", "calendar"], hidden: ["calendar"] } } } };
      send({ action: "move", ...FAR });
      m.panel.previewPanel(m.specs.home, 1250, { page: "home" });
      m.homeHarness.tick(new Date(2026, 4, 12, 9, 30).getTime());
      await drawn();
      const at = (await centreOf("hp-date"))!;
      const before = m.homeHarness.state.selected;
      click(at);
      await drawn();
      const page = m.panel.panelPage();
      const under = (await r.inspect()).hovered;
      await wait(50);
      click(at);
      await drawn();
      if (page !== "calendar" || m.homeHarness.state.selected !== before) failed.push({ density, textScale, page, under, picked: m.homeHarness.state.selected !== before });
    }
  config.panels = { "@look": { animation: "none" } };
  expect(failed).toEqual([]);
});

/** The power button clicked: the session page comes, the place of that click held (the pointer still there). */
async function sessionByClick() {
  send({ action: "move", ...FAR });
  m.panel.previewPanel(m.specs.quick, 1250);
  await drawn();
  const at = (await centreOf("qs-session"))!;
  click(at);
  await drawn();
  expect(m.panel.panelPage()).toBe("session");
  return at;
}

test.if(own)("a tap, or a mouse or pen that lands in one jump, on a destructive control away from the held place acts at once", async () => {
  for (const pointerType of ["mouse", "touch", "pen"]) {
    const at = await sessionByClick();
    const sleep = (await centreOf("qs-sleep"))!;
    expect(Math.abs(sleep.y - at.y)).toBeGreaterThan(40);
    acted.length = 0;
    // The move arrives with the press, nothing drawn between them.
    send({ action: "move", ...sleep, pointerType });
    send({ action: "down", ...sleep, pointerType });
    send({ action: "up", ...sleep, pointerType });
    await drawn();
    expect({ pointerType, acted: acted.filter((a) => a.startsWith("sleep(")).length }).toEqual({ pointerType, acted: 1 });
  }
  expect(errors).toEqual([]);
});

test.if(own)("Wi-Fi: clicks repeated on a network's row, which opens it and slides its Forget under the pointer, never reach Forget; moved off and back, a click does", async () => {
  for (const gap of [50, 1200]) {
    send({ action: "move", ...FAR });
    m.panel.previewPanel(m.specs.quick, 1250);
    // The last opening's pages go first: the Wi-Fi page's going resets what is picked.
    await drawn();
    m.panel.showPage("wifi");
    m.quick.picked = "Casa 5G";
    await drawn();
    await wait(400);
    const at = (await centreOf("qs-net-Casa 2.4G"))!;
    click(at);
    await drawn();
    // The rows slide to their new places.
    await wait(400);
    await drawn();
    expect(m.quick.picked).toBe("Casa 2.4G");
    const forget = (await r.app.layoutAsync(["qs-forget"]))!["qs-forget"]!;
    expect({ gap, under: at.x > forget.x && at.x < forget.x + forget.borderWidth && at.y > forget.y && at.y < forget.y + forget.borderHeight }).toEqual({ gap, under: true });
    await wait(gap);
    click(at);
    await drawn();
    expect({ gap, page: m.panel.panelPage() }).toEqual({ gap, page: "wifi" });
    send({ action: "move", x: at.x - 40, y: at.y });
    await drawn();
    await wait(600);
    click(at);
    await drawn();
    expect({ gap, page: m.panel.panelPage() }).toEqual({ gap, page: "forget" });
  }
  m.quick.picked = "";
  expect(errors).toEqual([]);
});

/** The window's picture: the colour at layout point `p`. */
async function pixel(p: Point, file: string) {
  const path = join(process.env.TEMP ?? ".", file);
  await r.capture(path);
  const scale = (await r.inspect()).scale;
  return readPng(path).at(Math.round(p.x * scale), Math.round(p.y * scale)).join(",");
}

test.if(own)("while the place is held a destructive control under the pointer looks at rest; moved off and back, it shows the pointer again", async () => {
  await sessionByClick();
  const b = (await r.app.layoutAsync(["qs-signout"]))!["qs-signout"]!;
  // Its empty right side, at mid-height.
  const p = { x: b.x + b.borderWidth * 0.75, y: b.y + b.borderHeight / 2 };
  // Its fade under the pointer runs on the test's clock, which moves it once it began.
  const faded = async () => {
    await drawn();
    await wait(16);
    await wait(400);
  };
  send({ action: "move", ...FAR });
  await faded();
  const rest = await pixel(p, "flag-rest.png");
  send({ action: "move", ...p });
  await faded();
  const hover = await pixel(p, "flag-hover.png");
  expect(hover).not.toBe(rest);
  // A press that changes nothing (the right button) holds its place, Sign out under it.
  send({ action: "down", ...p, button: 2 });
  send({ action: "up", ...p, button: 2 });
  await faded();
  expect(await pixel(p, "flag-held.png")).toBe(rest);
  send({ action: "move", x: p.x - 40, y: p.y });
  send({ action: "move", ...p });
  await faded();
  expect(await pixel(p, "flag-free.png")).toBe(hover);
  expect(errors).toEqual([]);
});
