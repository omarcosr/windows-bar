/**
 * Pictures of the crest the pointer raises on the bar's edge (src/dock/wave-window.tsx) as the screen
 * shows them: the dock's own view (DockView, no widget mounted), its glass window and the crest's
 * window, over a window of the harness's own showing an app above the bar or the wallpaper, so nothing
 * of the desktop is caught. In each scene the bar at rest with the edge straight and with the wave is
 * told apart px by px; then the pointer comes, crosses, goes near a rounded end and leaves. The frames,
 * zoomed on the edge, go on contact sheets.
 *
 *   bun scripts/wave-shots.tsx [--out <dir>] [--only <scene prefix>]   (default <temp>/wave-shots)
 *     --full     every scene's close-ups, frame by frame
 *     --fleck    only the strip behind the crest, frame by frame at several speeds and through an app's colour: any px of the probe's green fails it
 *     --resize   only the bar changing size and colour under a crest (macOS icons, a widget growing, edit mode); --debug adds the crest on the screen against the wave's heights
 *     --below    where the bar under the rim differs from the straight edge's, 6x
 *     --switch   only the app in front and the desktop taking turns behind a bar that stays laid as it is: the bar's hairline under the risen crest, against the row inside it
 *     --front    only the app in front changing under a crest at rest, over the wallpaper: the crest's colour against the bar's right under it
 *     --match    only the crest's colour against the bar's under it, in each scene and material after the other as a user turns through them
 *
 * REAL, not behind scripts/no-effects.ts: windows of its own on the screen (no AppBar, Windows'
 * taskbar untouched), no widget, no input (the pointer is told to the bar as its hover tells it), and
 * an APPDATA of its own under <out>. Run only when asked.
 */
import { mock } from "bun:test";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rect } from "../src/native/win32";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(tmpdir(), "wave-shots");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Frame = { file: string; label: string; width: number; height: number };
type Sheet = { title: string; frames: Frame[] };

const sheetList = arg("--sheet");
if (sheetList) {
  // One native app is all a process may start: each sheet is drawn in a process of its own.
  const { Column, Image, Text, Window, createTestRenderer } = await import("@tarve/core");
  const sheet = JSON.parse(await Bun.file(sheetList).text()) as Sheet;
  const width = Math.max(...sheet.frames.map((f) => f.width)) + 48;
  const height = sheet.frames.reduce((h, f) => h + f.height + 40, 80);
  const r = await createTestRenderer(
    () => (
      <Window title="sheet" width={width} height={height}>
        <Column style={{ background: "#26262b", padding: 24, gap: 12 }}>
          <Text size={20} weight={600} color="#f0f0f4">{sheet.title}</Text>
          {sheet.frames.map((f) => (
            <Column key={f.file} style={{ gap: 6 }}>
              <Text size={16} color="#e6e6ea">{f.label}</Text>
              <Image src={f.file} width={f.width} height={f.height} fit="fill" style={{ radius: 0 }} />
            </Column>
          ))}
        </Column>
      </Window>
    ),
    { headless: true, renderer: "cpu" },
  );
  await sleep(200);
  await r.waitForIdle().catch(() => {});
  await r.capture(argv[argv.indexOf("--sheet") + 2]!);
  r.close();
  process.exit(0);
}

const frames = join(out, "frames");
mkdirSync(frames, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

let dockHwnd = 0;
let screenScale = 1;
const dockWindow = await import("../src/native/dock-window");
// The harness's window stands in for the dock's: no AppBar, nothing of Windows' taskbar touched.
mock.module("../src/native/dock-window", () => ({
  ...dockWindow,
  DockWindow: { handle: () => dockHwnd || null, scale: () => screenScale, cloaked: () => false, onCloak: () => {}, placed: async () => {}, nodeScreenRect: () => null },
}));
const win32 = await import("../src/native/win32");
// No real pointer is on the bar to watch; no strip is reserved to stay on.
mock.module("../src/native/win32", () => ({ ...win32, topWindowAt: () => null, stayOnStrip: () => {} }));

const { Image, Row, Text, View, Window, createApp, store } = await import("@tarve/core");
const { light: lightOf, shown: valueOf } = await import("../src/dock/blend");
const { AppLights, litAppPlate } = await import("../src/widgets/lights");
const { dockMetrics, magnifyRowProps, magnifyStyles } = await import("../src/widgets/magnify");
const { Plate, SlidingPlate, litGround } = await import("../src/widgets/ui");
const theme = await import("../src/theme");
/** Where the app in front sits among the tiles, and its colour: its plate casts the app's light (widgets/lights.tsx AppLights). */
const FRONT = 3;
let frontTile: import("@tarve/core").ElementHandle | null = null;
let tileRow: import("@tarve/core").ElementHandle | null = null;
const FRONT_COLOUR: [number, number, number] = [0, 120, 212];
const ICONS = ["#e8a33d", "#2ea043", "#c239b3", "#0078d4", "#00b7c3", "#ff5f45", "#7160e8", "#3a96dd", "#d13438"];
/** --front: the tile the plate slides to, as the apps' does (-1: none in front). */
const sliding = argv.includes("--front");
const front = store({ at: FRONT });
const rgbOf = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
/** A widget after the tiles, `grown` logical px wide: it grows while the crest stands (--resize). */
const widget = store({ grown: 0 });
const tileRowProps = magnifyRowProps("dock", () => ({ count: ICONS.length, slot: theme.ui.app.slot, inset: 0, anchor: 0.5 }));
/** App tiles as the dock lays them, the one in front on its lit plate, which grow under the pointer as the apps' do (widgets/magnify.ts): drawn, not a widget (nothing is mounted, nothing can act). */
function Tiles() {
  const { ui: u } = theme;
  const vertical = taskbarPrefs.edge === "left" || taskbarPrefs.edge === "right";
  const m = dockMetrics();
  // Over FLECK nothing of the dock's own has much green: its icons rise past the bar's edge there.
  const probe = ground.probe;
  const colour: [number, number, number] = probe ? [176, 16, 156] : FRONT_COLOUR;
  return (
    <Row style={{ direction: vertical ? "column" : "row", align: "center" }}>
      <Row ref={(h) => (tileRow = h ?? tileRow)} {...tileRowProps} style={{ position: "relative", direction: vertical ? "column" : "row", align: "center" }}>
        {sliding ? (
          <SlidingPlate id="harness" selected={front.at < 0 ? null : { key: String(front.at), at: front.at }} slot={u.app.slot} plate={u.app.plate} height={u.tile.height} out={u.app.plateOut} onGo={(shown, ms) => plateGoes("harness", shown, ms)} look={{ lit: { ...litAppPlate(rgbOf(ICONS[Math.max(0, front.at)]!)), ground: litGround() } }}>
            {front.at < 0 ? null : <AppLights colour={rgbOf(ICONS[front.at]!)} mark opened={false} plate="harness" />}
          </SlidingPlate>
        ) : null}
        {ICONS.map((icon, i) => {
          const s = magnifyStyles("dock", i, m);
          return (
            <View key={icon} ref={i === FRONT ? (h) => (frontTile = h ?? frontTile) : undefined} style={{ position: "relative", width: vertical ? u.tile.height : u.app.slot, height: vertical ? u.app.slot : u.tile.height, align: "center", justify: "center", ...s.slot }}>
              {i === FRONT && !vertical && !sliding ? (
                <Plate box={{ position: "absolute", left: (u.app.slot - u.app.plate) / 2 + s.grow, top: -u.app.plateOut, width: u.app.plate, height: u.app.plate }} look={{ lit: { ...litAppPlate(colour), ground: litGround() } }}>
                  <AppLights colour={colour} mark opened={false} />
                </Plate>
              ) : null}
              <View style={s.box}>
                <View style={{ ...s.icon, radius: 6, background: probe ? "#b0109c" : icon }} />
              </View>
            </View>
          );
        })}
      </Row>
      {widget.grown ? <View style={{ width: vertical ? u.tile.height : widget.grown, height: vertical ? widget.grown : u.tile.height, radius: 6, background: probe ? "#5a1066" : "#5a5a66" }} /> : null}
    </Row>
  );
}
const host = await import("../src/widgets/host");
const FAKE = { View: Tiles, defaultConfig: {}, settings: [] } as never;
mock.module("../src/widgets/host", () => ({ ...host, mountWidget: (instance: never) => ({ instance, definition: FAKE, state: {}, ctx: {}, dispose() {} }) }));
const { config, configDir } = await import("../src/config");
if (!configDir.toLowerCase().startsWith(process.env.APPDATA.toLowerCase())) throw new Error(`config outside the sandbox: ${configDir}`);
const { modeShown, ui, windowOverlapPx } = await import("../src/theme");
const { GLASS_BAR } = await import("../src/glass/state");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { appColor } = await import("../src/services/app-color");
const { wallpaperPixels } = await import("../src/native/desktop-picture");
const { DockView } = await import("../src/dock/Dock");
const { dockUi } = await import("../src/dock/state");
const { initGlass, refreshGlass } = await import("../src/glass/glass-window");
const { barAlong, initWave, plateGoes, refreshWave, restackWave } = await import("../src/dock/wave-window");
const { pointerLightProps } = await import("../src/widgets/lights");
type BarMaterial = import("../src/config").BarMaterial;
type Edge = "bottom" | "top" | "left" | "right";

// ---------- the scenes ----------

interface Scene {
  name: string;
  label: string;
  config: Record<string, unknown>;
  light: boolean;
  edge?: Edge;
  /** What lies past the bar's inner edge: an app (and its colour right by the bar) or the wallpaper. */
  ground: "light" | "dark" | "wall";
  /** The whole run of the pointer, or the crest risen only. */
  full?: boolean;
}

const USER = { mode: "full", material: "light", colorMode: "dark", acrylic: true, reserveSpace: true, fullFollowsApp: true, opacity: 1, hoverEffect: "wave", motion: "elastic", elasticity: 65 };
const APPS = { light: { body: "#f9f9f9", bar: "rgb(243,243,243)", text: "rgba(0,0,0,0.55)" }, dark: { body: "#1e1e1e", bar: "rgb(0,122,204)", text: "rgba(255,255,255,0.6)" } } as const;

const MATERIALS: BarMaterial[] = ["default", "light", "crystal", "ice", "smoke", "pearl", "pearlDark"];
const SCENES: Scene[] = [
  { name: "user-light-app", label: "His bar over a light app", config: USER, light: false, ground: "light", full: true },
  { name: "user-dark-app", label: "His bar over a dark app", config: USER, light: false, ground: "dark", full: true },
  { name: "user-wallpaper", label: "His bar over the wallpaper", config: USER, light: false, ground: "wall", full: true },
  { name: "user-window", label: "His bar at 75 % over the wallpaper", config: { ...USER, opacity: 0.75 }, light: false, ground: "wall", full: true },
  ...MATERIALS.flatMap((material) =>
    (["wall", "dark"] as const).map((ground) => ({ name: `full-${material}-${ground}`, label: `${material}, full, over ${ground === "wall" ? "the wallpaper" : "an app"}`, config: { ...USER, material, opacity: 0.75 }, light: false, ground })),
  ),
  { name: "lights-half", label: "The light bar at 50 % opacity", config: { ...USER, opacity: 0.5 }, light: false, ground: "dark", full: true },
  { name: "lights-strip", label: "The light bar floating, space kept, strip in the app's colour", config: { ...USER, mode: "floating", stripFollowsApp: true, opacity: 0.6 }, light: false, ground: "dark", full: true },
  { name: "lights-top", label: "The light bar on the top edge", config: USER, light: false, edge: "top", ground: "dark", full: true },
  { name: "floating-strip", label: "Floating, space kept, strip in the app's colour (default, acrylic)", config: { ...USER, mode: "floating", material: "default", stripFollowsApp: true, opacity: 0.85 }, light: false, ground: "dark", full: true },
  { name: "floating-free", label: "Floating, no space kept (light glass)", config: { ...USER, mode: "floating", reserveSpace: false }, light: false, ground: "light", full: true },
  ...MATERIALS.flatMap((material) =>
    (material.startsWith("pearl") ? [material === "pearl"] : [false, true]).flatMap((light) =>
      (["reserve", "free"] as const).map((space) => ({
        name: `material-${material}-${light ? "light" : "dark"}-${space}`,
        label: `${material}, ${light ? "light" : "dark"}, see-through, floating ${space === "reserve" ? "with space kept, over the wallpaper" : "over an app"}`,
        config: { ...USER, mode: "floating", material, colorMode: light ? "light" : "dark", opacity: 0.6, acrylic: material === "default", reserveSpace: space === "reserve", stripFollowsApp: false },
        light,
        ground: space === "reserve" ? ("wall" as const) : light ? ("dark" as const) : ("light" as const),
      })),
    ),
  ),
  ...(["top", "left", "right"] as const).map((edge) => ({ name: `edge-${edge}`, label: `Floating on the ${edge} edge (default, dark)`, config: { ...USER, mode: "floating", material: "default", reserveSpace: false, opacity: 0.9 }, light: false, edge, ground: "dark" as const })),
];

// ---------- the windows ----------

const box = { w: 0, h: 0 };
const APP_PX = 70;
/** `probe`: the backdrop behind the dock in FLECK, for the fleck check. */
const ground = store({ kind: "wall" as Scene["ground"], edge: "bottom" as Edge, n: 0, probe: false });
let wallImage: { rgba: Uint8Array; width: number; height: number; premultiplied: boolean; cacheKey: string } | null = null;
/** Where the dock window lies in the backdrop's window, logical px; whether the wallpaper lies behind it (space kept). */
let inBack = { x: 0, y: 0, w: 0, h: 0 };
let wallUnder = false;

/** The fleck check: the strip in pure red, pure green behind the dock; nothing the dock or the crest draws there has more than a little green. */
const FLECK_STRIP = "rgb(255,0,0)";
const FLECK = "#00ff00";
const FLECK_GREEN = 80;

function Backdrop() {
  void ground.n;
  const app = ground.kind === "wall" ? null : APPS[ground.kind];
  return (
    <Window title="WindowsBar wave shots backdrop" width={800} height={200} frameless resizable={false} skipTaskbar clickThrough activation="never" level="alwaysOnTop" chrome="none">
      <View style={{ position: "relative", flex: 1, background: ground.probe ? FLECK : (app?.body ?? "#000000") }}>
        {wallImage && !ground.probe ? <Image src={wallImage} width={wallImage.width / screenScale} height={wallImage.height / screenScale} fit="fill" style={{ position: "absolute", left: 0, top: 0, radius: 0 }} /> : null}
        {app ? (
          <View style={{ position: "absolute", ...appSide(), background: app.body }}>
            {Array.from({ length: 12 }, (_, i) => (
              <Text key={i} size={13} color={app.text} style={{ position: "absolute", left: 40 + (i % 4) * 420, top: 12 + Math.floor(i / 4) * 18 }}>
                The quick brown fox jumps over the lazy dog
              </Text>
            ))}
          </View>
        ) : null}
        {/* The app's status bar right by the bar: the colour the bar follows. */}
        {app ? <View style={{ position: "absolute", ...barSide(), background: app.bar }} /> : null}
      </View>
    </Window>
  );
}

/** Where the app lies in the backdrop: past the dock's inner edge, and behind the dock too where no space is kept for it. */
function appSide() {
  const { x, y, w, h } = inBack;
  if (!wallUnder) return { left: 0, top: 0, right: 0, bottom: 0 };
  return ground.edge === "bottom" ? { left: 0, right: 0, top: 0, height: y } : ground.edge === "top" ? { left: 0, right: 0, top: y + h, bottom: 0 } : ground.edge === "left" ? { top: 0, bottom: 0, left: x + w, right: 0 } : { top: 0, bottom: 0, left: 0, width: x };
}

/** The app's last rows by the dock, in the backdrop. */
function barSide() {
  const t = 22;
  const { x, y, w, h } = inBack;
  return ground.edge === "bottom" ? { left: 0, right: 0, top: y - t, height: t } : ground.edge === "top" ? { left: 0, right: 0, top: y + h, height: t } : ground.edge === "left" ? { top: 0, bottom: 0, left: x + w, width: t } : { top: 0, bottom: 0, left: x - t, width: t };
}

/** A free dock's window, which follows its box: where its middle and its bottom stay (physical px). */
let hug: { centre: number; bottom: number } | null = null;
const app = createApp(() => <DockView onSize={(w, h) => {
  Object.assign(box, { w, h });
  if (hug) app.setBounds({ x: Math.round(hug.centre - px(w) / 2), y: hug.bottom - px(h), width: px(w), height: px(h), physical: true });
}} onContextMenu={() => {}} />, {
  renderer: "auto",
  // As main.tsx draws the dock.
  msaa: 8,
  maxFps: null,
  renderAfterHandlers: false,
  onError: ({ error, source }) => console.error(`[${source}]`, error),
});
await app.ready;
const { screens } = await app.screens();
const screen = screens.find((s) => s.primary)!;
screenScale = screen.scale;
const hz = win32.refreshRate();
app.setMaxFps(hz > 120 ? hz / 2 : null);
dockHwnd = Number(app.nativeHandle());
Object.assign(config, { widgets: [{ id: "harness-tiles", type: "harness", config: {} }], autoHide: false, hideNativeTaskbar: false, barEdge: "wave", waveHeight: 12, appLight: true, pointerLight: true, lightStrength: 100 });
dockUi.shown = true;
const back = app.openWindow(Backdrop, { id: "backdrop", renderer: "cpu" });
await back.ready;
const backHwnd = Number(back.nativeHandle());
await initGlass(app);
initWave(app);

const px = (n: number) => Math.round(n * screenScale);

// ---------- the screen ----------

const { dlopen, FFIType, ptr, toArrayBuffer } = await import("bun:ffi");
const { deflateSync } = await import("node:zlib");
const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function encodePng(rgba: Uint8Array, w: number, h: number) {
  const rows = new Uint8Array(h * (w * 4 + 1));
  for (let row = 0; row < h; row++) rows.set(rgba.subarray(row * w * 4, (row + 1) * w * 4), row * (w * 4 + 1) + 1);
  const chunk = (type: string, body: Uint8Array) => {
    const chunkOut = new Uint8Array(12 + body.length);
    const view = new DataView(chunkOut.buffer);
    view.setUint32(0, body.length);
    chunkOut.set(new TextEncoder().encode(type), 4);
    chunkOut.set(body, 8);
    view.setUint32(8 + body.length, crc(chunkOut.subarray(4, 8 + body.length)));
    return chunkOut;
  };
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, w);
  new DataView(head.buffer).setUint32(4, h);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", new Uint8Array(0))]);
}
const user32 = dlopen("user32.dll", {
  GetDC: { args: [FFIType.u64], returns: FFIType.u64 },
  FindWindowExW: { args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
}).symbols;
const gdi32 = dlopen("gdi32.dll", {
  CreateCompatibleDC: { args: [FFIType.u64], returns: FFIType.u64 },
  CreateDIBSection: { args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SelectObject: { args: [FFIType.u64, FFIType.u64], returns: FFIType.u64 },
  DeleteObject: { args: [FFIType.u64], returns: FFIType.i32 },
  BitBlt: { args: [FFIType.u64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u64, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
}).symbols;
const desktopDc = user32.GetDC(0n);
const memDc = gdi32.CreateCompatibleDC(desktopDc);

type Grab = { rgba: Uint8Array; w: number; h: number };
/** What the screen shows in `r` (physical px), as DWM composes it (CAPTUREBLT: the layered windows too). */
function grab(r: Rect): Grab {
  const [w, h] = [r.right - r.left, r.bottom - r.top];
  const info = new Int32Array(10);
  info[0] = 40;
  info[1] = w;
  info[2] = -h;
  new Uint16Array(info.buffer).set([1, 32], 6);
  const at = new BigUint64Array(1);
  const bitmap = gdi32.CreateDIBSection(memDc, ptr(info), 0, ptr(at), 0n, 0);
  const old = gdi32.SelectObject(memDc, bitmap);
  gdi32.BitBlt(memDc, 0, 0, w, h, desktopDc, r.left, r.top, 0x00cc0020 | 0x40000000);
  const rgba = new Uint8Array(toArrayBuffer(Number(at[0]) as never, 0, w * h * 4)).slice();
  gdi32.SelectObject(memDc, old);
  gdi32.DeleteObject(bitmap);
  for (let i = 0; i < rgba.length; i += 4) {
    const b = rgba[i]!;
    rgba[i] = rgba[i + 2]!;
    rgba[i + 2] = b;
    rgba[i + 3] = 255;
  }
  return { rgba, w, h };
}

/**
 * What goes to the monitor in `r`: desktop duplication, by ffmpeg. A grab reads the screen as Windows
 * composes it for a display without HDR, whatever it shows: see-through windows lie over each other
 * otherwise there (dock/blend.ts). Taken as light, 16 bits a channel (the 8-bit picture is cut off at
 * the display's own white, under a window's with HDR), and given back as the values a window has: its
 * white is told from the grab of the same px, right wherever a window is opaque.
 */
async function shown(r: Rect): Promise<Grab> {
  const [w, h] = [r.right - r.left, r.bottom - r.top];
  const args = ["ffmpeg", "-v", "error", "-filter_complex", `ddagrab=output_idx=0:framerate=30:video_size=${w}x${h}:offset_x=${r.left}:offset_y=${r.top}:draw_mouse=0:output_fmt=rgbaf16,hwdownload,format=rgbaf16le`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgbaf16le", "-"];
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "inherit", windowsHide: true });
  const read = await new Response(child.stdout).arrayBuffer();
  if (read.byteLength !== w * h * 8) throw new Error(`ffmpeg gave ${read.byteLength} bytes of ${w}x${h}`);
  const light = new Float16Array(read);
  const plain = grab(r).rgba;
  const ratios: number[] = [];
  for (let i = 0; i < light.length; i += 4) if (plain[i + 1]! > 60) ratios.push(light[i + 1]! / lightOf(plain[i + 1]!));
  const white = ratios.length ? ratios.sort((a, b) => a - b)[ratios.length >> 1]! : 1;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < rgba.length; i++) rgba[i] = i % 4 === 3 ? 255 : Math.round(valueOf(Math.max(0, Math.min(1, light[i]! / white))));
  return { rgba, w, h };
}

/** `g` cut to `r` (px of g) and grown `zoom` times, each px a square. */
function zoomed(g: Grab, r: { x: number; y: number; w: number; h: number }, zoom: number): Grab {
  const w = r.w * zoom;
  const h = r.h * zoom;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.min(g.w - 1, Math.max(0, r.x + Math.floor(x / zoom)));
      const sy = Math.min(g.h - 1, Math.max(0, r.y + Math.floor(y / zoom)));
      rgba.set(g.rgba.subarray((sy * g.w + sx) * 4, (sy * g.w + sx) * 4 + 4), (y * w + x) * 4);
    }
  return { rgba, w, h };
}

/** How two grabs differ: px whose colour differs at all, by more than 2 in a channel, the most it does, and the box of those over 2 (px of the grabs). */
function differ(a: Grab, b: Grab) {
  let any = 0;
  let over2 = 0;
  let most = 0;
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let i = 0; i < a.rgba.length; i += 4) {
    const d = Math.max(Math.abs(a.rgba[i]! - b.rgba[i]!), Math.abs(a.rgba[i + 1]! - b.rgba[i + 1]!), Math.abs(a.rgba[i + 2]! - b.rgba[i + 2]!));
    if (d) any++;
    if (d > 2) {
      over2++;
      const [x, y] = [(i / 4) % a.w, Math.floor(i / 4 / a.w)];
      Object.assign(box, { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x), bottom: Math.max(box.bottom, y) });
    }
    most = Math.max(most, d);
  }
  return { any, over2, most, ...(over2 ? { box } : {}) };
}

function ownWindow(title: string) {
  const name = Buffer.from(`${title}\0`, "utf16le");
  const pid = new Uint32Array(1);
  let h = 0n;
  while ((h = user32.FindWindowExW(0n, h, null, ptr(name)))) {
    user32.GetWindowThreadProcessId(h, ptr(pid));
    if (pid[0] === process.pid) return Number(h);
  }
  return 0;
}
const crestShown = () => {
  const h = ownWindow("WindowsBar Wave");
  return !!h && !!user32.IsWindowVisible(BigInt(h));
};

// ---------- a scene ----------

const Y = screen.y + px(380);
const sheets = new Map<string, Sheet>();
const numbers: Record<string, unknown>[] = [];

/** Lays the dock for `scene` and the backdrop around it; the dock window's and the backdrop's rects (physical px). */
async function lay(scene: Scene) {
  const edge = scene.edge ?? "bottom";
  Object.assign(config, scene.config);
  taskbarPrefs.edge = edge;
  modeShown.light = scene.light;
  const appBar = scene.ground === "wall" ? null : APPS[scene.ground].bar;
  appColor.color = appBar;
  await sleep(200);
  const t = ui.dock.height;
  const vertical = edge === "left" || edge === "right";
  let dock: Rect;
  hug = null;
  if (config.mode !== "full" && !config.reserveSpace) {
    // The free dock's window hugs its box (Dock.tsx onSize), here as the dock's own does: centred, on its edge.
    await sleep(200);
    const [w, h] = [px(box.w), px(box.h)];
    dock = vertical
      ? { left: screen.x + px(edge === "left" ? 300 : 1300), top: screen.y + px(160), right: 0, bottom: 0 }
      : { left: screen.x + Math.round((screen.width - w) / 2), top: Y, right: 0, bottom: 0 };
    dock.right = dock.left + w;
    dock.bottom = dock.top + h;
    if (!vertical) hug = { centre: screen.x + screen.width / 2, bottom: dock.bottom };
  } else {
    const thick = px(t + windowOverlapPx() + (config.mode === "full" ? 0 : 2 * Number(config.bottomMargin)));
    dock = vertical
      ? { left: screen.x + px(edge === "left" ? 300 : 1300), top: screen.y + px(100), right: 0, bottom: screen.y + px(100) + px(760) }
      : { left: screen.x, top: Y, right: screen.x + screen.width, bottom: Y + thick };
    if (vertical) dock.right = dock.left + thick;
  }
  app.setBounds({ x: dock.left, y: dock.top, width: dock.right - dock.left, height: dock.bottom - dock.top, physical: true });
  const room = px(APP_PX);
  const around: Rect = {
    left: dock.left - (edge === "right" ? room : edge === "left" ? 0 : 0),
    top: dock.top - (edge === "bottom" ? room : 0),
    right: dock.right + (edge === "left" ? room : 0),
    bottom: dock.bottom + (edge === "top" ? room : 0),
  };
  inBack = { x: (dock.left - around.left) / screenScale, y: (dock.top - around.top) / screenScale, w: (dock.right - dock.left) / screenScale, h: (dock.bottom - dock.top) / screenScale };
  // Space kept: the wallpaper lies behind the dock; else the app goes on behind it.
  wallUnder = scene.ground === "wall" || !!config.reserveSpace;
  const wall = wallUnder ? await wallpaperPixels(around) : null;
  wallImage = wall && { rgba: new Uint8Array(wall.data.buffer), width: wall.width, height: wall.height, premultiplied: true, cacheKey: `wall:${Object.values(around).join(",")}` };
  Object.assign(ground, { kind: scene.ground, edge });
  ground.n++;
  back.setBounds({ x: around.left, y: around.top, width: around.right - around.left, height: around.bottom - around.top, physical: true });
  back.show({ activate: false });
  refreshGlass();
  refreshWave();
  await sleep(1200);
  // Under the glass window and the crest's, which go right behind the dock.
  const glassHwnd = ownWindow("WindowsBar Glass");
  await win32.setWindowPosOffThread(backHwnd as never, glassHwnd && user32.IsWindowVisible(BigInt(glassHwnd)) ? glassHwnd : dockHwnd, around.left, around.top, around.right - around.left, around.bottom - around.top, 0x10);
  restackWave();
  await sleep(400);
  return { dock, around, edge, vertical };
}

/** The pointer at `along` logical px of the bar, as its hover tells it (lights.tsx pointerLightProps). */
const pointAt = (along: number, vertical: boolean) => pointerLightProps().onPointerMove?.(vertical ? { x: 10, y: along } : { x: along, y: 10 });
const leave = () => pointerLightProps().onPointerLeave?.();

async function shoot(scene: Scene) {
  const { dock, around, edge, vertical } = await lay(scene);
  // The bar in the dock window (logical): where it starts along its edge, how long it is, and its inner side.
  const box = (await app.layoutAsync([GLASS_BAR]))![GLASS_BAR]!;
  const offset = vertical ? box.y : box.x;
  const barLength = vertical ? box.borderHeight : box.borderWidth;
  const inner = edge === "bottom" ? box.y : edge === "top" ? box.y + box.borderHeight : edge === "left" ? box.x + box.borderWidth : box.x;
  if (argv.includes("--fleck")) {
    // The fleck check alone.
    if (config.mode === "full" || !config.reserveSpace || !config.stripFollowsApp || vertical) return;
    const result = { scene: scene.name, fleck: await fleckCheck(dock, px(inner), barLength) };
    numbers.push(result);
    console.log(JSON.stringify(result));
    return;
  }
  if (argv.includes("--resize")) {
    if (edge !== "bottom" || !scene.full) return;
    const result = await resize(scene, dock, around, inner);
    numbers.push(result);
    console.log(JSON.stringify(result));
    return;
  }
  if (argv.includes("--match")) {
    if (vertical) return;
    const result = { scene: scene.name, ...(await matches(scene.name, dock, around, px(inner), offset, barLength)) };
    numbers.push(result);
    console.log(JSON.stringify(result));
    return;
  }
  if (sliding) {
    if (scene.name !== "user-window") return;
    const result = { scene: scene.name, front: await frontChanges(dock, around, px(inner), offset) };
    numbers.push(result);
    console.log(JSON.stringify(result));
    return;
  }
  if (argv.includes("--switch")) {
    if (!config.fullFollowsApp || config.mode !== "full" || scene.ground === "wall") return;
    const row = px(inner) + dock.top - around.top;
    const colour = appColor.color;
    const steps: Record<string, unknown>[] = [];
    for (const [n, seen] of [colour, null, colour, null].entries()) {
      appColor.color = seen;
      // As main.tsx has the glass follow the app's colour.
      refreshGlass();
      await sleep(1200);
      // Away from the app's light, which lies along the same row.
      const along = barLength * 0.2;
      const hold = setInterval(() => pointAt(along, vertical), 16);
      await sleep(900);
      const g = grab(around);
      clearInterval(hold);
      leave();
      const middle = px(offset + along) + dock.left - around.left;
      const mean = (y: number, x: number) => {
        let sum = 0;
        for (let k = -20; k < 20; k++) for (let c = 0; c < 3; c++) sum += g.rgba[(y * g.w + x + k) * 4 + c]!;
        return sum / 120;
      };
      const z = zoomed(g, { x: middle - px(110), y: row - px(24), w: px(220), h: px(44) }, 4);
      await Bun.write(join(frames, `${scene.name}-switch-${n + 1}.png`), encodePng(z.rgba, z.w, z.h));
      steps.push({ over: seen ?? "desktop", underCrest: +(mean(row, middle) - mean(row + 1, middle)).toFixed(1), beside: +(mean(row, middle + px(400)) - mean(row + 1, middle + px(400))).toFixed(1) });
      await sleep(900);
    }
    appColor.color = colour;
    const result = { scene: scene.name, steps };
    numbers.push(result);
    console.log(JSON.stringify(result));
    return;
  }
  const whole = grab(around);
  config.barEdge = "straight";
  refreshWave();
  await sleep(700);
  const straight = grab(around);
  config.barEdge = "wave";
  refreshWave();
  await sleep(700);
  const rest = grab(around);
  const atRest = { ...differ(straight, rest), crestWindowShown: crestShown(), againAfterToggle: differ(whole, rest).over2 };
  if (argv.includes("--whole")) await Bun.write(join(frames, `${scene.name}-whole.png`), encodePng(rest.rgba, rest.w, rest.h));
  const zoom = scene.full ? 3 : 2;
  // The grab inside the bar from 3 px past its inner edge: past the rim the crest takes.
  const line = px(inner) + (vertical ? dock.left - around.left : dock.top - around.top);
  const pastRim = (g: Grab) =>
    edge === "bottom" ? zoomed(g, { x: 0, y: line + 3, w: g.w, h: g.h - line - 3 }, 1)
    : edge === "top" ? zoomed(g, { x: 0, y: 0, w: g.w, h: line - 3 }, 1)
    : edge === "left" ? zoomed(g, { x: 0, y: 0, w: line - 3, h: g.h }, 1)
    : zoomed(g, { x: line + 3, y: 0, w: g.w - line - 3, h: g.h }, 1);
  const cropAt = (along: number) => {
    const half = px(scene.full ? 200 : 170);
    const c = px(offset + along) + (vertical ? dock.top - around.top : dock.left - around.left);
    const w = 2 * half;
    // From 40 px past the bar's inner edge to 60 % into the bar.
    const deep = px(40) + px(ui.dock.height * 0.6);
    const from = edge === "bottom" || edge === "right" ? line - px(40) : line - px(ui.dock.height * 0.6);
    if (vertical) return { x: Math.max(0, from), y: Math.max(0, c - half), w: deep, h: w };
    return { x: Math.max(0, Math.min(around.right - around.left - w, c - half)), y: Math.max(0, from), w, h: deep };
  };
  const sheet = sheets.get(scene.name.split("-")[0]!) ?? { title: "", frames: [] };
  const save = async (name: string, label: string, along: number, g = grab(around)) => {
    const z = zoomed(g, cropAt(along), zoom);
    const file = join(frames, `${scene.name}-${name}.png`);
    await Bun.write(file, encodePng(z.rgba, z.w, z.h));
    sheet.frames.push({ file, label: `${scene.label}: ${label}`, width: z.w, height: z.h });
  };
  // Over the app in front, where its light falls from the edge.
  const front = await frontTile?.measureAsync();
  const mid = front ? (vertical ? front.y + front.height / 2 : front.x + front.width / 2) - offset : barLength * 0.42;
  await save("rest", `at rest (differs from the straight edge in ${atRest.any} px, at most ${atRest.most}/255)`, mid, rest);
  // Coming: the pointer onto the bar. Inside the bar past its rim each of the first frames is as at rest: nothing of the bar goes missing as the crest comes.
  pointAt(mid, vertical);
  const keep = setInterval(() => pointAt(mid, vertical), 16);
  const comingStart = performance.now();
  const coming = { frames: 0, worstOver2: 0, most: 0 };
  while (performance.now() - comingStart < 120) {
    const d = differ(pastRim(rest), pastRim(grab(around)));
    coming.frames++;
    coming.worstOver2 = Math.max(coming.worstOver2, d.over2);
    coming.most = Math.max(coming.most, d.most);
    await sleep(1);
  }
  if (scene.full) await save("coming", "the pointer just came (120 ms)", mid);
  await sleep(640);
  const risenShown = crestShown();
  const risen = grab(around);
  // Inside the bar past its rim, the crest changes nothing: as with the straight edge under the same pointer.
  config.barEdge = "straight";
  refreshWave();
  await sleep(500);
  const straightRisen = grab(around);
  const belowRim = differ(pastRim(risen), pastRim(straightRisen));
  if (argv.includes("--below") && belowRim.box && edge === "bottom") {
    // Where they differ, 6x: the wave's, then the straight edge's.
    const r = { x: Math.max(0, belowRim.box.left - 40), y: Math.max(0, line - 6), w: belowRim.box.right - belowRim.box.left + 80, h: belowRim.box.bottom + 3 + 12 };
    for (const [name, g] of [["below-wave", risen], ["below-straight", straightRisen]] as const) {
      const z = zoomed(g, r, 6);
      await Bun.write(join(frames, `${scene.name}-${name}.png`), encodePng(z.rgba, z.w, z.h));
    }
  }
  config.barEdge = "wave";
  refreshWave();
  await sleep(700);
  const crestRect = risenShown ? win32.windowRect(ownWindow("WindowsBar Wave") as never) : null;
  await save("risen", "the crest risen under the pointer", mid, risen);
  clearInterval(keep);
  // Close, consecutive frames of a bottom bar's edge: `around` px of the screen about `along`, from 24 px past the edge to 10 px into the bar.
  const close = sheets.get(`close-${scene.name.split("-")[0]}`) ?? { title: "Close up (4x), consecutive frames", frames: [] };
  sheets.set(`close-${scene.name.split("-")[0]}`, close);
  const closeRect = (along: number): Rect => {
    const half = px(110);
    const c = Math.max(dock.left + half, Math.min(dock.right - half, dock.left + px(offset + along)));
    return { left: c - half, right: c + half, top: around.top + line - px(24), bottom: around.top + line + px(10) };
  };
  const saveClose = async (shots: { g: Grab; ms: number }[], name: string, label: string) => {
    for (const [n, { g, ms }] of shots.entries()) {
      const z = zoomed(g, { x: 0, y: 0, w: g.w, h: g.h }, 4);
      const file = join(frames, `${scene.name}-${name}-${n + 1}.png`);
      await Bun.write(file, encodePng(z.rgba, z.w, z.h));
      close.frames.push({ file, label: `${scene.label}: ${label}, frame ${n + 1} (${ms.toFixed(1)} ms)`, width: z.w, height: z.h });
    }
  };
  if (scene.full && !vertical) {
    await saveClose([{ g: zoomed(risen, { x: closeRect(mid).left - around.left, y: closeRect(mid).top - around.top, w: px(220), h: px(34) }, 1), ms: 0 }], "risen-close", "risen, its feet");
    // Crossing at 900 px/s: six frames in a row, past its first quarter second.
    const start = performance.now();
    let along = mid;
    const run: { g: Grab; ms: number }[] = [];
    let at = 0;
    await new Promise<void>((done) => {
      const step = () => {
        const t = (performance.now() - start) / 1000;
        along = mid + 900 * t;
        pointAt(along, vertical);
        if (t > 0.2 && run.length < 6) {
          at ||= along - 30;
          run.push({ g: grab(closeRect(at)), ms: performance.now() - start });
        }
        if (t < 0.4) setTimeout(step, 4);
        else done();
      };
      step();
    });
    await saveClose(run, "crossing", "crossing at 900 px/s");
    await sleep(600);
    if (config.mode !== "full") {
      // Near a rounded end: lower, fading before the corner.
      const near = barLength - 14;
      const hold = setInterval(() => pointAt(near, vertical), 16);
      await sleep(800);
      await save("corner", "the pointer at the bar's rounded end", near - 120);
      clearInterval(hold);
      along = near;
    }
    leave();
    const gone = performance.now();
    const sinking: { g: Grab; ms: number }[] = [];
    for (let n = 0; n < 6; n++) {
      await sleep(Math.max(0, gone + 30 * n - performance.now()));
      sinking.push({ g: grab(closeRect(Math.min(along, barLength - 110))), ms: performance.now() - gone });
    }
    await saveClose(sinking, "sinking", "the pointer gone: sinking");
    await sleep(Math.max(0, gone + 90 - performance.now()));
    await save("leaving", "the pointer gone (90 ms): sinking", along);
  } else leave();
  await sleep(2000);
  const after = grab(around);
  const settled = { ...differ(straight, after), crestWindowShown: crestShown() };
  if (scene.full) await save("settled", `settled (differs from the straight edge in ${settled.any} px)`, mid, after);
  const fleck = config.mode !== "full" && config.reserveSpace && config.stripFollowsApp && !vertical ? await fleckCheck(dock, px(inner), barLength) : undefined;
  const result = { scene: scene.name, atRest, coming, risen: { crestWindowShown: risenShown, crestRect, belowRim, dock, around }, settled, fleck };
  numbers.push(result);
  console.log(JSON.stringify(result));
  sheet.title = scene.name.startsWith("user") ? "His bar: full, bottom, light glass, dark, acrylic, space kept, follows the app, opaque, icon wave, elastic 65" : scene.name.startsWith("floating") ? "Floating bar" : scene.name.startsWith("material") ? "Each material, see-through (60 %)" : "Other edges";
  sheets.set(scene.name.split("-")[0]!, sheet);
}

/**
 * A bottom strip painted in the app's colour: the pointer crosses the bar at several speeds, and the
 * strip above the bar's edge is grabbed at every step, then while the crest sinks. Anything there but
 * the strip's colour or the crest's (the backdrop behind the dock showing) counts: px over
 * FLECK_GREEN in green. No light is cast, whose white has green in it.
 */
async function fleckCheck(dock: Rect, line: number, barLength: number) {
  const was = { appLight: config.appLight, pointerLight: config.pointerLight, colour: appColor.color };
  Object.assign(config, { appLight: false, pointerLight: false });
  appColor.color = FLECK_STRIP;
  ground.probe = true;
  ground.n++;
  await sleep(1200);
  const band: Rect = { left: dock.left, right: dock.right, top: dock.top, bottom: dock.top + line };
  const count = (g: Grab) => {
    let n = 0;
    let most = 0;
    for (let i = 1; i < g.rgba.length; i += 4) {
      most = Math.max(most, g.rgba[i]!);
      if (g.rgba[i]! > FLECK_GREEN) n++;
    }
    return { n, most };
  };
  const atRest = count(grab(band));
  const runs = [];
  // The last run: the app in front changes colour (red to blue, which has no green either) under the crest, and back.
  for (const [speed, wipe] of [[300, false], [900, false], [2500, false], [600, true]] as const) {
    const [from, to] = [40, barLength - 40];
    const start = performance.now();
    // `when`: ms of each flecked frame from the pointer's coming, or ("gone+") from its leaving.
    const tally = { speed, wipe, frames: 0, flecked: 0, worstPx: 0, mostGreen: 0, when: [] as string[] };
    let gone = 0;
    const take = () => {
      const c = count(grab(band));
      tally.frames++;
      if (c.n) {
        tally.flecked++;
        tally.when.push(gone ? `gone+${(performance.now() - gone).toFixed(0)}` : (performance.now() - start).toFixed(0));
      }
      tally.worstPx = Math.max(tally.worstPx, c.n);
      tally.mostGreen = Math.max(tally.mostGreen, c.most);
    };
    for (;;) {
      const t = performance.now() - start;
      const along = from + (speed * t) / 1000;
      if (along > to) break;
      if (wipe) appColor.color = t > 300 && t < 900 ? "rgb(0,0,255)" : FLECK_STRIP;
      pointAt(along, false);
      take();
      await sleep(2);
    }
    leave();
    gone = performance.now();
    while (performance.now() - gone < 700) {
      take();
      await sleep(2);
    }
    runs.push(tally);
    await sleep(800);
  }
  Object.assign(config, { appLight: was.appLight, pointerLight: was.pointerLight });
  appColor.color = was.colour;
  ground.probe = false;
  ground.n++;
  await sleep(800);
  return { atRest, runs };
}

/** The crest risen at three places of a bar without tiles near them: the mean colour of its px 1 to 7 over the edge and of the bar's 2 to 8 under it, 16 px along, and the most they differ. */
async function matches(name: string, dock: Rect, around: Rect, inner: number, offset: number, barLength: number) {
  const line = inner + dock.top - around.top;
  const edge: (number | "front")[] = config.mode === "full" ? [0.12, 0.3, 0.88] : [0.3, 0.5, 0.7];
  // Under the light of the app in front too.
  const front = await frontTile?.measureAsync();
  if (front) edge.push("front");
  const out: Record<string, unknown> = {};
  let most = 0;
  let drop = 0;
  for (const share of edge) {
    const along = share === "front" ? front!.x + front!.width / 2 - offset : barLength * share;
    for (let n = 0; n < 12; n++) {
      pointAt(along - 11 + n, false);
      await sleep(12);
    }
    await sleep(900);
    const g = await shown(around);
    const middle = px(offset + along) + dock.left - around.left;
    const mean = (from: number, to: number) => {
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = from; y < to; y++) for (let x = middle - 8; x < middle + 8; x++, n++) for (let c = 0; c < 3; c++) sum[c] = sum[c]! + g.rgba[(y * g.w + x) * 4 + c]!;
      return sum.map((v) => Math.round(v / n));
    };
    const [crest, bar] = [mean(line - 7, line - 1), mean(line + 2, line + 8)];
    out[share] = `${crest} / ${bar}`;
    most = Math.max(most, ...crest.map((v, c) => Math.abs(v - bar[c]!)));
    // What a drop coming out there is told the bar shows (menu/drop.tsx), against the crest, which is drawn in the same values.
    const told = barAlong(px(along), 1, 1)?.body[0];
    const plain = grab(around);
    const own = [0, 1, 2].map((c) => {
      let sum = 0;
      for (let y = line - 7; y < line - 1; y++) for (let x = middle - 8; x < middle + 8; x++) sum += plain.rgba[(y * plain.w + x) * 4 + c]! / 96;
      return sum;
    });
    drop = told ? Math.max(drop, ...own.map((v, c) => Math.round(Math.abs(v - told[c]!)))) : NaN;
    const z = zoomed(g, { x: middle - px(110), y: line - px(26), w: px(220), h: px(56) }, 3);
    await Bun.write(join(frames, `match-${name}-${share}.png`), encodePng(z.rgba, z.w, z.h));
    leave();
    await sleep(500);
  }
  // The pointer's light: the brightest px of the edge's line under the pointer, straight and on the crest, with it and without.
  const along = barLength * (edge[1] as number);
  const middle = px(offset + along) + dock.left - around.left;
  const brightest = async (barEdge: "straight" | "wave", pointerLight: boolean) => {
    Object.assign(config, { barEdge, pointerLight });
    refreshWave();
    await sleep(700);
    for (let n = 0; n < 12; n++) {
      pointAt(along - 11 + n, false);
      await sleep(12);
    }
    await sleep(900);
    const g = grab(around);
    let best = 0;
    for (let y = line - px(ui.dock.height * 0.5); y < line + 3; y++) {
      let sum = 0;
      for (let x = middle - 6; x < middle + 6; x++) for (let c = 0; c < 3; c++) sum += g.rgba[(y * g.w + x) * 4 + c]!;
      const own = sum / 36;
      if (y >= line - 22) best = Math.max(best, own);
    }
    const z = zoomed(g, { x: middle - px(110), y: line - px(26), w: px(220), h: px(56) }, 3);
    await Bun.write(join(frames, `light-${name}-${barEdge}-${pointerLight ? "on" : "off"}.png`), encodePng(z.rgba, z.w, z.h));
    leave();
    await sleep(500);
    return Math.round(best);
  };
  const light = config.material === "light" ? { straight: [await brightest("straight", false), await brightest("straight", true)], wave: [await brightest("wave", false), await brightest("wave", true)] } : undefined;
  return { most, drop: Number.isNaN(drop) ? "read off the screen" : drop, ...out, light };
}

/**
 * The app in front changing while the pointer rests on a tile, no move of it telling the bar: at each
 * step the crest's colour 3 px over the bar's edge against the bar's 3 px under it, the most they
 * differ (mean of 20 px along, a channel), once all has come to rest.
 */
async function frontChanges(dock: Rect, around: Rect, inner: number, offset: number) {
  const box = await tileRow!.measureAsync();
  const line = inner + dock.top - around.top;
  const slot = ui.app.slot;
  const steps: Record<string, unknown>[] = [];
  const rest = async (name: string, tile: number, at: number) => {
    front.at = at;
    await sleep(1600);
    const g = await shown(around);
    const middle = px(box!.x + (tile + 0.5) * slot) + dock.left - around.left;
    let most = 0;
    for (let x = middle - px(36); x < middle + px(36); x += 4)
      for (let c = 0; c < 3; c++) {
        let d = 0;
        for (let k = -10; k < 10; k++) d += (g.rgba[((line - 3) * g.w + x + k) * 4 + c]! - g.rgba[((line + 3) * g.w + x + k) * 4 + c]!) / 20;
        most = Math.max(most, Math.abs(d));
      }
    const z = zoomed(g, { x: middle - px(130), y: line - px(26), w: px(260), h: px(50) }, 4);
    await Bun.write(join(frames, `front-${steps.length}-${name}.png`), encodePng(z.rgba, z.w, z.h));
    steps.push({ name, most: +most.toFixed(1) });
  };
  for (const [tile, from] of [[5, 2], [2, 7]] as const) {
    front.at = from;
    await sleep(900);
    for (let n = 0; n < 12; n++) {
      pointAt(box!.x + (tile + 0.5) * slot - offset - 11 + n, false);
      await sleep(12);
    }
    await rest(`on-${tile}-front-${from}`, tile, from);
    await rest(`on-${tile}-click`, tile, tile);
    await rest(`on-${tile}-none`, tile, -1);
    await rest(`on-${tile}-back`, tile, tile);
    await rest(`on-${tile}-away`, tile, from);
    leave();
    await sleep(900);
  }
  // The app over the bar maximized and not, under a crest at rest too: the bar in its colour, then the wallpaper again.
  const over = async (name: string, colour: string | null) => {
    appColor.color = colour;
    refreshGlass();
    await rest(name, 5, 2);
  };
  // A crest of another height: what lies under it is not read yet as the bar turns to the wallpaper.
  Object.assign(config, { waveHeight: 18 });
  appColor.color = "rgb(122,90,60)";
  refreshGlass();
  refreshWave();
  await sleep(1200);
  pointAt(box!.x + 5.5 * slot - offset - 1, false);
  await sleep(1200);
  await over("app-over", "rgb(122,90,60)");
  await over("app-gone", null);
  await over("app-again", "rgb(60,122,90)");
  await over("app-gone-again", null);
  leave();
  return steps;
}

/**
 * The bar changing size under a standing crest (bottom edge): the macOS effect's icons growing under the
 * pointer, a widget growing, edit mode coming and going. Frames of the bar about the pointer, 2x; with
 * a strip, the same again over FLECK with the strip above the bar's edge counted at every step.
 */
async function resize(scene: Scene, dock: Rect, around: Rect, inner: number) {
  const probe = config.mode !== "full" && config.reserveSpace && config.stripFollowsApp;
  const sheet = { title: `The bar changing size under the crest: ${scene.label}`, frames: [] as Frame[] };
  sheets.set(`resize-${scene.name}`, sheet);
  const line = px(inner) + dock.top - around.top;
  const front = await frontTile?.measureAsync();
  // The pointer stays at one x of the screen while the bar, the tiles and a free dock's window move under it.
  const wx = front ? front.x + front.width / 2 : (dock.right - dock.left) / 2 / screenScale;
  const sx = dock.left + wx * screenScale;
  let bar = { x: 0 };
  let row = { x: 0 };
  let left = dock.left;
  const measure = async () => {
    bar = (await app.layoutAsync([GLASS_BAR]))![GLASS_BAR]!;
    row = (await tileRow?.measureAsync()) ?? row;
    left = win32.windowRect(dockHwnd as never).left;
  };
  await measure();
  let moving = false;
  const point = async (ms: number, dx = 0, speed = 0) => {
    const start = performance.now();
    while (performance.now() - start < ms) {
      // As the bar's hover tells it: where the pointer is in the bar as laid out now.
      await measure();
      const x = (sx - left) / screenScale + dx + (speed * (performance.now() - start)) / 1000;
      pointAt(x - bar.x, false);
      tileRowProps.onPointerMove({ x: x - row.x, y: 10 });
      await sleep(8);
    }
  };
  const out = () => {
    leave();
    tileRowProps.onPointerLeave();
  };
  const shot = async (name: string, label: string) => {
    const g = grab(around);
    const half = px(320);
    const c = Math.max(half, Math.min(g.w - half, px(wx) + dock.left - around.left));
    const z = zoomed(g, { x: c - half, y: line - px(30), w: 2 * half, h: px(52) }, 2);
    const file = join(frames, `${scene.name}-resize-${name}.png`);
    await Bun.write(file, encodePng(z.rgba, z.w, z.h));
    sheet.frames.push({ file, label: `${scene.label}: ${label}`, width: z.w, height: z.h });
  };
  // The checks run either way: with shots, or with the strip watched over FLECK.
  const counted = { frames: 0, flecked: 0, worstPx: 0, byStage: {} as Record<string, number> };
  let stage = "";
  const watch = async () => {
    const band: Rect = { left: dock.left, right: dock.right, top: dock.top, bottom: dock.top + px(inner) };
    while (moving) {
      const g = grab(band);
      let n = 0;
      // Not the white of the edit controls' marks either: green over blue.
      for (let i = 1; i < g.rgba.length; i += 4) if (g.rgba[i]! > FLECK_GREEN && g.rgba[i]! > g.rgba[i + 1]! + 40) n++;
      counted.frames++;
      if (n) {
        counted.flecked++;
        counted.worstPx = Math.max(counted.worstPx, n);
        counted.byStage[stage] = (counted.byStage[stage] ?? 0) + 1;
      }
      await sleep(2);
    }
  };
  const run = async (look: (name: string, label: string) => Promise<void>) => {
    // The macOS effect: the icons under the pointer grow and push the others aside; the bar grows with them.
    stage = "macos";
    config.hoverEffect = "macos";
    await sleep(400);
    await point(80);
    await look("macos-80", "macOS effect, the pointer just came (80 ms)");
    await point(220);
    await look("macos-300", "macOS effect, 300 ms");
    await point(500, 0, 300);
    await look("macos-moving", "macOS effect, the pointer moving on at 300 px/s");
    out();
    await sleep(80);
    await look("macos-gone", "macOS effect, the pointer gone (80 ms)");
    await sleep(1500);
    config.hoverEffect = "wave";
    await sleep(400);
    // A widget growing beside the tiles while the crest stands.
    stage = "widget";
    await point(700);
    const { waveFront } = await import("../src/dock/wave-window");
    // --debug: at each step, the crest on the screen against the wave's heights then (the largest gap, logical px, and where).
    const gaps: string[] = [];
    const compare = async () => {
      const b = (await app.layoutAsync([GLASS_BAR]))![GLASS_BAR]!;
      const g = grab({ left: dock.left, right: dock.right, top: dock.top + px(inner) - 20, bottom: dock.top + px(inner) });
      const out = new Float32Array(1);
      let worst = 0;
      let at = 0;
      for (let x = Math.round(px(b.x)); x < Math.round(px(b.x + b.borderWidth)); x++) {
        let n = 0;
        for (let row = 0; row < 20; row++) {
          const p = (row * g.w + x) * 4;
          if (Math.abs(g.rgba[p]! - 0) + Math.abs(g.rgba[p + 1]! - 122) + Math.abs(g.rgba[p + 2]! - 204) > 60) n++;
        }
        waveFront((x + 0.5) / screenScale - b.x, 0, 1, out);
        if (Math.abs(n - out[0]! * screenScale) > worst) [worst, at] = [Math.abs(n - out[0]! * screenScale), x];
      }
      gaps.push(`${worst.toFixed(1)}@${at}`);
    };
    for (let grown = 8; grown <= 160; grown += 8) {
      widget.grown = grown;
      await point(25);
      if (argv.includes("--debug")) await compare();
      if (grown === 80) await look("widget-80", "a widget growing (80 px of 160)");
    }
    await point(300);
    await look("widget-160", "the widget grown");
    if (argv.includes("--debug")) {
      for (let n = 0; n < 6; n++) await compare();
      console.log("DEBUG", gaps.join(" "));
    }
    widget.grown = 0;
    await point(60);
    await look("widget-gone", "the widget gone (60 ms)");
    out();
    await sleep(1500);
    // Edit mode coming and going under the crest.
    stage = "edit";
    await point(700);
    dockUi.editing = true;
    await point(60);
    await look("edit-60", "edit mode came (60 ms)");
    await point(400);
    await look("edit-400", "edit mode (400 ms)");
    dockUi.editing = false;
    await point(60);
    await look("edit-gone", "edit mode gone (60 ms)");
    out();
    await sleep(1500);
    // The app in front changes colour under the crest: the strip or the full bar wipes to the new one.
    stage = "colour";
    const was = appColor.color;
    await point(700);
    appColor.color = ground.probe ? "rgb(0,0,255)" : "rgb(214,90,30)";
    // As main.tsx has the glass follow the app's colour.
    refreshGlass();
    for (const [wait, at] of [[60, 60], [120, 180], [120, 300], [300, 600], [900, 1500]] as const) {
      await point(wait);
      await look(`colour-${at}`, `the app's colour changing under the crest (+${at} ms)`);
    }
    appColor.color = was;
    await point(600);
    out();
    await sleep(1500);
  };
  await run(shot);
  if (!probe) return { scene: scene.name };
  const was = { appLight: config.appLight, pointerLight: config.pointerLight, colour: appColor.color };
  Object.assign(config, { appLight: false, pointerLight: false });
  appColor.color = FLECK_STRIP;
  ground.probe = true;
  ground.n++;
  await sleep(1200);
  moving = true;
  const watching = watch();
  await run(async () => {});
  moving = false;
  await watching;
  Object.assign(config, { appLight: was.appLight, pointerLight: was.pointerLight });
  appColor.color = was.colour;
  ground.probe = false;
  ground.n++;
  await sleep(800);
  return { scene: scene.name, fleck: counted };
}

const only = arg("--only");
// --full: every scene's whole run, with its close-ups.
for (const scene of SCENES) if (!only || scene.name.startsWith(only)) await shoot(argv.includes("--full") ? { ...scene, full: true } : scene);
leave();
app.close();
await Bun.write(join(out, "numbers.json"), JSON.stringify(numbers, null, 1));

// ---------- contact sheets ----------

const PAGE = 6;
for (const [name, sheet] of sheets)
  for (let page = 0; page * PAGE < sheet.frames.length; page++) {
    const list = join(out, `${name}-${page + 1}.json`);
    const file = join(out, `${name}-${page + 1}.png`);
    await Bun.write(list, JSON.stringify({ title: `${sheet.title} (${page + 1})`, frames: sheet.frames.slice(page * PAGE, (page + 1) * PAGE) }));
    const child = Bun.spawn([process.execPath, import.meta.path, "--out", out, "--sheet", list, file], { stdout: "inherit", stderr: "inherit" });
    if ((await child.exited) !== 0) throw new Error(`sheet ${file} failed`);
    console.log(file);
  }
process.exit(0);
