import { afterAll, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRenderer } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * The settings window opened from a bar (src/gallery/Gallery.tsx openGalleryAt): only the main bar's
 * process has the window and its state. A panel's Customise on another display's bar asks the main
 * one for the Panels page at that panel and sets nothing of the window in its own process ("bar");
 * the main one, told so, sets the Panels page at that panel, held unseen, before the window opens,
 * and the page shows with the panel's section at its top ("main").
 */
const own = ownProcess(import.meta.path, { walls: "renderer", variants: ["bar", "main"] });
const variant = process.env.WINDOWSBAR_OWN_VARIANT;
let appData = "";
let r: TestRenderer | undefined;

if (own) {
  appData = mkdtempSync(join(tmpdir(), "windowsbar-settings-from-bar-"));
  process.env.APPDATA = appData;
}
afterAll(() => {
  r?.close();
  if (appData) rmSync(appData, { recursive: true, force: true });
});

test.if(own && variant === "bar")("Customise on a panel of another display's bar asks the main bar for the Panels page at that panel, and sets nothing here", async () => {
  const bar = await import("../src/runtime/bar");
  mock.module("../src/runtime/bar", () => ({ ...bar, barDisplay: { x: 1920, y: 0 }, mainBar: false }));
  const channel = await import("../src/runtime/bar-channel");
  const told: unknown[] = [];
  mock.module("../src/runtime/bar-channel", () => ({ ...channel, letMainToFront: () => {}, tellMain: (message: { type: string }) => message.type === "settings" && told.push(message) }));
  const { setGalleryOpener } = await import("../src/dock/widget-menu");
  const { pageHeld, pageScrollId } = await import("../src/gallery/Gallery");
  const { panelsPageState } = await import("../src/gallery/Panels");
  const { openPanelSettings } = await import("../src/panels/options");
  // As main.tsx in another display's bar: the settings asked of the main one.
  setGalleryOpener(
    (widget) => channel.tellMain({ type: "settings", page: "placed", widget }),
    (page) => channel.tellMain({ type: "settings", page: page ?? "appearance" }),
  );
  const before = { page: pageScrollId(), held: pageHeld(), panel: panelsPageState.panel };
  openPanelSettings("disks");
  expect(told).toEqual([{ type: "settings", page: "panels", panel: "disks" }]);
  expect({ page: pageScrollId(), held: pageHeld(), panel: panelsPageState.panel }).toEqual(before);
});

test.if(own && variant === "main")("the main bar, asked for a panel, opens the window on the Panels page at it, unseen until its section is at the top", async () => {
  const { createTestRenderer } = await import("@tarve/core");
  const { GalleryView, galleryTarget, openGalleryAt, pageHeld, pageScrollId, prepareGallery, setGalleryWindow } = await import("../src/gallery/Gallery");
  const { panelsPageState } = await import("../src/gallery/Panels");
  // What a bar may send that is not the window's reads as nothing.
  expect(galleryTarget({ page: "toString", panel: "nope", widget: 3 as never })).toEqual({ page: "placed", widget: undefined, panel: undefined });

  let opened = 0;
  setGalleryWindow(() => opened++);
  // As main.tsx gets it (runtime/bar.ts "settings"), the window then opening.
  openGalleryAt(galleryTarget({ page: "panels", panel: "disks" }));
  expect(opened).toBe(1);
  expect({ page: pageScrollId(), held: pageHeld(), panel: panelsPageState.panel }).toEqual({ page: "gallery-scroll:panels", held: true, panel: "disks" });

  // The window's first frame: the page held unseen (Gallery.tsx) until the panel's section is at its top.
  prepareGallery();
  r = await createTestRenderer(GalleryView, { headless: true, renderer: "cpu", renderAfterHandlers: false });
  const s = await r.waitFor((snapshot) => (!pageHeld() && snapshot.nodes.some((n) => n.id === "pn-content") ? snapshot : null), { timeout: 10_000 });
  const settled = await r.waitForIdle();
  const area = settled.nodes.find((n) => n.kind === "scroll" && n.id.startsWith("gallery-scroll:"))!;
  const section = settled.nodes.find((n) => n.id === "pn-content")!;
  expect(s.nodes.some((n) => n.id === "gallery-scroll:panels")).toBe(true);
  expect({ page: area.id, scrolled: (area.scrollY ?? 0) > 0, top: Math.round(section.y - area.y), panel: panelsPageState.panel }).toEqual({ page: "gallery-scroll:panels", scrolled: true, top: 0, panel: "disks" });
}, 60_000);
