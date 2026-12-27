import { afterAll, beforeAll, expect, test } from "bun:test";
import { dlopen, FFIType, ptr, toArrayBuffer } from "bun:ffi";
import { Row, View, Window, createApp, type AppHandle } from "@tarve/core";
import { ownProcess } from "./own-process";
import { errors, loadPanels } from "./panel-harness";
import { virtualCursor } from "./virtual-cursor";

/**
 * What shows through a panel "as the bar" (the real popup, initPanels) over a backdrop of black and
 * white stripes, as the screen composes it: where the bar blurs (acrylic on, Windows' transparency
 * effects on, not over the strip painted in the app's colour), nothing of the stripes; where the bar
 * is see-through without a blur, as much as the bar's opacity lets through. Measured as the stripes'
 * signal inside the surface against the signal where nothing covers them, above the surface.
 */
const own = ownProcess(import.meta.path);
const user32 = dlopen("user32.dll", {
  GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
  GetDpiForWindow: { args: [FFIType.u64], returns: FFIType.u32 },
  GetWindowRect: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
  GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
  SetWindowPos: { args: [FFIType.u64, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
  GetDC: { args: [FFIType.u64], returns: FFIType.u64 },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: [FFIType.u64], returns: FFIType.u64 },
  CreateDIBSection: { args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SelectObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  DeleteObject: { args: [FFIType.u64], returns: FFIType.i32 },
  BitBlt: { args: [FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Box = { left: number; top: number; right: number; bottom: number };

let m: Awaited<ReturnType<typeof loadPanels>>;
let app: AppHandle;
let popup: AppHandle;
let config: typeof import("../src/config").config;
let taskbarPrefs: typeof import("../src/services/taskbar-prefs").taskbarPrefs;
let modeShown: typeof import("../src/theme").modeShown;
const STRIPES = 160;

beforeAll(async () => {
  if (!own) return;
  m = await loadPanels({ running: true });
  const { DockWindow } = await import("../src/native/dock-window");
  ({ taskbarPrefs } = await import("../src/services/taskbar-prefs"));
  ({ config } = await import("../src/config"));
  ({ modeShown } = await import("../src/theme"));
  const real = new Int32Array(2);
  user32.GetCursorPos(ptr(real));
  const width = user32.GetSystemMetrics(0 /* SM_CXSCREEN */);
  // Its tile in the middle of the half of the screen the real pointer is not on, across a bottom dock.
  const middle = real[0]! < width / 2 ? width - 300 : 300;
  DockWindow.along = () => middle;
  taskbarPrefs.edge = "bottom";
  // The test's main window: the stripes, 4 px each, behind the popup.
  app = createApp(
    () => (
      <Window title="panel backdrop" width={STRIPES * 4} height={800} frameless resizable={false} skipTaskbar level="alwaysOnTop" chrome="none" style={{ background: "#ffffff" }}>
        <Row style={{ height: "100%" }}>
          {Array.from({ length: STRIPES }, (_, i) => (
            <View key={i} style={{ width: 4, height: "100%", background: i % 2 ? "#ffffff" : "#000000" }} />
          ))}
        </Row>
      </Window>
    ),
    { debug: true, renderer: "cpu", closeBehavior: "exit", onError: ({ error }) => errors.push(String(error)) },
  );
  await app.ready;
  app.hide();
  virtualCursor().set(user32.GetSystemMetrics(76 /* SM_XVIRTUALSCREEN */) - 600, user32.GetSystemMetrics(1 /* SM_CYSCREEN */) / 2);
  popup = await m.panel.initPanels(app);
}, 60_000);
afterAll(() => app?.close());

const hwndOf = (w: AppHandle) => BigInt(w.nativeHandle() as unknown as number);
const desktop = user32.GetDC(0n);
const dc = gdi32.CreateCompatibleDC(desktop);
/** What the screen shows in `box` (physical px): each pixel's luminance. */
function grab(box: Box) {
  const [w, h] = [Math.round(box.right - box.left), Math.round(box.bottom - box.top)];
  const info = new Int32Array(10);
  info[0] = 40;
  info[1] = w;
  info[2] = -h;
  new Uint16Array(info.buffer).set([1, 32], 6);
  const at = new BigUint64Array(1);
  const bitmap = gdi32.CreateDIBSection(dc, ptr(info), 0, ptr(at), 0n, 0);
  const old = gdi32.SelectObject(dc, bitmap);
  gdi32.BitBlt(dc, 0, 0, w, h, desktop, Math.round(box.left), Math.round(box.top), 0x00cc0020 /* SRCCOPY */ | 0x40000000 /* CAPTUREBLT */);
  const px = new Uint8Array(toArrayBuffer(Number(at[0]), 0, w * h * 4)).slice();
  gdi32.SelectObject(dc, old);
  gdi32.DeleteObject(bitmap);
  return { w, h, lum: (x: number, y: number) => 0.0722 * px[(y * w + x) * 4]! + 0.7152 * px[(y * w + x) * 4 + 1]! + 0.2126 * px[(y * w + x) * 4 + 2]! };
}
/** The panel's surface, physical screen px. */
async function surface(): Promise<Box> {
  const b = (await popup.layoutAsync(["pn-frame"]))!["pn-frame"]!;
  const r = new Int32Array(4);
  user32.GetWindowRect(hwndOf(popup), ptr(r));
  const s = user32.GetDpiForWindow(hwndOf(popup)) / 96;
  return { left: r[0]! + b.x * s, top: r[1]! + b.y * s, right: r[0]! + (b.x + b.borderWidth) * s, bottom: r[1]! + (b.y + b.borderHeight) * s };
}
/**
 * How much of the stripes shows through the surface where only its fill covers them (the padding
 * along each side, inside its border): their signal there (each column's luminance off its row's
 * mean, signed by the stripe it lies on) over their signal where nothing covers them, above it.
 */
function seeThrough(s: Box, scale: number) {
  const bands = [
    [s.left + 3 * scale, s.left + 14 * scale],
    [s.right - 14 * scale, s.right - 3 * scale],
  ];
  const ratios = bands.map(([from, to]) => band(s, Math.round(from!), Math.round(to!)));
  return Math.round(((ratios[0]! + ratios[1]!) / 2) * 1000) / 1000;
}
function band(s: Box, left: number, right: number) {
  const clear = grab({ left, right, top: s.top - 70, bottom: s.top - 30 });
  const sign = Array.from({ length: clear.w }, (_, x) => (clear.lum(x, 20) > 128 ? 1 : -1));
  const signal = (g: ReturnType<typeof grab>) => {
    let sum = 0;
    let rows = 0;
    for (let y = 0; y < g.h; y += 3) {
      let mean = 0;
      for (let x = 0; x < g.w; x++) mean += g.lum(x, y);
      mean /= g.w;
      let row = 0;
      for (let x = 0; x < g.w; x++) row += (g.lum(x, y) - mean) * sign[x]!;
      sum += row / g.w;
      rows++;
    }
    return sum / rows;
  };
  const inside = grab({ left, right, top: Math.round(s.top + 40), bottom: Math.round(s.bottom - 40) });
  return signal(inside) / signal(clear);
}

test.if(own)("over stripes, a panel as the bar shows none of them where the bar blurs, and as much as the bar's opacity where it is see-through without a blur", async () => {
  type Case = { name: string; light: boolean; opacity: number; transparency: boolean; strip: boolean; expect: number };
  const cases: Case[] = [
    { name: "dark 100 %, acrylic", light: false, opacity: 1, transparency: true, strip: false, expect: 0 },
    { name: "dark 85 %, acrylic", light: false, opacity: 0.85, transparency: true, strip: false, expect: 0 },
    { name: "light 100 %, acrylic", light: true, opacity: 1, transparency: true, strip: false, expect: 0 },
    { name: "light 85 %, acrylic", light: true, opacity: 0.85, transparency: true, strip: false, expect: 0 },
    // Without a blur the bar is see-through at its opacity, and so is the panel.
    { name: "dark 85 %, Windows' transparency off", light: false, opacity: 0.85, transparency: false, strip: false, expect: 0.15 },
    { name: "dark 85 %, acrylic over the app's strip", light: false, opacity: 0.85, transparency: true, strip: true, expect: 0.15 },
  ];
  const seen: Record<string, number> = {};
  const failed: Record<string, unknown>[] = [];
  for (const c of cases) {
    Object.assign(config, { material: "default", acrylic: true, opacity: c.opacity, mode: "floating", reserveSpace: c.strip, autoHide: false, stripFollowsApp: true });
    taskbarPrefs.transparency = c.transparency;
    modeShown.light = c.light;
    await m.panel.openPanel(m.specs.home, "");
    await sleep(900);
    const s = await surface();
    const r = new Int32Array(4);
    user32.GetWindowRect(hwndOf(popup), ptr(r));
    app.setBounds({ x: Math.round(s.left - 40), y: Math.round(s.top - 120), width: STRIPES * 4, height: Math.round(s.bottom - s.top + 160), physical: true });
    app.show({ activate: false });
    await sleep(300);
    user32.SetWindowPos(hwndOf(app), hwndOf(popup), 0, 0, 0, 0, 0x13 /* SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE */);
    await sleep(200);
    const through = seeThrough(s, user32.GetDpiForWindow(hwndOf(popup)) / 96);
    seen[c.name] = through;
    if (Math.abs(through - c.expect) > 0.03) failed.push({ case: c.name, seeThrough: through, expected: c.expect });
    app.hide();
    await m.panel.closePanel();
    await sleep(300);
  }
  console.log("[backdrop]", JSON.stringify(seen));
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);
}, 120_000);
