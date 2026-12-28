/**
 * What the crest on the bar's edge costs on screen (src/dock/wave-window.tsx): a bar of the harness's
 * own, as wide as the screen, with app icons on the icons' wave (widgets/magnify.ts), and the real
 * crest window behind it. A made-up pointer sweeps the icons at the display's rate; in each phase the
 * process's CPU (a core's %), threads and memory are read, and scripts/frame-meter.ts counts the frames
 * the screen showed over the crest and over the icons. The last phases put the pointer's light
 * (widgets/lights.tsx) on the bar, which the crest takes over: the dock then draws along with it.
 *
 *   bun scripts/wave-meter.tsx [--seconds 8] [--y 420] [--phases <part of their names>]
 *
 * REAL, not behind scripts/no-effects.ts: windows of its own on the screen (no AppBar, never the
 * taskbar's), no input, no widget, and an APPDATA of its own in the temp folder. Run only when asked.
 */
import { mock } from "bun:test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const seconds = Number(arg("--seconds") ?? 8);
const top = Number(arg("--y") ?? 420);
process.env.APPDATA = join(tmpdir(), `wave-meter-${process.pid}`);
mkdirSync(process.env.APPDATA, { recursive: true });

let barHwnd = 0;
let screenScale = 1;
const dockWindow = await import("../src/native/dock-window");
// The harness's bar stands in for the dock's window: no AppBar, no taskbar of Windows' touched.
mock.module("../src/native/dock-window", () => ({
  ...dockWindow,
  DockWindow: { handle: () => barHwnd || null, scale: () => screenScale, cloaked: () => false, onCloak: () => {}, placed: async () => {}, nodeScreenRect: () => null },
}));
const win32 = await import("../src/native/win32");
mock.module("../src/native/win32", () => ({ ...win32, topWindowAt: () => null }));

const { Row, Text, View, Window, createApp, store } = await import("@tarve/core");
const { config } = await import("../src/config");
const { dockBackground, modeShown, ui } = await import("../src/theme");
const { taskbarPrefs, dockVertical } = await import("../src/services/taskbar-prefs");
const { GLASS_BAR } = await import("../src/glass/state");
const { MAGNIFIED, dockMetrics, magnifyRowProps, magnifyStyles } = await import("../src/widgets/magnify");
const { initWave, refreshWave } = await import("../src/dock/wave-window");
const { PointerLight, pointerLightProps } = await import("../src/widgets/lights");
const { dockUi } = await import("../src/dock/state");
// The dock's entrance is over: the bar, and so its crest, shows.
dockUi.shown = true;
const { refreshRate } = win32;

Object.assign(config, { mode: "full", barEdge: "straight", waveHeight: 12, material: "default", colorMode: "dark", opacity: 0.85, acrylic: false, reserveSpace: true, fullFollowsApp: false, hoverEffect: "wave", motion: "elastic", elasticity: 65, pointerLight: true });
Object.assign(taskbarPrefs, { edge: "bottom", transparency: true, height: 48 });
modeShown.light = false;

const ICONS = ["#0078d4", "#e8a33d", "#2ea043", "#c239b3", "#00b7c3", "#ff5f45", "#7160e8", "#3a96dd", "#d13438"];
const count = ICONS.length;
const row = magnifyRowProps("dock", () => ({ count, slot: ui.app.slot, inset: 0, anchor: 0.5 }));
const view = store({ n: 0 });

function Bar() {
  void view.n;
  const m = dockMetrics();
  return (
    <Window title="WindowsBar wave meter" width={1600} height={48} frameless resizable={false} skipTaskbar activation="never" level="alwaysOnTop" backdrop="transparent" chrome="none">
      <View style={{ flex: 1 }}>
        <View id={GLASS_BAR} style={{ position: "relative", flex: 1, overflow: "hidden", background: dockBackground(config.opacity), align: "center", justify: "center", radius: 0 }}>
          <PointerLight />
          {dockVertical() ? null : (
            <Row {...row} style={{ align: "center", height: ui.tile.height }}>
              {ICONS.map((colour, index) => {
                const s = magnifyStyles("dock", index, m);
                return (
                  <View key={colour} style={{ position: "relative", width: ui.app.slot, height: ui.tile.height, ...s.slot }}>
                    <View style={s.box}>
                      <View style={s.icon}>
                        <View style={{ ...MAGNIFIED, radius: 6, background: colour, align: "center", justify: "center" }}>
                          <Text size={11} weight={700} color="#ffffff">{String.fromCharCode(65 + index)}</Text>
                        </View>
                      </View>
                    </View>
                  </View>
                );
              })}
            </Row>
          )}
        </View>
      </View>
    </Window>
  );
}

const app = createApp(() => <Bar />, { renderer: "auto", maxFps: null, renderAfterHandlers: false, onError: ({ error, source }) => console.error(`[${source}]`, error) });
await app.ready;
const { screens } = await app.screens();
const screen = screens.find((s) => s.primary)!;
screenScale = screen.scale;
const hz = refreshRate();
// As main.tsx paces the dock: every other frame of a display past 120 Hz is the other windows'.
app.setMaxFps(hz > 120 ? hz / 2 : null);
const barPx = Math.round(ui.dock.height * screenScale);
const y = screen.y + Math.round(top * screenScale);
app.setBounds({ x: screen.x, y, width: screen.width, height: barPx, physical: true });
barHwnd = Number(app.nativeHandle());
await new Promise((done) => setTimeout(done, 400));
initWave(app);

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Process figures from Windows: threads, private bytes and working set (MB). */
async function processFigures() {
  const ps = spawn("powershell", ["-NoProfile", "-Command", `$p = Get-Process -Id ${process.pid}; "$($p.Threads.Count) $([math]::Round($p.PrivateMemorySize64/1MB)) $([math]::Round($p.WorkingSet64/1MB))"`]);
  let text = "";
  ps.stdout.on("data", (d) => (text += d));
  await new Promise((done) => ps.on("close", done));
  const [threads, priv, ws] = text.trim().split(/\s+/).map(Number);
  return { threads, privateMb: priv, workingSetMb: ws };
}

/** Starts scripts/frame-meter.ts on a rectangle (physical px); stop() gives the frames it saw. */
async function meter(rect: [number, number, number, number]) {
  const child = spawn(process.execPath, [join(import.meta.dir, "frame-meter.ts"), ...rect.map(String), "pixels"], { stdio: ["pipe", "pipe", "inherit"] });
  const times: number[] = [];
  let ready: () => void = () => {};
  const isReady = new Promise<void>((done) => (ready = done));
  let buffer = "";
  child.stdout!.on("data", (d) => {
    buffer += d;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("ready")) ready();
      else if (line.startsWith("f ")) times.push(Number(line.slice(2)));
    }
  });
  await isReady;
  return async () => {
    child.stdin!.end();
    await new Promise((done) => child.on("close", done));
    const gaps = times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b);
    const median = gaps.length ? gaps[Math.floor(gaps.length / 2)]! : NaN;
    const p90 = gaps.length ? gaps[Math.floor(gaps.length * 0.9)]! : NaN;
    return { frames: times.length, fps: times.length / seconds, medianMs: median, p90Ms: p90 };
  };
}

/** The made-up pointer: back and forth over the icons at 900 logical px/s, a step each display frame, told to the bar as its hover tells it. */
let sweeping = false;
let along = 0;
let way = 1;
let lastTime = 0;
function sweep(time: number) {
  if (!sweeping) return;
  const dt = lastTime ? Math.min(0.05, (time - lastTime) / 1000) : 0;
  lastTime = time;
  const m = dockMetrics();
  const width = count * m.slot;
  along += way * 900 * dt;
  if (along > width) (along = width), (way = -1);
  if (along < 0) (along = 0), (way = 1);
  const left = (screen.width / screenScale - width) / 2;
  row.onPointerMove({ x: along, y: 10 });
  pointerLightProps().onPointerMove?.({ x: left + along, y: 10 });
  app.requestAnimationFrame(sweep);
}

const only = arg("--phases");
async function phase(name: string, setup: () => void, moving: boolean) {
  setup();
  if (only && !name.includes(only)) return;
  await sleep(1500);
  const room = Math.round(30 * screenScale);
  const waveRect: [number, number, number, number] = [screen.x, y - room, screen.x + screen.width, y];
  const width = Math.round(count * ui.app.slot * screenScale);
  const iconsRect: [number, number, number, number] = [screen.x + Math.round((screen.width - width) / 2), y + 2, screen.x + Math.round((screen.width + width) / 2), y + barPx - 2];
  const stopWave = await meter(waveRect);
  const stopIcons = await meter(iconsRect);
  sweeping = moving;
  lastTime = 0;
  if (moving) app.requestAnimationFrame(sweep);
  const cpu = process.cpuUsage();
  const start = performance.now();
  await sleep(seconds * 1000);
  const used = process.cpuUsage(cpu);
  const elapsed = performance.now() - start;
  sweeping = false;
  row.onPointerLeave();
  pointerLightProps().onPointerLeave?.();
  const [wave, icons, figures] = await Promise.all([stopWave(), stopIcons(), processFigures()]);
  const result = { phase: name, hz, cpuPercent: Math.round(((used.user + used.system) / 1000 / elapsed) * 1000) / 10, ...figures, wave, icons };
  console.log(JSON.stringify(result));
}

await phase("straight, pointer sweeping", () => Object.assign(config, { barEdge: "straight" }), true);
await phase("straight, at rest", () => {}, false);
await phase("wave, pointer sweeping", () => {
  Object.assign(config, { barEdge: "wave" });
  refreshWave();
}, true);
await phase("wave, coming to rest", () => {}, false);
await phase("wave, at rest", () => {}, false);
await phase("light bar, straight, pointer sweeping", () => {
  Object.assign(config, { barEdge: "straight", material: "light" });
  view.n++;
  refreshWave();
}, true);
await phase("light bar, wave, pointer sweeping", () => {
  Object.assign(config, { barEdge: "wave" });
  view.n++;
  refreshWave();
}, true);
app.close();
process.exit(0);
