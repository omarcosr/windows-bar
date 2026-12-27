import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppHandle } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * The settings window on screen, as the bar opens it (main.tsx, shell events running), with real
 * windows over it: the seconds clock's preview on "Adicionar" moves while the window can be seen,
 * whatever covers the bar, and stops while another window covers it, moving again when the cover
 * goes away with no window coming to the front. Opens four windows of its own; the running bar and
 * the mouse are left alone.
 *
 * Real, not behind scripts/no-effects.ts: its windows are on screen and the shell's hooks run, as
 * the bar's; the settings' Add page mounts every widget's preview with this machine's services.
 * `bun test` runs it only when asked (WINDOWSBAR_REAL_TESTS=1).
 */
const own = ownProcess(import.meta.path, { real: "windows on screen, the shell's hooks, the widgets' previews unwalled" });
let appData = "";
let app: AppHandle;
let gallery: AppHandle;
let unfollow = () => {};
let mountWidget: (typeof import("../src/widgets/host"))["mountWidget"];
let setDockCovered: (typeof import("../src/services/poller"))["setDockCovered"];
let win32: typeof import("../src/native/win32");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hwnd = (window: AppHandle) => Number(window.nativeHandle()) as Parameters<typeof win32.windowRect>[0];
const shown = () => (mountWidget({ id: "preview:clocks-clock", type: "clocks-clock", config: {} })!.state as { now: Date }).now.getTime();

/** Whether the seconds clock's preview moves within a second and a half. */
async function moves() {
  const before = shown();
  await sleep(1600);
  return shown() !== before;
}

async function open(title: string, width: number, height: number) {
  const { View, Window } = await import("@tarve/core");
  const window = app.openWindow(
    () => (
      <Window title={title} width={width} height={height}>
        <View style={{ flex: 1, background: "#202020" }} />
      </Window>
    ),
    { id: title },
  );
  await window.ready;
  window.activate();
  return window;
}

beforeAll(async () => {
  if (!own) return;
  appData = mkdtempSync(join(tmpdir(), "windowsbar-preview-sight-"));
  process.env.APPDATA = appData;
  const { createApp, View, Window } = await import("@tarve/core");
  await import("../src/widgets/builtin");
  const { GalleryView, followGallerySight, prepareGallery, setGalleryPage } = await import("../src/gallery/Gallery");
  ({ mountWidget } = await import("../src/widgets/host"));
  ({ setDockCovered } = await import("../src/services/poller"));
  win32 = await import("../src/native/win32");
  (await import("../src/native/shell-events")).startShellEvents(() => {});
  app = createApp(
    () => (
      <Window title="preview-sight" width={160} height={60} frameless skipTaskbar>
        <View style={{ flex: 1, background: "#1b2230" }} />
      </Window>
    ),
    { renderer: "auto", closeBehavior: "exit" },
  );
  await app.ready;
  setGalleryPage("add");
  prepareGallery();
  gallery = app.openWindow(GalleryView, { id: "gallery", pointerEvents: true });
  unfollow = followGallerySight(gallery);
  await gallery.ready;
  gallery.activate();
  await sleep(3000);
}, 60_000);
afterAll(() => {
  unfollow();
  app?.close();
  if (appData) rmSync(appData, { recursive: true, force: true });
});

test.if(own)("a preview's clock moves while the window can be seen, whatever covers the bar", async () => {
  expect(await moves()).toBe(true);
  setDockCovered(true);
  try {
    expect(await moves()).toBe(true);
  } finally {
    setDockCovered(false);
  }
}, 60_000);

test.if(own)("a preview's clock stops under a window and moves once it closes, with no window coming to the front", async () => {
  expect(await moves()).toBe(true);

  // A window over the whole of it, in front.
  const r = win32.windowRect(hwnd(gallery));
  const cover = await open("preview-sight cover", 1100, 820);
  await win32.setWindowPosOffThread(hwnd(cover), 0, r.left - 30, r.top - 30, r.right - r.left + 60, r.bottom - r.top + 60, 0x4 | 0x10 /* SWP_NOZORDER | SWP_NOACTIVATE */);
  await sleep(300);
  expect(await moves()).toBe(false);

  // Another window takes the focus; then the cover closes and no window comes to the front.
  const other = await open("preview-sight other", 160, 90);
  try {
    await sleep(300);
    expect(await moves()).toBe(false);
    cover.close();
    await cover.closed;
    await sleep(300);
    expect(await moves()).toBe(true);
  } finally {
    other.close();
  }
}, 60_000);

test.if(own)("the Panels page's preview lets its panel go while the window is covered or minimized, and takes it back at once when seen", async () => {
  const { Text } = await import("@tarve/core");
  const panels = await import("../src/gallery/Panels");
  const { setGalleryPage } = await import("../src/gallery/Gallery");
  let held = 0;
  const real = panels.panelPreviews.disks;
  panels.panelPreviews.disks = () => ({ id: "disks", width: 300, acquire: () => (held++, () => void held--), View: () => <Text>disks</Text> });
  const state = () => ({ held, shown: panels.panelsPreviewId() });
  panels.panelsPageState.panel = "disks";
  setGalleryPage("panels");
  try {
    await sleep(1500);
    expect(state()).toEqual({ held: 1, shown: "disks" });

    // A window over the whole of it, in front; then it closes.
    const r = win32.windowRect(hwnd(gallery));
    const cover = await open("preview-sight panels cover", 1100, 820);
    await win32.setWindowPosOffThread(hwnd(cover), 0, r.left - 30, r.top - 30, r.right - r.left + 60, r.bottom - r.top + 60, 0x4 | 0x10 /* SWP_NOZORDER | SWP_NOACTIVATE */);
    await sleep(400);
    expect(state()).toEqual({ held: 0, shown: "" });
    cover.close();
    await cover.closed;
    await sleep(400);
    expect(state()).toEqual({ held: 1, shown: "disks" });

    // Minimized, then shown again.
    gallery.minimize();
    await sleep(600);
    expect(state()).toEqual({ held: 0, shown: "" });
    gallery.show();
    await sleep(600);
    expect(state()).toEqual({ held: 1, shown: "disks" });
  } finally {
    panels.panelPreviews.disks = real;
    setGalleryPage("add");
  }
}, 60_000);
