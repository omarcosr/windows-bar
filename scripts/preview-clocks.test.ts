import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestRenderer } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * A clock's preview on the settings' "Adicionar" page shows the time while its card is in view and
 * the window can be seen, moved by the shared clock's wake; out of view, or with the window
 * covered, nothing moves it, and it catches up once it is seen again. The clock is Bun's, set by
 * hand (setSystemTime stops it).
 */
// Behind scripts/no-effects.ts: it mounts widgets and the settings' Add page.
const own = ownProcess(import.meta.path, { walls: "renderer" });
let r: TestRenderer;
let appData = "";
let shelfScroll: (typeof import("../src/gallery/Widgets"))["shelfScroll"];
let seeGalleryBy: (typeof import("../src/gallery/Widgets"))["seeGalleryBy"];
let catchUpPreviews: (typeof import("../src/gallery/Widgets"))["catchUpPreviews"];
let mountWidget: (typeof import("../src/widgets/host"))["mountWidget"];

const at = (h: number, m: number, s: number, ms: number) => new Date(2026, 11, 26, h, m, s, ms);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The minutes the tray clock's preview shows, or undefined while it is not drawn. */
async function shown() {
  for (let i = 0; i < 6; i++) {
    const s = await r.waitForIdle();
    const text = s.nodes.find((n) => n.kind === "text" && n.id.includes("/k:tray-clock/0/") && /\d:\d\d/.test(n.text ?? ""))?.text;
    if (text) return /\d{1,2}:(\d\d)/.exec(text)![1];
    await sleep(100);
  }
}

/** The minutes in the preview's own state, drawn or not. */
const held = () => (mountWidget({ id: "preview:tray-clock", type: "tray-clock", config: {} })!.state as { now: Date }).now.getMinutes();

beforeAll(async () => {
  if (!own) return;
  setSystemTime(at(11, 58, 59, 600));
  appData = mkdtempSync(join(tmpdir(), "windowsbar-preview-clocks-"));
  process.env.APPDATA = appData;
  const { createTestRenderer } = await import("@tarve/core");
  await import("../src/widgets/builtin");
  const { GalleryView, prepareGallery, setGalleryPage } = await import("../src/gallery/Gallery");
  ({ shelfScroll, seeGalleryBy, catchUpPreviews } = await import("../src/gallery/Widgets"));
  ({ mountWidget } = await import("../src/widgets/host"));
  setGalleryPage("add");
  prepareGallery();
  r = await createTestRenderer(GalleryView, { headless: true, renderer: "cpu", renderAfterHandlers: false });
}, 60_000);
afterAll(() => {
  r?.close();
  setSystemTime();
  if (appData) rmSync(appData, { recursive: true, force: true });
});

test.if(own)("a clock's preview moves while in view and seen, rests otherwise and catches up", async () => {
  expect(await shown()).toBe("58");

  // In view: the minute's wake moves it.
  setSystemTime(at(11, 59, 0, 100));
  await sleep(700);
  expect(await shown()).toBe("59");

  // Out of view: nothing moves it.
  shelfScroll.ref.current!.scrollTo({ y: "end" });
  expect(await shown()).toBeUndefined();
  setSystemTime(at(12, 0, 0, 100));
  catchUpPreviews();
  await sleep(100);
  expect(held()).toBe(59);

  // Back in view: it catches up at once.
  shelfScroll.ref.current!.scrollTo({ y: "start" });
  expect(await shown()).toBe("00");

  // The window covered: nothing moves it; seen again, it catches up.
  seeGalleryBy(() => false);
  setSystemTime(at(12, 1, 0, 100));
  catchUpPreviews();
  await sleep(100);
  expect(held()).toBe(0);
  seeGalleryBy(() => true);
  catchUpPreviews();
  expect(await shown()).toBe("01");
}, 60_000);
