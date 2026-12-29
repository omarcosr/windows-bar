import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRenderer } from "@tarve/core";
import { ownProcess } from "./own-process";

type Snapshot = Awaited<ReturnType<TestRenderer["inspect"]>>;
type NodeSnapshot = Snapshot["nodes"][number];

/**
 * The settings' "Adicionar" page by keyboard, as a screen reader walks it too: every widget's card is
 * in the window's tree, Tab and Shift+Tab reach each card in turn, also after a search and a
 * category, and no card in view is left without its preview (the page draws previews only for the
 * rows in view, and a scroll that focus makes reports no onScroll).
 */
// Behind scripts/no-effects.ts: the settings' Add page mounts every widget's preview. In Portuguese,
// which its searches are words of, whatever Windows' display language.
const own = ownProcess(import.meta.path, { walls: "renderer", language: "pt-BR" });
let r: TestRenderer;
let appData = "";
let types: string[] = [];
let names: string[] = [];
let shelfScroll: (typeof import("../src/gallery/Widgets"))["shelfScroll"];
let categoryLabels: (typeof import("../src/widgets/types"))["categoryLabels"];

/** A card's add button: the second child of the card's second row. */
const CARD_BUTTON = /\/k:([^/]+)\/1\/1$/;

type Card = { type: string; button: NodeSnapshot; well: NodeSnapshot; drawn: boolean };

function page(s: Snapshot) {
  const scroll = s.nodes.find((n) => n.kind === "scroll" && n.id === "gallery-scroll:add")!;
  const cards: Card[] = [];
  for (const n of s.nodes) {
    const type = n.kind === "pressable" && n.id.startsWith(`${scroll.id}/`) ? CARD_BUTTON.exec(n.id)?.[1] : undefined;
    if (!type) continue;
    const card = n.id.slice(0, -"/1/1".length);
    cards.push({ type, button: n, well: s.nodes.find((w) => w.id === `${card}/0`)!, drawn: s.nodes.some((p) => p.id.startsWith(`${card}/0/c/`)) });
  }
  cards.sort((a, b) => a.button.y - b.button.y || a.button.x - b.button.x);
  // Boxes as on screen, the scroll offset applied.
  const inView = (n: NodeSnapshot) => n.y + n.height > scroll.y && n.y < scroll.y + scroll.height;
  return {
    scroll,
    cards,
    blank: cards.filter((c) => inView(c.well) && !c.drawn).map((c) => c.type),
    focused: cards.find((c) => c.button.id === s.focused)?.type,
    // Rows still to mount as the page opens (a spacer).
    mounting: s.nodes.some((n) => n.id.startsWith(`${scroll.id}/`) && n.id.endsWith("/k:to come")),
  };
}

async function settle() {
  for (let i = 0; i < 6; i++) {
    const shown = page(await r.waitForIdle());
    if (!shown.blank.length && !shown.mounting) return shown;
  }
  return page(await r.inspect());
}

/** Tab (or Shift+Tab) from the first (last) card through every card; each focus move settles before the next. */
async function walk(back: boolean) {
  const { cards } = await settle();
  const order = back ? [...cards].reverse() : cards;
  r.app.focus(order[0]!.button.id);
  const reached: string[] = [];
  const blanks: string[] = [];
  for (let i = 0; i < order.length; i++) {
    if (i > 0) r.app.debug({ type: "input", action: "key", text: back ? "ShiftTab" : "Tab" });
    const shown = await settle();
    reached.push(shown.focused ?? "?");
    blanks.push(...shown.blank.map((type) => `${shown.focused}: ${type}`));
  }
  return { expected: order.map((c) => c.type), reached, blanks };
}

beforeAll(async () => {
  if (!own) return;
  appData = mkdtempSync(join(tmpdir(), "windowsbar-add-keys-"));
  process.env.APPDATA = appData;
  const { createTestRenderer } = await import("@tarve/core");
  await import("../src/widgets/builtin");
  const { allWidgets } = await import("../src/widgets/registry");
  const { GalleryView, prepareGallery, setGalleryPage } = await import("../src/gallery/Gallery");
  ({ shelfScroll } = await import("../src/gallery/Widgets"));
  ({ categoryLabels } = await import("../src/widgets/types"));
  types = allWidgets().map((w) => w.type);
  names = allWidgets().map((w) => w.name);
  setGalleryPage("add");
  prepareGallery();
  r = await createTestRenderer(GalleryView, { headless: true, renderer: "cpu", renderAfterHandlers: false });
}, 60_000);
afterAll(() => {
  r?.close();
  if (appData) rmSync(appData, { recursive: true, force: true });
});

test.if(own)("every card is in the window's tree, with its name, and the cards in view show their previews", async () => {
  await settle();
  const s = await r.inspect();
  expect(page(s).cards.map((c) => c.type).sort()).toEqual([...types].sort());
  const texts = new Set(s.nodes.filter((n) => n.kind === "text").map((n) => n.text));
  expect(names.filter((name) => !texts.has(name))).toEqual([]);
  expect((await settle()).blank).toEqual([]);
}, 60_000);

test.if(own)("Tab and Shift+Tab reach every card in turn, and each card in view shows its preview", async () => {
  for (const back of [false, true]) {
    const { expected, reached, blanks } = await walk(back);
    expect(expected.length).toBe(types.length);
    expect(reached).toEqual(expected);
    expect(blanks).toEqual([]);
  }
}, 170_000);

test.if(own)("after a search at the end of the page and a category from its middle, Tab still reaches every card shown", async () => {
  shelfScroll.ref.current!.scrollTo({ y: "end" });
  await settle();
  await r.locator((n) => n.kind === "input").fill("rel");
  const found = await walk(false);
  expect(found.expected.length).toBeGreaterThan(3);
  expect(found.reached).toEqual(found.expected);
  expect(found.blanks).toEqual([]);

  await r.locator((n) => n.kind === "input").fill("");
  await settle();
  shelfScroll.ref.current!.scrollTo({ y: 2000 });
  await settle();
  await r.locator((n) => n.kind === "text" && n.text === categoryLabels.system && n.id.startsWith("gallery-scroll:add/")).click();
  for (const back of [true, false]) {
    const shown = await walk(back);
    expect(shown.expected.length).toBeGreaterThan(6);
    expect(shown.reached).toEqual(shown.expected);
    expect(shown.blanks).toEqual([]);
  }
}, 170_000);

test.if(own)("a last row that is not full has cards as wide as the others", async () => {
  for (const search of ["rel", "bat", ""]) {
    await r.locator((n) => n.kind === "input").fill(search);
    const { cards } = await settle();
    expect(cards.length % 3).not.toBe(0);
    // Each card as wide as the first row's in its column (the columns differ by a pixel's rounding).
    const widths = cards.map((c, i) => [c.well.x, c.well.width, cards[i % 3]!.well.x, cards[i % 3]!.well.width].map(Math.round));
    expect({ search, widths: widths.filter(([x, w, x0, w0]) => x !== x0 || w !== w0) }).toEqual({ search, widths: [] });
  }
}, 100_000);

test.if(own)("focus on the search box or a category from the end of the page shows the first cards' previews", async () => {
  await r.locator((n) => n.kind === "input").fill("");
  await settle();
  await r.locator((n) => n.kind === "text" && n.text === categoryLabels.system && n.id.startsWith("gallery-scroll:add/")).click();
  const tree = await settle();
  const all = (await r.inspect()).nodes.find((n) => n.kind === "pressable" && n.id.startsWith(`${tree.scroll.id}/`) && n.id.endsWith("/k:all"))!;
  await r.getById(all.id).click();
  const box = (await r.inspect()).nodes.find((n) => n.kind === "input")!;
  for (const id of [box.id, all.id]) {
    shelfScroll.ref.current!.scrollTo({ y: "end" });
    await settle();
    r.app.focus(id);
    const shown = await settle();
    expect(shown.scroll.scrollY ?? 0).toBeLessThan(100);
    expect(shown.blank).toEqual([]);
  }
}, 100_000);
