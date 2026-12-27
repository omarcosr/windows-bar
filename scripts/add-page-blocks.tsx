/**
 * How long the settings' "Adicionar" page holds the JS thread as it comes up (every widget's
 * preview mounts), and a read of the Recycle Bin, as each change of the bin brings: the CPU time of
 * the longest stretch the thread spent without getting back to its event loop. CPU time, not the
 * clock, since a loaded machine stretches the clock: the thread's cycles (QueryThreadCycleTime) at
 * each tick of a 4 ms timer, in ms at the rate a busy spin measures. Each stretch also counts the
 * up to 4 ms before it, and lists the native calls that held the thread (ffi.ts).
 *
 * As settings-idle.tsx: a sandbox APPDATA, a small window taken over as the dock window (floating,
 * no AppBar), the settings window opened from it on Appearance; then the Add page is shown `--runs`
 * times, its previews let go in between as closing the window does (main.tsx). The running bar,
 * Explorer's taskbar and the mouse are left alone.
 *
 *   bun scripts/add-page-blocks.tsx [--runs 3] [--out <dir>]
 *
 * REAL, not behind scripts/no-effects.ts: it times the thread with native calls the walls would
 * answer with nothing, and the Add page mounts every widget's preview on this machine's services.
 * A script, never run by `bun test`; run it only when asked.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "add-page-blocks");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });
const RUNS = Number(arg("--runs") ?? 3);

const { createApp, View, Window } = await import("@tarve/core");
const { dlopen } = await import("bun:ffi");
const { configDir } = await import("../src/config");
if (!configDir.toLowerCase().startsWith(process.env.APPDATA.toLowerCase())) throw new Error(`config outside the sandbox: ${configDir}`);
const { takeHeld } = await import("../src/native/ffi");
// Every widget, as main.tsx registers them.
await import("../src/widgets/builtin");
const { GalleryView, PREVIEW_PREFIX, prepareGallery, releaseGallery, setGalleryPage } = await import("../src/gallery/Gallery");
const { allWidgets } = await import("../src/widgets/registry");
const { shelfScroll } = await import("../src/gallery/Widgets");
const { disposeWidget } = await import("../src/widgets/host");
const { recyclePoller } = await import("../src/services/actions-state");
const { DockWindow } = await import("../src/native/dock-window");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const k32 = dlopen("kernel32.dll", { QueryThreadCycleTime: { args: ["i64", "ptr"], returns: "i32" } }).symbols;
const cycleBuf = new BigUint64Array(1);
/** This thread's cycles so far (-2: GetCurrentThread's pseudo handle). */
const cycles = () => (k32.QueryThreadCycleTime(-2n, cycleBuf), cycleBuf[0]!);

/** Cycles per ms of CPU time: the least preempted of a few short busy spins. */
function cyclesPerMs() {
  let best = 0;
  for (let i = 0; i < 12; i++) {
    const c0 = cycles();
    const t0 = performance.now();
    while (performance.now() - t0 < 15);
    best = Math.max(best, Number(cycles() - c0) / (performance.now() - t0));
  }
  return best;
}

type Held = { name: string; ms: number };
type Block = { cpuMs: number; wallMs: number; held: Held[] };

/** The longest stretch, in CPU time, while `during` runs and for `ms` after it began. */
async function longestBlock(rate: number, ms: number, during: () => void): Promise<Block & { totalCpuMs: number }> {
  let longest: Block = { cpuMs: 0, wallMs: 0, held: [] };
  let total = 0;
  let lastCycles = cycles();
  let lastTime = performance.now();
  takeHeld();
  const tick = () => {
    const c = cycles();
    const now = performance.now();
    const cpuMs = Number(c - lastCycles) / rate;
    const held = takeHeld().filter((h) => h.ms >= 1).map((h) => ({ name: h.name, ms: Math.round(h.ms) }));
    total += cpuMs;
    if (cpuMs > longest.cpuMs) longest = { cpuMs, wallMs: now - lastTime, held: held.sort((a, b) => b.ms - a.ms).slice(0, 5) };
    lastCycles = c;
    lastTime = now;
  };
  const timer = setInterval(tick, 4);
  during();
  await sleep(ms);
  clearInterval(timer);
  tick();
  return { cpuMs: +longest.cpuMs.toFixed(1), wallMs: Math.round(longest.wallMs), held: longest.held, totalCpuMs: Math.round(total) };
}

function FakeDock() {
  return (
    <Window title="add-page-blocks dock" width={300} height={56} frameless chrome="none" resizable={false} skipTaskbar level="alwaysOnTop">
      <View style={{ width: 300, height: 56, background: "#1b2230" }} />
    </Window>
  );
}

const app = createApp(FakeDock, { renderer: "auto", msaa: 8, maxFps: null, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) });
await app.ready;
const dock = DockWindow.attach(app, { mode: "floating", align: "center", reserveSpace: false, hideNativeTaskbar: false, bottomMargin: 8, stripOverlap: 0, barHeight: 56, edge: "bottom" });
dock.setContentSize(300, 56);
// The dock's own start (its watchdog) is not the window's.
await sleep(1500);
setGalleryPage("appearance");
let gallery!: ReturnType<typeof app.openWindow>;
const rate = cyclesPerMs();
// The window's first opening in the process, on Appearance, as the bar's "Settings" opens it (main.tsx).
const first = await longestBlock(rate, 2500, () => {
  prepareGallery();
  gallery = app.openWindow(GalleryView, { id: "gallery", msaa: 8, closeBehavior: "exit", pointerEvents: true });
  void gallery.ready.then(() => gallery.activate());
});
console.log(JSON.stringify({ step: "settings, first opening", ...first }));
// Back to Appearance from another page: its pictures drawn again, of the wallpaper read.
setGalleryPage("position");
await sleep(500);
const back = await longestBlock(rate, 1500, () => setGalleryPage("appearance"));
console.log(JSON.stringify({ step: "settings, back to appearance", ...back }));

const guard = setTimeout(() => {
  console.error("add-page-blocks: timed out");
  process.exit(2);
}, 30_000 + RUNS * 20_000);
try {
  for (let run = 1; run <= RUNS; run++) {
    await gallery.stats({ reset: true });
    const block = await longestBlock(rate, 3000, () => setGalleryPage("add"));
    const stats = await gallery.stats();
    console.log(JSON.stringify({ step: `add page, opening ${run}`, ...block, updates: stats.js.update.count, updateMaxMs: Math.round(stats.js.update.max) }));
    // A jump to the end (the scroll bar dragged), then back to the top.
    for (const y of ["end", "start"] as const) {
      const jump = await longestBlock(rate, 1500, () => shelfScroll.ref.current?.scrollTo({ y }));
      console.log(JSON.stringify({ step: `add page, scrolled to the ${y}`, ...jump }));
    }
    // The wheel spun fast: 100 px a notch, 30 notches a second, down to the end and back up.
    for (const down of [true, false]) {
      await gallery.stats({ reset: true });
      const wheel = await longestBlock(rate, 4500, () => {
        let y = down ? 0 : 6000;
        const notch = setInterval(() => {
          y += down ? 100 : -100;
          shelfScroll.ref.current?.scrollTo({ y: Math.max(0, y) });
          if (y <= 0 || y >= 6000) clearInterval(notch);
        }, 33);
      });
      const stats = await gallery.stats();
      console.log(JSON.stringify({ step: `add page, wheeled ${down ? "down" : "up"}`, ...wheel, updates: stats.js.update.count, updateMaxMs: Math.round(stats.js.update.max) }));
    }
    setGalleryPage("appearance");
    await sleep(1000);
    // Closing the window lets the previews go (main.tsx): the next opening mounts them again.
    for (const w of allWidgets()) disposeWidget(PREVIEW_PREFIX + w.type);
    await sleep(500);
  }
  for (let run = 1; run <= RUNS; run++) {
    let release = () => {};
    const block = await longestBlock(rate, 1500, () => (release = recyclePoller.acquire()));
    release();
    console.log(JSON.stringify({ step: `recycle bin read ${run}`, ...block }));
  }
} finally {
  clearTimeout(guard);
  gallery.close();
  releaseGallery();
  dock.dispose();
  app.close();
}
process.exit(0);
