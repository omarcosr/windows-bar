import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRenderer } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * The settings window's widgets' pages with bars on several displays (src/gallery/bars.ts): "Na barra"
 * and "Adicionar" switch between the main display's bar and the other displays' only while other
 * displays have one; adding, counting, moving, dragging, removing and a widget's own options act on the
 * list chosen, the other one left as it was; the tray icons are not offered for the other displays,
 * with the reason on their card; opened at a widget of another display's bar, the window shows that
 * list with it selected; an empty list says so; and "Restaurar padrões" leaves both lists alone.
 */
// Behind scripts/no-effects.ts: the settings' Add page mounts the widgets' previews.
const own = ownProcess(import.meta.path, { walls: "renderer" });
let r: TestRenderer;
let appData = "";
let config: (typeof import("../src/config"))["config"];
let bars: typeof import("../src/gallery/bars");
let setGalleryPage: (typeof import("../src/gallery/Gallery"))["setGalleryPage"];
let editWidgetSettings: (typeof import("../src/widgets/settings"))["editWidgetSettings"];
let getWidget: (typeof import("../src/widgets/registry"))["getWidget"];
let t: (typeof import("../src/i18n"))["t"];

const json = (v: unknown) => JSON.stringify(v);
const ROW = "gallery-widget:";

/** The rows "Na barra" shows, top to bottom, by widget id. */
async function rows() {
  const s = await r.waitForIdle();
  return s.nodes
    .filter((n) => n.kind === "pressable" && n.id.startsWith(ROW))
    .sort((a, b) => a.y - b.y)
    .map((n) => n.id.slice(ROW.length));
}

async function texts() {
  return new Set((await r.waitForIdle()).nodes.filter((n) => n.kind === "text").map((n) => n.text));
}

/** The count beside a page's name in the navigation. */
async function navCount(title: string) {
  const s = await r.waitForIdle();
  const name = s.nodes.find((n) => n.kind === "text" && n.text === title && n.x < 220)!;
  const item = name.id.slice(0, name.id.lastIndexOf("/"));
  return s.nodes.find((n) => n.kind === "text" && n.id.startsWith(`${item}/`) && /^\d+$/.test(n.text))?.text;
}

async function click(text: string) {
  const node = r.getByText(text, { exact: true });
  await node.waitFor();
  await node.click();
  await r.waitForIdle();
}

/** The `at`th button on the row of setting `label`. */
async function press(label: string, at: number) {
  const s = await r.waitForIdle();
  const name = s.nodes.find((n) => n.kind === "text" && n.text === label)!;
  const buttons = s.nodes.filter((n) => n.kind === "pressable" && n.x > name.x && Math.abs(n.y + n.height / 2 - (name.y + name.height / 2)) < 24).sort((a, b) => a.x - b.x);
  await r.getById(buttons[at]!.id).click();
  await r.waitForIdle();
}

async function search(text: string) {
  const input = r.locator((n) => n.kind === "input", "the search");
  await input.waitFor();
  await input.fill(text);
  await r.waitForIdle();
}

/** On "Adicionar", the card of `type` alone (searched by its name), and its add button. */
async function card(type: string) {
  await search(getWidget(type)!.name);
  const button = r.locator((n) => n.kind === "pressable" && n.id.startsWith("gallery-scroll:add/") && n.id.endsWith(`/k:${type}/1/1`), type);
  await button.waitFor();
  return button;
}

const others = () => config.secondaryWidgets!.map((w) => w.id);

beforeAll(async () => {
  if (!own) return;
  appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-lists-"));
  process.env.APPDATA = appData;
  const { createTestRenderer } = await import("@tarve/core");
  await import("../src/widgets/builtin");
  ({ config } = await import("../src/config"));
  bars = await import("../src/gallery/bars");
  ({ editWidgetSettings } = await import("../src/widgets/settings"));
  ({ getWidget } = await import("../src/widgets/registry"));
  ({ t } = await import("../src/i18n"));
  const gallery = await import("../src/gallery/Gallery");
  setGalleryPage = gallery.setGalleryPage;
  setGalleryPage("placed");
  gallery.prepareGallery();
  r = await createTestRenderer(gallery.GalleryView, { headless: true, renderer: "cpu", renderAfterHandlers: false });
}, 60_000);
afterAll(() => {
  r?.close();
  if (appData) rmSync(appData, { recursive: true, force: true });
});

test.if(own)("with one display, the widgets' pages show the main bar's widgets and no switch, whatever the choice", async () => {
  for (const multiMonitor of ["primary", "all"] as const) {
    config.multiMonitor = multiMonitor;
    expect(await rows()).toEqual(config.widgets.map((w) => w.id));
    expect((await texts()).has(t("gallery.otherDisplays"))).toBe(false);
  }
  expect(config.secondaryWidgets).toBeNull();
}, 60_000);

test.if(own)("with a second display, the switch shows the other displays' widgets, and adding, counting, moving, dragging, removing and their options act on them alone", async () => {
  const main = json(config.widgets);
  bars.displays.count = 2;
  config.multiMonitor = "all";
  expect((await texts()).has(t("gallery.otherDisplays"))).toBe(true);
  expect(await navCount(t("gallery.onTheBar"))).toBe(String(config.widgets.length));

  // First opened: they start as those bars do.
  await click(t("gallery.otherDisplays"));
  expect(config.secondaryWidgets!.map((w) => w.type)).toEqual(["start", "apps", "tray-clock"]);
  expect(await rows()).toEqual(others());
  expect(await navCount(t("gallery.onTheBar"))).toBe("3");

  // Added there, counted there, and its options open.
  setGalleryPage("add");
  await (await card("tray-status")).click();
  await r.waitForIdle();
  expect(config.secondaryWidgets!.map((w) => w.type)).toEqual(["start", "apps", "tray-clock", "tray-status"]);
  expect((await texts()).has(t("gallery.onTheBarCount", { placed: 1 }))).toBe(true);
  // The tray icons stay on the main bar: not added, and the card says why.
  await (await card("tray")).click();
  expect((await texts()).has(t("gallery.trayOnMainBar"))).toBe(true);
  expect(config.secondaryWidgets!.some((w) => w.type === "tray")).toBe(false);
  // On the main bar's list they are offered.
  await click(t("settings.mainDisplay"));
  expect((await texts()).has(t("gallery.trayOnMainBar"))).toBe(false);
  await click(t("gallery.otherDisplays"));
  await search("");

  setGalleryPage("placed");
  const added = config.secondaryWidgets!.at(-1)!.id;
  expect(await rows()).toEqual(others());
  await r.getById(ROW + added).click();
  expect((await texts()).has(getWidget("tray-status")!.name)).toBe(true);

  // Ordem na barra: earlier, later.
  await press(t("widgetSettings.order"), 0);
  expect(others().indexOf(added)).toBe(2);
  expect(await rows()).toEqual(others());

  const [first, , , last] = others();
  await r.getById(ROW + first).dragTo(r.getById(ROW + last!));
  await r.waitForIdle();
  expect(others().at(-1)).toBe(first);
  expect(await rows()).toEqual(others());

  // A widget's own option: the other displays' Start alone changes.
  await r.getById(ROW + config.secondaryWidgets!.find((w) => w.type === "start")!.id).click();
  await click("Windows");
  expect(config.secondaryWidgets!.find((w) => w.type === "start")!.config.look).toBe("windows");

  await r.getById(ROW + added).click();
  await click(t("widgetSettings.remove"));
  expect(others()).not.toContain(added);
  expect(await rows()).toEqual(others());

  expect(json(config.widgets)).toBe(main);
  await click(t("settings.mainDisplay"));
  expect(await rows()).toEqual(config.widgets.map((w) => w.id));
}, 120_000);

test.if(own)("opened at a widget of another display's bar, the window shows that list with it selected", async () => {
  const widget = config.secondaryWidgets![1]!;
  expect(bars.shownList()).toBe("main");
  // As a bar asks the main one (runtime/bar.ts "settings"): the widget, then the page.
  editWidgetSettings(widget.id);
  setGalleryPage("placed");
  expect(await rows()).toEqual(others());
  // Its name on its row and over its options.
  const s = await r.waitForIdle();
  expect(s.nodes.filter((n) => n.kind === "text" && n.text === getWidget(widget.type)!.name).length).toBe(2);
}, 60_000);

test.if(own)("an empty list of the other displays says so", async () => {
  const kept = config.secondaryWidgets;
  config.secondaryWidgets = [];
  expect((await texts()).has(t("gallery.otherDisplaysEmpty"))).toBe(true);
  config.secondaryWidgets = kept;
  expect(await rows()).toEqual(others());
}, 60_000);

test.if(own)("Restore defaults leaves both lists alone", async () => {
  const main = json(config.widgets);
  const second = json(config.secondaryWidgets);
  setGalleryPage("system");
  await click(t("settings.restore"));
  expect(json(config.widgets)).toBe(main);
  expect(json(config.secondaryWidgets)).toBe(second);
  expect(config.multiMonitor).toBe("primary");
  setGalleryPage("placed");
  expect((await texts()).has(t("gallery.otherDisplays"))).toBe(false);
  expect(await rows()).toEqual(config.widgets.map((w) => w.id));
}, 60_000);
