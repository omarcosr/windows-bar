/**
 * What the settings window (src/gallery/Gallery.tsx) costs while nobody touches it, page by page.
 * As the bar opens it (main.tsx): a small window taken over as the dock window (DockWindow.attach:
 * floating, no AppBar, Explorer's taskbar left alone), with the dock's renderer options, and the
 * settings window opened from it with `openWindow` on Appearance once the GPU is up, its pictures
 * made of the wallpaper. The config lives in a sandbox APPDATA, with the bar's material, mode and
 * acrylic as given. It shows each page, each Panels tab and each placed widget's options, each
 * while the window is resized by a pixel (a whole layout with the page's new nodes in it, which
 * once left Tarve's loop spinning: docs/tarve-gaps.md), then the window covered by another one,
 * and minimised; after each settles it counts, over a quiet
 * stretch, the frames the window painted, the app updates, and the CPU time of the process and of
 * Tarve's native window thread. Judged by those counts, not by the clock: a page passes when it
 * paints at most MAX_FPS frames a second (a live value may change), and the window thread, and the
 * process over what it used before the settings window opened, take at most MAX_CPU of the stretch
 * (the process LIVE_CPU on the Processor tab, whose preview samples live).
 *
 *   bun scripts/settings-idle.tsx [--out <dir>] [--material light] [--mode full] [--acrylic on|off]
 *                                 [--pages appearance,panels:home,…] [--quiet <ms>]
 *
 * Exits 1 when a page fails. Its two windows are its own; the running bar and the mouse are left alone.
 *
 * REAL, not behind scripts/no-effects.ts: it measures this machine's CPU time through the native
 * calls the walls would answer with nothing, and the settings pages it shows mount the widgets'
 * previews on this machine's services. A script, never run by `bun test`; run it only when asked.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "settings-idle");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp, View, Window } = await import("@tarve/core");
type AppHandle = import("@tarve/core").AppHandle;
const { windowThreadMs } = await import("./window-thread");
const { config, configDir } = await import("../src/config");
if (!configDir.toLowerCase().startsWith(process.env.APPDATA.toLowerCase())) throw new Error(`config outside the sandbox: ${configDir}`);
const { GalleryView, prepareGallery, releaseGallery, setGalleryPage } = await import("../src/gallery/Gallery");
const { panelsPageState } = await import("../src/gallery/Panels");
const { editWidgetSettings } = await import("../src/widgets/settings");
const { DockWindow } = await import("../src/native/dock-window");
const { setWindowPosOffThread, windowRect } = await import("../src/native/win32");
type GalleryPage = import("../src/gallery/Gallery").GalleryPage;
type BarMaterial = import("../src/config").BarMaterial;
type HWND = Parameters<typeof windowRect>[0];

/** Frames a second a quiet stretch may paint: a clock or a sampled value may change. */
const MAX_FPS = 2;
/** Share of the stretch's time the window thread, and the process over its baseline, may spend on the CPU. */
const MAX_CPU = 0.03;
/** The process's share on the Processor tab, whose preview samples as the panel does on the dock (the system every 1.5 s, the process list every 2 s) and paints each sample. */
const LIVE_CPU = 0.05;
// Long enough that a few 15.6 ms CPU ticks and the baseline's own swings stay under MAX_CPU.
const QUIET_MS = Number(arg("--quiet") ?? 9000);
const SETTLE_MS = 2500;

config.material = (arg("--material") ?? "light") as BarMaterial;
config.mode = (arg("--mode") ?? "full") as typeof config.mode;
config.acrylic = (arg("--acrylic") ?? "on") !== "off";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cpuMs = () => {
  const c = process.cpuUsage();
  return (c.user + c.system) / 1000;
};

function FakeDock() {
  return (
    <Window title="settings-idle dock" width={300} height={56} frameless chrome="none" resizable={false} skipTaskbar level="alwaysOnTop">
      <View style={{ width: 300, height: 56, background: "#1b2230" }} />
    </Window>
  );
}

// The dock's renderer options (main.tsx); the settings window inherits them.
const app = createApp(FakeDock, { renderer: "auto", msaa: 8, maxFps: null, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) });
await app.ready;
// Floating and reserving nothing: Explorer's taskbar and the running bar's place are left alone.
const dock = DockWindow.attach(app, { mode: "floating", align: "center", reserveSpace: false, hideNativeTaskbar: false, bottomMargin: 8, stripOverlap: 0, barHeight: 56, edge: "bottom" });
dock.setContentSize(300, 56);
await sleep(SETTLE_MS);
// What the process costs with no settings window: the dock's own timers, the imported services.
const idle = await stretch();
const baseline = { share: idle.cpu / idle.wall, threadMs: Math.round(idle.thread) };

// As openGallery in main.tsx.
setGalleryPage("appearance");
prepareGallery();
const gallery = app.openWindow(GalleryView, { id: "gallery", msaa: 8, closeBehavior: "exit", pointerEvents: true });
await gallery.ready;
gallery.activate();

type Step = { name: string; enter: () => void; maxCpu: number };
const page = (p: GalleryPage, also?: () => void, name: string = p, maxCpu = MAX_CPU): Step => ({
  name,
  enter: () => {
    setGalleryPage(p);
    also?.();
  },
  maxCpu,
});
const steps: Step[] = [
  page("appearance"),
  page("position"),
  page("icons"),
  page("alerts"),
  ...(["processor", "disks", "quick", "home"] as const).map((id) => page("panels", () => (panelsPageState.panel = id), `panels:${id}`, id === "processor" ? LIVE_CPU : MAX_CPU)),
  page("system"),
  ...config.widgets.map((w) => page("placed", () => editWidgetSettings(w.id), `placed:${w.type}`)),
  page("add"),
];
const only = arg("--pages")?.split(",");
const chosen = only ? steps.filter((s) => only.includes(s.name)) : steps;

/** CPU ms of the process and of Tarve's window thread over a quiet stretch from now, and its length. */
async function stretch() {
  const cpu0 = cpuMs();
  const thread0 = windowThreadMs();
  const t0 = performance.now();
  await sleep(QUIET_MS);
  return { cpu: cpuMs() - cpu0, thread: windowThreadMs() - thread0, wall: performance.now() - t0 };
}

/**
 * frames: presented; frameRuns: frames begun, presented or not (Tarve keeps the last 600);
 * extraShare: the process's CPU share over what it used with no settings window (`baseline`).
 */
type Reading = { name: string; frames: number; frameRuns: number; updates: number; updateMaxMs: number; cpuMs: number; extraShare: number; windowThreadMs: number; activeMotions: number; ok: boolean };
const readings: Reading[] = [];

/** Frames and app updates of the settings window, and CPU time, over a quiet stretch from now. */
async function quiet(name: string, maxCpu = MAX_CPU, handle: AppHandle = gallery) {
  await handle.stats({ reset: true });
  const before = (await handle.inspect()).frames;
  const { cpu, thread, wall } = await stretch();
  const snap = await handle.inspect();
  const stats = await handle.stats();
  const reading: Reading = {
    name,
    frames: snap.frames - before,
    frameRuns: stats.native.phases?.frame.count ?? 0,
    updates: stats.js.update.count,
    updateMaxMs: Math.round(stats.js.update.max),
    cpuMs: Math.round(cpu),
    extraShare: +((cpu - baseline.share * wall) / wall).toFixed(3),
    windowThreadMs: Math.round(thread),
    activeMotions: snap.activeMotions,
    ok: false,
  };
  const maxFrames = MAX_FPS * (wall / 1000);
  reading.ok = reading.frames <= maxFrames && reading.frameRuns <= maxFrames && reading.extraShare <= maxCpu && thread / wall <= MAX_CPU;
  readings.push(reading);
  console.log(reading.ok ? "PASS" : "FAIL", JSON.stringify(reading));
  return reading;
}

const guard = setTimeout(
  () => {
    console.error("settings-idle: timed out");
    process.exit(2);
  },
  60_000 + (chosen.length + 3) * (SETTLE_MS + QUIET_MS + 2000),
);

const SWP_NOMOVE = 0x2;
const SWP_NOZORDER = 0x4;
const SWP_NOACTIVATE = 0x10;
const galleryHwnd = () => Number(gallery.nativeHandle()) as HWND;

let failed: Reading[] = [];
try {
  console.log(JSON.stringify({ material: config.material, mode: config.mode, acrylic: config.acrylic, quietMs: QUIET_MS, baselineShare: +baseline.share.toFixed(3), baselineThreadMs: baseline.threadMs }));
  let grow = 1;
  for (const step of chosen) {
    // Each page comes up while the window is resized by a pixel, as on opening, a snap or a DPI
    // change: a whole layout with the page's new nodes in it.
    const r = windowRect(galleryHwnd());
    grow = -grow;
    void setWindowPosOffThread(galleryHwnd(), 0, 0, 0, r.right - r.left + grow, r.bottom - r.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
    step.enter();
    await sleep(SETTLE_MS);
    await quiet(step.name, step.maxCpu);
  }
  if (!only) {
    // Shown under another window over its whole place, then minimised, on the first page.
    setGalleryPage("appearance");
    await sleep(SETTLE_MS);
    const cover = app.openWindow(
      () => (
        <Window title="settings-idle cover" width={1100} height={820}>
          <View style={{ flex: 1, background: "#202020" }} />
        </Window>
      ),
      { id: "cover" },
    );
    await cover.ready;
    cover.activate();
    const r = windowRect(galleryHwnd());
    await setWindowPosOffThread(Number(cover.nativeHandle()) as HWND, 0, r.left - 30, r.top - 30, r.right - r.left + 60, r.bottom - r.top + 60, SWP_NOZORDER | SWP_NOACTIVATE);
    await sleep(SETTLE_MS);
    await quiet("appearance:covered");
    cover.close();
    gallery.minimize();
    await sleep(SETTLE_MS);
    await quiet("appearance:minimised");
  }
  failed = readings.filter((r) => !r.ok);
  console.log(`${readings.length - failed.length}/${readings.length} idle pages passed${failed.length ? `; failed: ${failed.map((r) => r.name).join(", ")}` : ""}`);
} finally {
  clearTimeout(guard);
  gallery.close();
  releaseGallery();
  dock.dispose();
  app.close();
}
process.exit(failed.length ? 1 : 0);
