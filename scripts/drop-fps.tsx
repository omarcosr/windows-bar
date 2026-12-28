/**
 * Frames per second and frame cost of a tall popup opening and closing on the real screen, in the
 * look's "rise" and in its "drop" (menu/drop.tsx): two popup windows as the dock's (createDockPopup,
 * drawn on the CPU as POPUP_RENDERER draws them), at the display's own scale and refresh rate, above
 * the primary screen's bottom where the dock's bar would be (no dock runs here: its rectangle is
 * given). The rise one also has the panel's own entrance (its surface rising, menu/panel.tsx).
 * Counted outside (scripts/frame-meter.ts: the frames the screen showed whose pixels changed over the
 * popup) and inside (Tarve's phases of each window's frames). The two kinds play by turns, so that
 * both meet the same load from the rest of the machine.
 *
 *   bun scripts/drop-fps.tsx [runs] [shots dir]          (nothing is pressed)
 *
 * The config lives in a sandbox APPDATA under %EMPRYO_TMP%\drop-fps, so the user's config is never read or written.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Text, View, Window, createApp, signal, type AppHandle, type Transform } from "@tarve/core";

const RUNS = Number(process.argv[2] ?? 6);
/** `[shots dir]`: pictures of the real window instead (Tarve captures only in debug, which the measures are not taken in). */
const shots = process.argv[3];
process.env.APPDATA = join(process.env.EMPRYO_TMP ?? tmpdir(), "drop-fps", "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });
const { config } = await import("../src/config");
const { createDockPopup } = await import("../src/menu/dock-popup");
const { popupSurface, popupTheme } = await import("../src/menu/popup");
const { lookMove, surfaceLook } = await import("../src/panels/options");
const { DockWindow } = await import("../src/native/dock-window");
const { GLASS_BAR } = await import("../src/glass/state");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { dropMotion, dropPace, dropShape, liftOf } = await import("../src/menu/drop-shape");

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
taskbarPrefs.edge = "bottom";
config.motion = "smooth";

const app = createApp(() => <Window title="drop fps" width={200} height={200} />, { renderer: "cpu", maxFps: null, debug: !!shots, closeBehavior: "exit", onError: ({ error }) => console.error(error) });
await app.ready;
app.hide();
const { screens } = await app.screens();
const screen = screens.find((s) => s.primary) ?? screens[0]!;
const scale = screen.scale || 1;
// As DockWindow.placePopup lays a popup out without a dock: 56 px of bar at the screen's bottom.
const bar = { x: screen.x, y: screen.y + screen.height - 56, width: screen.width, height: 56 };
DockWindow.nodeScreenRect = (id: string) => (id === GLASS_BAR ? bar : null);
const tile = Math.round(screen.x + screen.width * 0.3);
/** A tall panel: as tall as the screen leaves, but a margin. */
const ROWS = Math.max(8, Math.floor((screen.height / scale - 56 - 120) / 40));

function make(id: string) {
  const SURFACE = `fps-${id}`;
  const entrance = signal<Transform>({ scale: 1, x: 0, y: 0, originX: 0.5, originY: 1 });
  const popup = createDockPopup(SURFACE, { fade: true, center: () => tile });
  const View_ = () => {
    const look = surfaceLook();
    return (
      <Window title={`drop fps ${id}`} width={420} height={900} frameless resizable={false} skipTaskbar activation="never" level="alwaysOnTop" backdrop="transparent" visible={false} chrome="none" theme={popupTheme()} style={popup.frame()}>
        {popup.layer()}
        <View
          id={SURFACE}
          onSize={popup.resized}
          // As the panel's surface (menu/panel.tsx): where it drops, the drop moves it frame by frame, not its entrance.
          style={{ ...popupSurface({ alignSelf: "start", shrink: 0, width: 380, padding: 14, gap: 10, transition: { transform: id === "drop" ? { duration: 0 } : lookMove(look, 230, 420, 0.5) } }), transform: entrance, ...popup.surface() }}
        >
          {Array.from({ length: ROWS }, (_, i) => (
            <View key={i} style={{ direction: "row", gap: 10, align: "center", height: 30 }}>
              <View style={{ width: 22, height: 22, radius: 6, background: ["#4f8ef7", "#f7b84f", "#4fd18b", "#e2577a"][i % 4] }} />
              <Text size={13}>{`Row ${i + 1} of a tall panel`}</Text>
            </View>
          ))}
        </View>
      </Window>
    );
  };
  return { id, popup, entrance, View: View_, handle: undefined as AppHandle | undefined };
}

const kinds = { rise: make("rise"), drop: make("drop") };
for (const kind of Object.values(kinds)) {
  const handle = app.openWindow(kind.View, { id: kind.id, renderer: "cpu", closeBehavior: "hide" });
  await handle.ready;
  kind.handle = handle;
  kind.popup.attach(handle);
}

type Phase = { frames: number; ms: number; fps: number; medianGap: number; worstGap: number };
const phase = (all: number[]): Phase => {
  // A lone frame long before the motion (the window placed, still hidden) is not part of it.
  const times = all.length > 2 && all[1]! - all[0]! > 100 ? all.slice(1) : all;
  const gaps = times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b);
  const ms = times.length > 1 ? times.at(-1)! - times[0]! : 0;
  return { frames: times.length, ms: Math.round(ms), fps: ms ? Math.round(((times.length - 1) / ms) * 1000) : 0, medianGap: +(gaps[Math.floor(gaps.length / 2)] ?? 0).toFixed(2), worstGap: +(gaps.at(-1) ?? 0).toFixed(2) };
};

/** One opening and close of `kind`, as the screen showed it over its window. */
async function once(kind: (typeof kinds)["rise"]) {
  const p = kind.popup;
  await p.locate(() => true, { x: tile, y: bar.y });
  await p.measure(() => true);
  p.place();
  const b = p.bounds!;
  const m = Math.round(8 * scale);
  const meter = Bun.spawn([process.execPath, "scripts/frame-meter.ts", String(b.x - m), String(b.y - m), String(b.x + b.width + m), String(Math.min(screen.y + screen.height, b.y + b.height + m + 4)), "pixels"], { stdin: "pipe", stdout: "pipe" });
  const reader = meter.stdout.getReader();
  let text = "";
  while (!text.includes("ready")) text += new TextDecoder().decode((await reader.read()).value);
  const lines: string[] = [];
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      lines.push(new TextDecoder().decode(value));
    }
  })();
  await sleep(150);
  if (kind.id === "rise") kind.entrance.value = { scale: 0.94, x: 0, y: 10, originX: 0.5, originY: 1 };
  p.show({ activate: false }, () => {
    if (kind.id === "rise") kind.entrance.value = { scale: 1, x: 0, y: 0, originX: 0.5, originY: 1 };
  });
  await sleep(900);
  p.close();
  await sleep(600);
  meter.stdin.end();
  await meter.exited;
  const times = lines
    .join("")
    .split("\n")
    .filter((l) => l.startsWith("f "))
    .map((l) => Number(l.slice(2)));
  // The opening and the close apart: split at the longest pause between frames.
  let cut = 1;
  for (let i = 1; i < times.length; i++) if (times[i]! - times[i - 1]! > times[cut]! - times[cut - 1]!) cut = i;
  return { open: phase(times.slice(0, cut)), close: phase(times.slice(cut)) };
}

const results: Record<string, unknown> = { screen: { width: screen.width, height: screen.height, scale }, rows: ROWS };
// The two kinds by turns, run after run: what the machine does meanwhile falls on both alike.
const runs: Record<string, Awaited<ReturnType<typeof once>>[]> = { rise: [], drop: [] };
for (let i = 0; i < (shots ? 0 : RUNS); i++)
  for (const [name, kind] of Object.entries(kinds)) {
    config.panels = { "@look": { opening: name, animation: "smooth" } };
    await sleep(300);
    runs[name]!.push(await once(kind));
  }
for (const [name, kind] of shots ? [] : Object.entries(kinds)) {
  const perf = await kind.handle!.performance();
  const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
  const all = runs[name]!;
  results[name] = {
    open: { fps: median(all.map((r) => r.open.fps)), frames: median(all.map((r) => r.open.frames)), ms: median(all.map((r) => r.open.ms)), medianGap: median(all.map((r) => r.open.medianGap)), worstGap: Math.max(...all.map((r) => r.open.worstGap)) },
    close: { fps: median(all.map((r) => r.close.fps)), frames: median(all.map((r) => r.close.frames)), ms: median(all.map((r) => r.close.ms)), worstGap: Math.max(...all.map((r) => r.close.worstGap)) },
    native: perf.native && Object.fromEntries((["paint", "present", "frame"] as const).map((k) => [k, { count: perf.native![k].count, p50: +perf.native![k].p50.toFixed(2), p95: +perf.native![k].p95.toFixed(2), max: +perf.native![k].max.toFixed(2) }])),
    runs: all,
  };
}

// The real window as its content fades in and at rest (`[out]`): what group opacity does to its text.
if (shots) {
  const kind = kinds.drop;
  config.panels = { "@look": { opening: "drop", animation: "smooth", speed: 50 } };
  await kind.popup.locate(() => true, { x: tile, y: bar.y });
  await kind.popup.measure(() => true);
  kind.popup.show({ activate: false });
  await sleep(640);
  await kind.handle!.capture(`${shots}\\real-drop-fading.png`);
  await sleep(700);
  await kind.handle!.capture(`${shots}\\real-drop-rest.png`);
  kind.popup.close();
  await sleep(500);
}

// The drop's own work per frame on the JS thread: the silhouette's shape (the canvas calls come on top).
const frame = { left: 0, right: 380 * scale, near: 8 * scale, far: (8 + ROWS * 40) * scale, anchor: 120 * scale, radius: 14 * scale, scale, lift: liftOf(ROWS * 40 * scale, scale, 1, 8 * scale), room: 7 * scale, bar: { from: -2000 * scale, to: 2000 * scale, radius: 0, thick: 48 * scale } };
const motion = dropMotion();
const pace = dropPace({ motion: "smooth", bounce: 0.5, speed: 1, dropSpeed: 1 }, Math.sqrt(380 * ROWS * 40));
motion.turn(true, pace);
const t0 = performance.now();
let n = 0;
while (motion.step(1)) {
  dropShape(frame, motion.shown());
  n++;
}
results.shapeUs = +(((performance.now() - t0) / n) * 1000).toFixed(1);
console.log(JSON.stringify(results, (key, value) => (key === "runs" ? value.map((r: { open: Phase; close: Phase }) => `${r.open.frames}f/${r.open.ms}ms/${r.open.medianGap}/${r.open.worstGap} | ${r.close.frames}f/${r.close.ms}ms/${r.close.worstGap}`) : value), 1));
app.close();
process.exit(0);
