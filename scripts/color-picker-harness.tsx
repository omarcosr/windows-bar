/**
 * Live check of the colour picker (src/menu/color-picker.tsx) in an app of its own, no dock:
 * shows bars of known colours, starts a pick, moves the pointer over them for a second and a half,
 * turns the wheel and nudges with arrow keys by posting to the picker's overlay, saves the loupe and
 * the screen around it, takes a colour with a posted click (a real one with --real), then cancels a pick
 * with Esc and one with a right click. The pointer and the clipboard are put back. Prints the
 * frame timing while the loupe follows the pointer and what the process used meanwhile.
 *
 *   bun scripts/color-picker-harness.tsx [--out <dir>] [--trace] [--perf] [--real]
 *
 * --trace prints frame intervals (* where the loupe moved), --perf the loupe window's JS phases.
 * --real gives the wheel, the keys and the clicks through SendInput instead of posting them, as a hand
 * does (the keys only while the overlay has the foreground). Each pick waits until the user has left
 * the mouse and keyboard alone for 60 s.
 * The config lives in a sandbox APPDATA under <out>.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppHandle } from "@tarve/core";

const argv = process.argv.slice(2);
const outArg = argv.indexOf("--out");
const out = outArg >= 0 ? argv[outArg + 1]! : join(tmpdir(), "color-picker-harness");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp, Window, View, OffscreenCanvas, ImageData } = await import("@tarve/core");
const picker = await import("../src/menu/color-picker.tsx");
const win32 = await import("../src/native/win32.ts");
const { OVERLAY_TITLE, setCursorPos } = await import("../src/native/color-picker.ts");
const { dlopen } = await import("../src/native/ffi.ts");
const input = await import("./real-input.ts");
const real = argv.includes("--real");

const U = dlopen("user32.dll", {
  FindWindowW: { args: ["ptr", "ptr"], returns: "ptr" },
  PostMessageW: { args: ["ptr", "u32", "u64", "i64"], returns: "i32" },
  OpenClipboard: { args: ["ptr"], returns: "i32" },
  EmptyClipboard: { args: [], returns: "i32" },
  CloseClipboard: { args: [], returns: "i32" },
}).symbols;
const overlayTitle = Buffer.from(`${OVERLAY_TITLE}\0`, "utf16le");
const overlay = () => U.FindWindowW(null, overlayTitle) as number | null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(test: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(5);
  }
}

/** Bars of known colours the pointer goes over, so what is taken can be checked. */
const BARS = ["#e81123", "#ff8c00", "#fff100", "#00b294", "#0078d7", "#b4009e"];
const BAR = 60;
const app = createApp(
  () => (
    <Window title="Colour picker harness" width={BAR * BARS.length} height={BAR * 2} frameless chrome="none" resizable={false} skipTaskbar activation="never" level="alwaysOnTop" visible={false}>
      <View style={{ flex: 1, direction: "row" }}>
        {BARS.map((colour) => (
          <View key={colour} style={{ width: BAR, height: BAR * 2, background: colour }} />
        ))}
      </View>
    </Window>
  ),
  { closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
await app.ready;

// The loupe's window, its frames (start time, time spent) and its moves.
let loupe: AppHandle | undefined;
const frames: { at: number; ms: number; time: number; drew: boolean }[] = [];
const moves: { at: number; width: number; height: number; x: number; y: number }[] = [];
const host = {
  openWindow(view: Parameters<AppHandle["openWindow"]>[0], options: Parameters<AppHandle["openWindow"]>[1]) {
    // debug: app.capture needs it.
    const h = app.openWindow(view, { ...options, debug: true });
    const raf = h.requestAnimationFrame.bind(h);
    h.requestAnimationFrame = (callback) =>
      raf((time) => {
        const at = performance.now();
        const drawnBefore = moves.length;
        callback(time);
        frames.push({ at, ms: performance.now() - at, time, drew: moves.length > drawnBefore });
      });
    const setBounds = h.setBounds.bind(h);
    h.setBounds = (b) => {
      moves.push({ at: performance.now(), width: b.width ?? 0, height: b.height ?? 0, x: b.x ?? 0, y: b.y ?? 0 });
      setBounds(b);
    };
    loupe = h;
    return h;
  },
} as unknown as AppHandle;
await picker.initColorPicker(host);

const start = win32.cursorPos();
const clipboard = {
  files: await app.clipboard.readFiles().catch(() => undefined),
  image: await app.clipboard.readImage().catch(() => undefined),
  html: await app.clipboard.readHtml().catch(() => undefined),
  text: await app.clipboard.readText().catch(() => undefined),
};
async function restore() {
  setCursorPos(start.x, start.y);
  try {
    if (clipboard.files?.length) await app.clipboard.writeFiles(clipboard.files);
    else if (clipboard.image) await app.clipboard.writeImage(clipboard.image);
    else if (clipboard.html) await app.clipboard.writeHtml(clipboard.html, { text: clipboard.text });
    else if (clipboard.text !== undefined) await app.clipboard.writeText(clipboard.text);
    else if (U.OpenClipboard(null)) {
      U.EmptyClipboard();
      U.CloseClipboard();
    }
  } catch (error) {
    console.error("clipboard not restored:", error);
  }
}
let guard: ReturnType<typeof setTimeout> | undefined;
/** Waits until the user leaves the mouse and keyboard alone; 12 s for what follows. */
async function whenIdle() {
  clearTimeout(guard);
  await input.userIdle();
  guard = setTimeout(async () => {
    console.error("color-picker-harness: timed out");
    await restore();
    process.exit(2);
  }, 12_000);
}

const { screens } = await app.screens();
const virtual = picker.virtualScreen(screens);
const post = (message: number, wParam: number | bigint, lParam: number | bigint) => U.PostMessageW(overlay(), message, BigInt(wParam), BigInt(lParam));
/** The wheel turned over the overlay: posted, or with --real by SendInput. */
const turn = (delta: number) => (real ? input.wheel(delta) : post(0x20a /* WM_MOUSEWHEEL */, delta << 16, 0));
/** A key to the overlay: posted, or with --real by SendInput, which goes to the foreground window (never another app's). */
async function key(vk: number) {
  if (!real) return void post(0x100 /* WM_KEYDOWN */, vk, 0);
  if (win32.foregroundWindow() !== overlay()) throw new Error(`the overlay does not have the foreground: key ${vk} not sent`);
  await input.tap(vk);
}
/**
 * With --real: a click on the palette (this harness's own window, shown again) before a pick, as the
 * click on the dock that starts one: the process that took the last input may give the overlay the foreground.
 */
async function handOver(at: { x: number; y: number }) {
  if (!real) return;
  app.show({ activate: false });
  await sleep(150);
  await input.click(at.x, at.y);
  await sleep(100);
}
/** A press and release where the pointer is: whether the pick was still under way between them. */
async function press(button: "left" | "right") {
  if (real) {
    const p = win32.cursorPos();
    const between = sleep(100).then(() => picker.pickingColor());
    await input.click(p.x, p.y, { right: button === "right", hold: 200 });
    return between;
  }
  const point = clientPoint();
  post(button === "left" ? 0x201 /* WM_LBUTTONDOWN */ : 0x204 /* WM_RBUTTONDOWN */, button === "left" ? 1 : 2, point);
  await sleep(30);
  const picking = picker.pickingColor();
  post(button === "left" ? 0x202 /* WM_LBUTTONUP */ : 0x205 /* WM_RBUTTONUP */, 0, point);
  return picking;
}
const clientPoint = () => {
  const p = win32.cursorPos();
  return ((p.y - virtual.top) << 16) | ((p.x - virtual.left) & 0xffff);
};
const pct = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))] ?? NaN;
const round = (n: number) => Math.round(n * 100) / 100;

async function savePng(file: string, rect: { left: number; top: number; right: number; bottom: number }) {
  const shot = await win32.screenPicture(rect);
  if (!shot) return console.error("no screen copy for", file);
  const canvas = new OffscreenCanvas(shot.width, shot.height);
  canvas.getContext("2d")!.putImageData(new ImageData(shot.width, shot.height, shot.data), 0, 0);
  await Bun.write(join(out, file), await canvas.convertToBlob({ type: "image/png" }));
}

const report: Record<string, unknown> = {
  screens: screens.map((s) => `${s.width}x${s.height}@${s.x},${s.y} x${s.scale}${s.primary ? " primary" : ""}`),
  refreshHz: win32.refreshRate(),
};
try {
  // ---- 1. Follow the pointer, zoom, nudge, take a colour ----
  const primary = screens.find((s) => s.primary) ?? screens[0]!;
  const bar = Math.round(BAR * primary.scale);
  const palette = { x: Math.round(primary.x + primary.width / 2 - (bar * BARS.length) / 2), y: Math.round(primary.y + primary.height / 2 - bar), width: bar * BARS.length, height: 2 * bar };
  app.setBounds({ ...palette, physical: true });
  app.show({ activate: false });
  await sleep(200);
  const from = { x: palette.x + bar / 2, y: palette.y + bar };
  const to = { x: palette.x + palette.width - bar / 2, y: palette.y + bar };
  /** Moves the pointer there and back over the bars for `ms`; the share of a core the process used meanwhile. */
  const sweep = async (ms: number) => {
    const t0 = performance.now();
    const cpu0 = process.cpuUsage();
    let pointerMoves = 0;
    for (let t = 0; t < ms; t = performance.now() - t0) {
      const f = t < ms / 2 ? (2 * t) / ms : 2 - (2 * t) / ms;
      setCursorPos(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f);
      pointerMoves++;
      await sleep(1);
    }
    const t1 = performance.now();
    const cpu = process.cpuUsage(cpu0);
    return { t0, t1, pointerMoves, cpu: `${Math.round(((cpu.user + cpu.system) / 1000 / (t1 - t0)) * 100)}% of a core` };
  };
  await whenIdle();
  // The same moves without a pick: what the sweep itself costs.
  report.cpuSweepAlone = (await sweep(500)).cpu;
  await handOver(from);
  const foregroundBefore = win32.foregroundWindow();
  const taken = picker.pickColor();
  await until(() => !!overlay() && moves.length > 0 && picker.pickingColor());
  report.overlayHasForeground = win32.foregroundWindow() === overlay();
  setCursorPos(from.x, from.y);
  await sleep(100);
  const followFrom = frames.length;
  const movesFrom = moves.length;
  const { t0, t1, pointerMoves, cpu } = await sweep(1500);
  report.cpuWhileFollowing = cpu;
  if (argv.includes("--perf")) {
    const perf = await loupe!.performance();
    console.log(JSON.stringify(perf.js), JSON.stringify(perf.events));
  }
  const followed = frames.slice(followFrom).filter((f) => f.at >= t0 && f.at <= t1);
  const drawn = moves.slice(movesFrom).filter((m) => m.at >= t0 && m.at <= t1);
  const intervals = drawn.slice(1).map((m, i) => m.at - drawn[i]!.at);
  const sizes = [...new Set(moves.slice(movesFrom).map((m) => `${m.width}x${m.height}`))];
  if (argv.includes("--trace"))
    console.log(followed.slice(100, 160).map((f, i, all) => `${round(f.at - (all[i - 1]?.at ?? f.at))}/${round(f.time - (all[i - 1]?.time ?? f.time))}${f.drew ? "*" : ""}`).join(" "));
  report.follow = {
    ms: Math.round(t1 - t0),
    pointerMoves,
    callbacks: followed.length,
    loupeMoves: drawn.length,
    moveIntervalMs: { mean: round((t1 - t0) / Math.max(1, drawn.length)), p50: round(pct(intervals, 0.5)), p95: round(pct(intervals, 0.95)), max: round(Math.max(...intervals)) },
    workMs: { p50: round(pct(followed.map((f) => f.ms), 0.5)), p95: round(pct(followed.map((f) => f.ms), 0.95)), max: round(Math.max(...followed.map((f) => f.ms))) },
    loupeSizes: sizes,
  };

  // On the last pixel of the yellow bar, the teal one to its right.
  setCursorPos(palette.x + 3 * bar - 1, palette.y + bar);
  const restFrom = frames.length;
  const restCpu = process.cpuUsage();
  await sleep(300);
  const restCpu1 = process.cpuUsage(restCpu);
  report.resting300ms = { callbacks: frames.length - restFrom, cpu: `${Math.round(((restCpu1.user + restCpu1.system) / 1000 / 300) * 100)}% of a core` };
  await loupe!.capture(join(out, "loupe-pick.png"));
  const last = moves.at(-1)!;
  const p = win32.cursorPos();
  await savePng("screen-pick.png", {
    left: Math.min(p.x, last.x) - 30,
    top: Math.min(p.y, last.y) - 30,
    right: Math.max(p.x, last.x + last.width) + 30,
    bottom: Math.max(p.y, last.y + last.height) + 30,
  });

  turn(120);
  turn(120);
  await sleep(150);
  await loupe!.capture(join(out, "loupe-zoom.png"));

  // One pixel right (into the teal bar) and one down.
  const beforeNudge = win32.cursorPos();
  await key(0x27 /* VK_RIGHT */);
  await key(0x28 /* VK_DOWN */);
  await sleep(120);
  const afterNudge = win32.cursorPos();
  report.nudge = { dx: afterNudge.x - beforeNudge.x, dy: afterNudge.y - beforeNudge.y };

  const at = win32.cursorPos();
  report.stillPickingAfterDown = await press("left");
  const hex = await taken;
  const [live] = await win32.screenPixels([at]);
  await sleep(80);
  report.pick = {
    hex,
    expected: BARS[3],
    livePixel: live ? picker.hexOf((live[0] << 16) | (live[1] << 8) | live[2]) : null,
    clipboard: await app.clipboard.readText(),
    overlayGone: !overlay(),
    picking: picker.pickingColor(),
    focusBack: win32.foregroundWindow() === foregroundBefore,
  };
  await sleep(150);
  await loupe!.capture(join(out, "loupe-done.png"));
  app.hide();
  await sleep(1300);
  const framesAfter = frames.length;
  await sleep(300);
  report.idle = { framesWhileIdle: frames.length - framesAfter };

  // ---- 2. Esc cancels ----
  await whenIdle();
  await handOver(from);
  const esc = picker.pickColor();
  await until(() => !!overlay() && picker.pickingColor());
  await sleep(100);
  await key(0x1b /* VK_ESCAPE */);
  report.escape = { result: await esc, overlayGone: (await sleep(30), !overlay()), picking: picker.pickingColor() };

  // ---- 3. A right click cancels, on its release ----
  await whenIdle();
  await handOver(from);
  const right = picker.pickColor();
  await until(() => !!overlay() && picker.pickingColor());
  await sleep(100);
  const pickingAfterRightDown = await press("right");
  report.rightClick = { pickingAfterDown: pickingAfterRightDown, result: await right, overlayGone: (await sleep(30), !overlay()) };
} catch (error) {
  console.error(error);
  report.error = String(error);
} finally {
  await restore();
  clearTimeout(guard);
}
console.log(JSON.stringify(report, null, 2));
console.log("pictures in", out);
process.exit(report.error ? 1 : 0);
