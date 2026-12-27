/**
 * Screenshot and frame harness for the dock's panels (src/menu/panel.tsx, src/panels/): draws each
 * panel in a standalone window on the popups' CPU renderer at the display's refresh rate (no dock,
 * no AppBar) with demo data, in the default dark material and in white pearl, and saves PNGs with
 * app.capture (physical pixels at the screen's scale). Then it measures a page change and a slider
 * drag in that window, and opening and closing the real popup window (initPanels): the intervals
 * between the frames the screen showed over the window (frame-meter.ts, DXGI Desktop Duplication),
 * the window's requestAnimationFrame timestamps, the native frame phases and the JS thread's stalls.
 *
 *   bun scripts/panel-shots.tsx                  shots + measurements
 *   --no-measure                                 shots only
 *   --out <dir>                                  default %EMPRYO_TMP%\panel-shots
 *
 * The config lives in a sandbox APPDATA under <out>, so the user's dock config is never read or written.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "panel-shots");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });
const measure = !argv.includes("--no-measure");

const { createApp, Window, View } = await import("@tarve/core");
type AppHandle = import("@tarve/core").AppHandle;
const { config } = await import("../src/config");
const { barTheme } = await import("../src/menu/popup");
const panel = await import("../src/menu/panel");
const { processorPanel, processorState } = await import("../src/panels/processor");
const { disksPanel } = await import("../src/panels/disks");
const { processDetail, processDetailWatch } = await import("../src/services/hardware-perf");
const { demoDisks, demoProcesses, demoSystem, kitPanel, still } = await import("./panel-demo");

// ---------- the window ----------

const { DESK, looksFrom } = await import("./looks");
const { lightMaterial, modeShown } = await import("../src/theme");
const looks = looksFrom(argv);
const app = createApp(
  () => (
    // On top: a covered window's frames never reach the screen, which the meter reads.
    <Window title="Panel shots" width={440} height={980} level="alwaysOnTop" theme={barTheme()} style={{ background: lightMaterial() ? DESK.white : DESK.dark }}>
      <View style={{ padding: 24, align: "start" }}>
        <panel.PanelSurface />
      </View>
    </Window>
  ),
  // As the popup window (initPanels): the popups' renderer, the display's rate, renders on store changes only.
  { debug: true, renderer: "cpu", maxFps: null, renderAfterHandlers: false, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
await app.ready;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const box = (id: string) => app.layout([id])?.[id];
const move = (x: number, y: number) => app.debug({ type: "input", action: "move", x, y });

const { windowRect } = await import("../src/native/win32");
const { qpcNow, startMeter: meterOver } = await import("./meter");
type Meter = import("./meter").Meter;
/** frame-meter.ts over a window's rectangle: the times the screen showed a new frame there. */
const startMeter = (h: AppHandle) => meterOver(windowRect(Number(h.nativeHandle()) as never));
const saved: string[] = [];
const shot = async (file: string) => {
  await sleep(700);
  const path = join(out, file);
  await app.capture(path);
  saved.push(path);
};


const guard = setTimeout(() => {
  console.error("panel-shots: timed out");
  process.exit(2);
}, 240_000);

// ---------- measurements ----------

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : NaN;
};
const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]! : NaN;
};

const { heapSize } = await import("bun:jsc");

/**
 * Frame intervals while `run` plays, over `ms`: on screen over the window (`meter`), and of `h`'s
 * requestAnimationFrame callbacks; with the native frame phases and the JS thread's stalls.
 */
async function frames(h: AppHandle, label: string, ms: number, run: () => unknown, meter?: Meter, raf = true) {
  await h.stats({ reset: true });
  const times: number[] = [];
  let on = raf;
  const tick = (t: number) => {
    times.push(t);
    if (on) h.requestAnimationFrame(tick);
  };
  if (raf) h.requestAnimationFrame(tick);
  await sleep(30);
  const start = performance.now();
  const qStart = qpcNow();
  // A 1 ms timer that came late: the JS thread was held; a heap that shrank meanwhile was collected.
  const stalls: string[] = [];
  let last = start;
  let lastHeap = heapSize();
  const watch = setInterval(() => {
    const now = performance.now();
    const heap = heapSize();
    if (now - last > 8) stalls.push(`${(last - start).toFixed(0)}ms:${(now - last).toFixed(0)}ms(heap ${((heap - lastHeap) / 1e6).toFixed(1)}MB)`);
    last = now;
    lastHeap = heap;
  }, 1);
  await run();
  await sleep(Math.max(0, ms - (performance.now() - start)));
  clearInterval(watch);
  on = false;
  await sleep(60);
  const stats = await h.stats();
  // Frames drawn for input between two vsyncs (a drag's moves) are not shown apart: within 2 ms of
  // the last one kept they count as one (measured from the last kept, or callbacks every 1.9 ms
  // would chain into one long false gap).
  const shown: number[] = [];
  for (const t of times) if (!shown.length || t - shown[shown.length - 1]! >= 2) shown.push(t);
  const gaps = shown.slice(1).map((t, i) => t - shown[i]!);
  const late = shown.slice(1).flatMap((t, i) => (t - shown[i]! > 8.4 ? [`${(t - start).toFixed(0)}ms:+${(t - shown[i]!).toFixed(1)}`] : []));
  const screen = meter ? meter.times.filter((t) => t >= qStart && t <= qStart + ms) : [];
  const screenGaps = screen.slice(1).map((t, i) => t - screen[i]!);
  const row = {
    label,
    screenFrames: screen.length,
    /** From the run's start to the first frame the screen showed over the window. */
    screenFirst: screen.length ? +(screen[0]! - qStart).toFixed(1) : NaN,
    screenMedian: +median(screenGaps).toFixed(2),
    screenP95: +p95(screenGaps).toFixed(2),
    screenMax: screenGaps.length ? +Math.max(...screenGaps).toFixed(1) : NaN,
    screenLate: screen.slice(1).flatMap((t, i) => (t - screen[i]! > 8.4 ? [`${(screen[i]! - qStart).toFixed(0)}:+${(t - screen[i]!).toFixed(0)}`] : [])).join(" "),
    rafMedian: +median(gaps).toFixed(2),
    rafP95: +p95(gaps).toFixed(2),
    rafMax: +Math.max(...gaps).toFixed(2),
    rafLate: late.join(" "),
    stalls: stalls.join(" "),
    frameP95: +(stats.native.phases?.frame.p95 ?? NaN).toFixed(2),
    nativeMax: Object.entries(stats.native.phases ?? {})
      .filter(([, p]) => p.max > 6)
      .map(([name, p]) => `${name} ${p.max.toFixed(0)}`)
      .join(" "),
    updates: stats.js.update.count,
    updateMax: +stats.js.update.max.toFixed(2),
  };
  console.log(JSON.stringify(row));
  return row;
}

/** Frames the window presents in a second while nothing is asked of it (no rAF running). */
async function idleFps(h: AppHandle, label: string) {
  await sleep(1200);
  const snap = await h.inspect();
  console.log(JSON.stringify({ label, idleFps: snap.fps, activeMotions: snap.activeMotions }));
}

try {
  const { screens } = await app.screens();
  console.log("scale", screens.map((s) => s.scale).join(","));
  const shots = !argv.includes("--measure-only");
  for (const { material, light, tag } of shots ? looks : []) {
    config.material = material;
    modeShown.light = light;
    demoSystem();
    demoProcesses();
    demoDisks();
    processorState.segment = "cpu";
    panel.previewPanel(still(processorPanel));
    move(2, 2);
    await shot(`processor-cpu-${tag}.png`);
    processorState.segment = "memory";
    await shot(`processor-memory-${tag}.png`);
    const row = box("pp-row-Code");
    if (row) move(row.x + row.borderWidth / 2, row.y + row.borderHeight / 2);
    await shot(`processor-hover-${tag}.png`);
    move(2, 2);
    panel.previewPanel(still(disksPanel));
    await shot(`disks-${tag}.png`);
    panel.previewPanel(kitPanel);
    await shot(`kit-${tag}.png`);
    panel.showPage("wifi");
    await shot(`kit-page-${tag}.png`);
  }

  // The process pages need a running program: real samples for them.
  config.material = "default";
  modeShown.light = false;
  const offProcesses = processDetailWatch.acquire();
  await sleep(4500);
  const pick = processDetail.topRam.find((p) => p.path && !/\\Windows\\/i.test(p.path)) ?? processDetail.topRam[0];
  for (const { material, light, tag } of shots ? looks : []) {
    config.material = material;
    modeShown.light = light;
    panel.previewPanel(still(processorPanel));
    if (pick) {
      processorState.selected = pick.name;
      await sleep(300);
      panel.showPage("process");
      await shot(`processor-process-${tag}.png`);
      panel.showPage("confirm");
      await shot(`processor-confirm-${tag}.png`);
    }
  }

  // Its samples (every 2 s, on the JS thread) would delay the rAF callbacks the measurements time.
  offProcesses();
  if (measure) {
    config.material = "default";
    demoSystem();
    const rows: unknown[] = [];
    // A page change and its way back, in the harness window (the same renderer as the popup).
    panel.previewPanel(still(processorPanel));
    await sleep(800);
    const meter = await startMeter(app);
    await idleFps(app, "harness, nothing moving");
    rows.push(await frames(app, "baseline: nothing moving, rAF only", 500, () => {}, meter));
    rows.push(await frames(app, "baseline: nothing moving, no rAF", 500, () => {}, meter, false));
    if (pick) processorState.selected = pick.name;
    for (let i = 0; i < 2; i++) {
      rows.push(await frames(app, `page forward #${i + 1}`, 500, () => panel.showPage("process"), meter));
      rows.push(await frames(app, `page back #${i + 1}`, 700, () => panel.backPage(), meter));
    }
    rows.push(await frames(app, "page forward, no rAF", 500, () => panel.showPage("process"), meter, false));
    rows.push(await frames(app, "page back, no rAF", 700, () => panel.backPage(), meter, false));
    rows.push(
      await frames(app, "page forward, back after 90 ms", 700, async () => {
        panel.showPage("process");
        await sleep(90);
        panel.backPage();
      }, meter),
    );
    // The slider, dragged across in steps of a few ms.
    panel.previewPanel(kitPanel);
    await sleep(800);
    const s = box("k-volume");
    if (s) {
      const y = s.y + s.borderHeight / 2;
      const x0 = s.x + 40;
      const x1 = s.x + s.borderWidth - 30;
      rows.push(
        await frames(app, "slider drag", 700, async () => {
          move(x0, y);
          app.debug({ type: "input", action: "down", x: x0, y });
          for (let i = 1; i <= 120; i++) {
            await sleep(4);
            move(x0 + ((x1 - x0) * i) / 120, y);
          }
          app.debug({ type: "input", action: "up", x: x1, y });
        }, meter),
      );
      for (const [i, x] of [x0, x0 + 90, x0 + 30].entries())
        rows.push(
          await frames(app, `slider click #${i + 1} (animated jump)`, 400, () => {
            move(x, y);
            app.debug({ type: "input", action: "down", x, y });
            app.debug({ type: "input", action: "up", x, y });
          }, meter),
        );
    }
    meter.stop();
    // The real popup window: entrance (window fade and rise, surface growing, content after) and exit.
    app.hide();
    const popup = await panel.initPanels(app);
    // A first opening places it: the meter watches where it opens (a hidden window keeps its place).
    await panel.openPanel(still(processorPanel), "");
    await sleep(700);
    panel.closePanel();
    await sleep(400);
    const popupMeter = await startMeter(popup);
    for (let i = 0; i < 3; i++) {
      rows.push(await frames(popup, `open #${i + 1}`, 650, () => panel.openPanel(still(processorPanel), ""), popupMeter));
      if (i === 0) await idleFps(popup, "popup open, nothing moving");
      rows.push(await frames(popup, `close #${i + 1}`, 220, () => panel.closePanel(), popupMeter));
      await sleep(300);
    }
    popupMeter.stop();
    console.log("rows", JSON.stringify(rows));
    // The entrance as it plays, captured from the popup window itself (transparent around the surface).
    void panel.openPanel(still(processorPanel), "");
    for (const ms of [45, 110, 600]) {
      await sleep(ms === 45 ? 45 : ms === 110 ? 65 : 490);
      const path = join(out, `open-${ms}ms.png`);
      await popup.capture(path);
      saved.push(path);
    }
    panel.closePanel();
    await sleep(300);
  }
} catch (error) {
  console.error(error);
  process.exit(1);
}
clearTimeout(guard);
console.log(saved.join("\n"));
app.close();
process.exit(0);
