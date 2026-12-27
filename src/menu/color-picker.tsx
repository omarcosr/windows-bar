import { ImageData, Text, View, store, type AppHandle, type ScreenInfo } from "@tarve/core";
import { Window } from "../window";
import { POPUP_RENDERER } from "../dock/surfaces";
import { t } from "../i18n";
import { PickerOverlay, refreshRateAt, setCursorPos, type OverlayInput } from "../native/color-picker";
import { cloak } from "../native/dock-window";
import { onShellEvent } from "../native/shell-events";
import { activateWindow, cursorPos, foregroundWindow, isWindowVisible, raiseTopmost, screenPicture, type HWND, type Rect } from "../native/win32";
import { ui } from "../theme";
import { FluentGlyph } from "./dock-menu";
import { monitorAt } from "./dock-popup";
import { popupTheme, MARGIN, popupFrame, popupSurface } from "./popup";
import { corner, space, textSize } from "./look";

/**
 * The colour picker: pickColor() lets the user take the colour of any pixel on any screen. Every
 * monitor is copied as the pick begins (the frozen picture the loupe magnifies, so the loupe never
 * sees itself); an invisible window over all of them (native/color-picker.ts) takes the clicks and
 * keys; a loupe beside the pointer, moved on each frame of its window, shows the pixels around it,
 * the one under it framed, its colour and hex. A left click (or Enter) takes it and copies the hex;
 * Esc or a right click cancels; the wheel zooms, the arrow keys move the pointer one pixel.
 * Between picks nothing of it runs: the loupe window is hidden and the overlay gone.
 */

const TITLE = "WindowsBar Colour loupe";
const GRID_ID = "color-picker-grid";
/** Logical side of the magnified grid. */
const GRID = 132;
const PAD = 6;
/** The row under the grid: its hex at 100 % text. */
const FOOTER = 20;
/** The loupe window's logical size: its surface (padding at the look's density, the footer at its text) and the shadow's MARGIN around it. */
export const loupeSize = () => ({ width: GRID + 2 * space(PAD) + 2 * MARGIN, height: GRID + 3 * space(PAD) + textSize(FOOTER) + 2 * MARGIN });
/** Logical px between the pointer and the loupe's window (its surface is MARGIN further). */
const OFFSET = 10;
/** The side of one magnified pixel at each zoom step, logical px. */
export const ZOOMS = [4, 6, 8, 11, 16, 22] as const;
const FIRST_ZOOM = 2;
/** One notch of the wheel (WHEEL_DELTA). */
const NOTCH = 120;
/** How long the confirmation stays up after a pick. */
const CONFIRM_MS = 1100;
/** A window hidden just before the pick (the panel that started it, the last confirmation) leaves the screen at DWM's next frames: the copy waits for them. */
const SETTLE_MS = 50;
const VK_RETURN = 0x0d, VK_ESCAPE = 0x1b;
const NUDGES: Record<number, [number, number]> = { 0x25: [-1, 0], 0x26: [0, -1], 0x27: [1, 0], 0x28: [0, 1] };
/** Drawn where no monitor is. */
const NONE = 0x202020;

export interface Point {
  x: number;
  y: number;
}

// ---------- Colours ----------

/** "#rrggbb" of a colour packed as 0xRRGGBB. */
export const hexOf = (rgb: number) => "#" + (rgb & 0xffffff).toString(16).padStart(6, "0");

/** The 0xRRGGBB of "#rrggbb" (either case); null for anything else. */
export function rgbOf(hex: string): number | null {
  return /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : null;
}

/** Black or white (0xRRGGBB), whichever reads on `rgb`: its perceived lightness (ITU-R BT.601). */
export function inkOn(rgb: number): number {
  const lightness = 0.299 * ((rgb >> 16) & 0xff) + 0.587 * ((rgb >> 8) & 0xff) + 0.114 * (rgb & 0xff);
  return lightness > 140 ? 0x000000 : 0xffffff;
}

// ---------- Where the loupe goes ----------

/** The rectangle around every monitor (physical px). */
export function virtualScreen(screens: readonly ScreenInfo[]): Rect {
  return {
    left: Math.min(...screens.map((s) => s.x)),
    top: Math.min(...screens.map((s) => s.y)),
    right: Math.max(...screens.map((s) => s.x + s.width)),
    bottom: Math.max(...screens.map((s) => s.y + s.height)),
  };
}

/**
 * The loupe's window for the pointer at `p` (physical px): below and right of it on the monitor it
 * is on, at that monitor's scale, on the other side of the pointer where there is no room, and
 * never across the monitor's edge (it would take another monitor's scale).
 */
export function placeLoupe(p: Point, screens: ScreenInfo[]) {
  const at = monitorAt(screens, p);
  const scale = at?.scale ?? 1;
  const loupe = loupeSize();
  const width = Math.round(loupe.width * scale);
  const height = Math.round(loupe.height * scale);
  const gap = Math.round(OFFSET * scale);
  let x = p.x + gap;
  let y = p.y + gap;
  if (at) {
    const { area } = at;
    if (x + width > area.x + area.width) x = p.x - gap - width;
    if (y + height > area.y + area.height) y = p.y - gap - height;
    x = Math.max(area.x, Math.min(x, area.x + area.width - width));
    y = Math.max(area.y, Math.min(y, area.y + area.height - height));
  }
  return { x, y, width, height, scale };
}

// ---------- The frozen screens and the magnified grid ----------

/** A monitor's pixels as they were when the pick began: RGBA rows, at its place on the virtual screen (physical px). */
export interface Shot {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** The colour at (x, y), physical px, as 0xRRGGBB; -1 where no monitor is. */
export function colorAt(shots: readonly Shot[], x: number, y: number): number {
  for (const s of shots) {
    const cx = x - s.x;
    const cy = y - s.y;
    if (cx < 0 || cy < 0 || cx >= s.width || cy >= s.height) continue;
    const o = (cy * s.width + cx) * 4;
    return (s.data[o]! << 16) | (s.data[o + 1]! << 8) | s.data[o + 2]!;
  }
  return -1;
}

/** The `count`×`count` pixels around (x, y), row by row, (x, y) in the middle (`count` is odd). */
export function sampleGrid(shots: readonly Shot[], x: number, y: number, count: number, out: Int32Array = new Int32Array(count * count)) {
  const half = count >> 1;
  for (let j = 0; j < count; j++) for (let i = 0; i < count; i++) out[j * count + i] = colorAt(shots, x + i - half, y + j - half);
  return out;
}

export interface GridLayout {
  /** The bitmap's side, physical px. */
  side: number;
  /** One magnified pixel's side. */
  cell: number;
  /** Pixels across: odd, one in the middle, enough to fill the side. */
  count: number;
  /** Where the first one starts (0 or less: the outer ones are cut). */
  start: number;
  /** The width of the frame around the middle one. */
  frame: number;
}

/** The magnified grid at `scale` with pixels `zoom` logical px wide: the middle one centred. */
export function gridLayout(scale: number, zoom: number): GridLayout {
  const side = Math.max(1, Math.round(GRID * scale));
  const cell = Math.max(2, Math.round(zoom * scale));
  const middle = Math.floor((side - cell) / 2);
  const half = Math.ceil(Math.max(middle, side - middle - cell) / cell);
  return { side, cell, count: 2 * half + 1, start: middle - half * cell, frame: Math.max(1, Math.round(1.5 * scale)) };
}

export interface Picture {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Fills a rectangle of `picture`, cut to it. */
function fill(picture: Picture, x0: number, y0: number, w: number, h: number, rgb: number) {
  const x1 = Math.min(picture.width, x0 + w);
  const y1 = Math.min(picture.height, y0 + h);
  for (let y = Math.max(0, y0); y < y1; y++) {
    for (let x = Math.max(0, x0); x < x1; x++) {
      const o = (y * picture.width + x) * 4;
      picture.data[o] = (rgb >> 16) & 0xff;
      picture.data[o + 1] = (rgb >> 8) & 0xff;
      picture.data[o + 2] = rgb & 0xff;
      picture.data[o + 3] = 255;
    }
  }
}

/** A ring `width` px wide around the box at (x, y), `side` px. */
function ring(picture: Picture, x: number, y: number, side: number, width: number, rgb: number) {
  fill(picture, x - width, y - width, side + 2 * width, width, rgb);
  fill(picture, x - width, y + side, side + 2 * width, width, rgb);
  fill(picture, x - width, y, width, side, rgb);
  fill(picture, x + side, y, width, side, rgb);
}

/**
 * Draws the magnified `samples` (layout.count² of them) over `picture` (layout.side square), a
 * faint line between pixels once they are large enough, and the middle pixel framed just outside
 * it, in black or white after its colour, then in the other, so the frame shows on any colour.
 */
export function paintGrid(picture: Picture, samples: Int32Array, layout: GridLayout) {
  const { side, cell, count, start, frame } = layout;
  const data = picture.data;
  const lines = cell >= 6;
  for (let py = 0; py < side; py++) {
    const oy = py - start;
    const row = Math.floor(oy / cell) * count;
    const edgeY = lines && oy % cell === 0;
    for (let px = 0; px < side; px++) {
      const ox = px - start;
      let rgb = samples[row + Math.floor(ox / cell)]!;
      if (rgb < 0) rgb = NONE;
      let r = (rgb >> 16) & 0xff;
      let g = (rgb >> 8) & 0xff;
      let b = rgb & 0xff;
      if (edgeY || (lines && ox % cell === 0)) {
        // A quarter of the way to mid-grey: seen on light and dark colours alike.
        r = (r * 3 + 128) >> 2;
        g = (g * 3 + 128) >> 2;
        b = (b * 3 + 128) >> 2;
      }
      const o = (py * picture.width + px) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 255;
    }
  }
  const mid = count >> 1;
  const centre = samples[mid * count + mid]!;
  const ink = inkOn(centre < 0 ? NONE : centre);
  const at = start + mid * cell;
  ring(picture, at, at, cell, frame, ink);
  ring(picture, at - frame, at - frame, cell + 2 * frame, 1, ink ^ 0xffffff);
}

/** The next zoom step and the wheel's remainder after `delta` more (a high-resolution wheel turns in parts of a notch). */
export function zoomBy(index: number, rest: number, delta: number) {
  let total = rest + delta;
  while (Math.abs(total) >= NOTCH) {
    const step = Math.sign(total);
    index = Math.max(0, Math.min(ZOOMS.length - 1, index + step));
    total -= step * NOTCH;
  }
  return { index, rest: total };
}

// ---------- The loupe ----------

const loupe = store({ mode: "pick" as "pick" | "done", hex: "", side: GRID, frame: 0 });
/** What the grid canvas shows; pixels stay out of the store, which would wrap them. */
let picture = new ImageData(GRID, GRID);
const state = store({ picking: false });

function LoupeView() {
  const theme = popupTheme();
  const { hex, side, mode } = loupe;
  // Each frame drawn renders again: the canvas's onDraw puts the new picture.
  void loupe.frame;
  const done = mode === "done";
  const size = loupeSize();
  const pad = space(PAD);
  return (
    <Window
      title={TITLE}
      width={size.width}
      height={size.height}
      frameless
      resizable={false}
      skipTaskbar
      activation="never"
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      // The overlay below takes every click, also where the loupe is.
      clickThrough
      theme={theme}
      style={popupFrame}
    >
      <View style={popupSurface({ flex: 1, padding: pad, gap: pad })}>
        <View style={{ width: GRID, height: GRID, radius: corner(8), overflow: "hidden", align: "center", justify: "center", background: done && hex ? hex : hexOf(NONE) }}>
          {done ? (
            <FluentGlyph code={0xe73e} size={30} color={hexOf(inkOn(rgbOf(hex) ?? NONE))} />
          ) : (
            <canvas id={GRID_ID} width={side} height={side} onDraw={(ctx) => ctx.putImageData(picture, 0, 0)} style={{ width: GRID, height: GRID }} />
          )}
        </View>
        <View style={{ direction: "row", align: "center", gap: 7, height: textSize(FOOTER), padding: { left: 2, right: 2 } }}>
          <View style={{ width: 14, height: 14, radius: corner(4, 7), background: hex || "rgba(0,0,0,0)", borderWidth: 1, borderColor: "rgba(128,128,128,0.6)" }} />
          <Text size={textSize(13)} weight={600} color={ui.text}>
            {hex || "—"}
          </Text>
          {done ? (
            <Text size={textSize(12)} color={ui.muted}>
              {t("menu.colorPicker.copied")}
            </Text>
          ) : null}
        </View>
      </View>
    </Window>
  );
}

let handle: AppHandle | undefined;
let loupeShown = false;
/** Bumped by each show: an uncloak asked for by an earlier one does nothing. */
let shows = 0;
let confirmTimer: ReturnType<typeof setTimeout> | undefined;

function showLoupe(app: AppHandle) {
  const hwnd = Number(app.nativeHandle()) as HWND;
  if (!loupeShown) {
    loupeShown = true;
    const mine = ++shows;
    // DWM shows the window a frame or two before its new content (popup.ts): hidden until that is drawn.
    cloak(hwnd, true);
    app.show({ activate: false });
    app.requestAnimationFrame(() => app.requestAnimationFrame(() => mine === shows && loupeShown && cloak(hwnd, false)));
  }
  // Above the overlay, which came to the front as it took the foreground.
  raiseTopmost(hwnd).catch((error) => console.error("[color-picker]", error));
}

function hideLoupe() {
  clearTimeout(confirmTimer);
  if (!loupeShown) return;
  loupeShown = false;
  handle?.hide();
}

// ---------- A pick ----------

interface Session {
  promise: Promise<string | null>;
  resolve: (hex: string | null) => void;
  ended: boolean;
  /** The window that had the keyboard, which gets it back. */
  previous: HWND | null;
  screens: ScreenInfo[];
  shots: Shot[];
  overlay: PickerOverlay | null;
  unsubscribe: (() => void) | null;
  zoom: number;
  wheel: number;
  /** The pointer the loupe shows, null to draw it again. */
  drawnAt: Point | null;
  /** The frame time it was drawn at, the refresh rate of the monitor it is on and one refresh (ms); 0 when unknown. */
  drawnTime: number;
  hz: number;
  period: number;
  bounds: string;
  /** The button down on the overlay and where: the colour is taken (or the pick cancelled) when it comes up, so the release reaches no window below either. */
  pressed: { button: "left" | "right"; x: number; y: number } | null;
  frame: number;
  samples: Int32Array;
}

let session: Session | null = null;

/** Whether a pick is under way (from pickColor() until it is settled). */
export const pickingColor = () => state.picking;

/**
 * Lets the user take the colour of a pixel anywhere on screen: the "#rrggbb" taken (also copied
 * to the clipboard), or null when cancelled. A call while a pick is under way gets that pick's
 * answer.
 */
export function pickColor(): Promise<string | null> {
  if (session) return session.promise;
  let resolve!: (hex: string | null) => void;
  const promise = new Promise<string | null>((r) => (resolve = r));
  const s: Session = {
    promise,
    resolve,
    ended: false,
    previous: foregroundWindow(),
    screens: [],
    shots: [],
    overlay: null,
    unsubscribe: null,
    zoom: FIRST_ZOOM,
    wheel: 0,
    drawnAt: null,
    drawnTime: -Infinity,
    hz: -1,
    period: 0,
    bounds: "",
    pressed: null,
    frame: 0,
    samples: new Int32Array(0),
  };
  session = s;
  state.picking = true;
  begin(s).catch((error) => end(s, null, error));
  return promise;
}

async function begin(s: Session) {
  const app = handle;
  if (!app) throw new Error("initColorPicker() has not run");
  hideLoupe();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const { screens } = await app.screens();
  const pictures = await Promise.all(screens.map((m) => screenPicture({ left: m.x, top: m.y, right: m.x + m.width, bottom: m.y + m.height })));
  if (s.ended) return;
  s.screens = screens;
  s.shots = pictures.flatMap((p, i) => (p ? [{ x: screens[i]!.x, y: screens[i]!.y, width: p.width, height: p.height, data: p.data }] : []));
  if (!s.shots.length) throw new Error("no screen could be read");
  s.unsubscribe = onShellEvent((event) => event.type === "session" && event.locked && end(s, null));
  s.overlay = new PickerOverlay((input) => onInput(s, input));
  s.overlay.show(virtualScreen(screens));
  loupe.mode = "pick";
  draw(s, cursorPos(), performance.now());
  showLoupe(app);
  follow(s);
}

/**
 * The loupe window's frames per refresh of its monitor while picking. Its frames come a frame
 * time (1 / maxFps) after the last one, and each picture it draws is a frame of its own, about a
 * millisecond after it was asked for: at one frame a refresh, the next frame after a picture
 * came a refresh plus that millisecond later (measured: 165 pictures a second on a 240 Hz
 * display). With several, the picture goes at the one nearest a refresh after the last.
 */
const FRAMES_PER_REFRESH = 4;

/** Asks for the loupe window's next frame, once. */
function follow(s: Session) {
  if (!s.frame && !s.ended && handle) s.frame = handle.requestAnimationFrame((time) => tick(s, time));
}

/** A frame of the loupe's window after the pointer moved: a new picture, at most one a refresh of its monitor; no frames while the pointer rests. */
function tick(s: Session, time: number) {
  s.frame = 0;
  if (s.ended || !handle) return;
  try {
    const p = cursorPos();
    if (s.drawnAt && p.x === s.drawnAt.x && p.y === s.drawnAt.y) return;
    if (time - s.drawnTime >= s.period * (1 - 0.5 / FRAMES_PER_REFRESH)) draw(s, p, time);
    // Until the loupe shows where the pointer rests: a picture too soon waits for a frame.
    follow(s);
  } catch (error) {
    end(s, null, error);
  }
}

function draw(s: Session, p: Point, time: number) {
  const app = handle!;
  s.drawnAt = p;
  s.drawnTime = time;
  const hz = refreshRateAt(p.x, p.y);
  if (hz !== s.hz) {
    s.hz = hz;
    s.period = hz ? 1000 / hz : 0;
    // Unknown: the display's own rate, a picture each frame.
    app.setMaxFps(hz ? hz * FRAMES_PER_REFRESH : null);
  }
  const place = placeLoupe(p, s.screens);
  const bounds = `${place.x},${place.y},${place.width},${place.height}`;
  if (bounds !== s.bounds) {
    s.bounds = bounds;
    app.setBounds({ x: place.x, y: place.y, width: place.width, height: place.height, physical: true });
  }
  const layout = gridLayout(place.scale, ZOOMS[s.zoom]!);
  if (picture.width !== layout.side) picture = new ImageData(layout.side, layout.side);
  if (s.samples.length !== layout.count ** 2) s.samples = new Int32Array(layout.count ** 2);
  sampleGrid(s.shots, p.x, p.y, layout.count, s.samples);
  paintGrid(picture, s.samples, layout);
  const centre = s.samples[s.samples.length >> 1]!;
  loupe.side = layout.side;
  loupe.hex = centre < 0 ? "" : hexOf(centre);
  loupe.frame++;
}

function onInput(s: Session, input: OverlayInput) {
  if (s.ended) return;
  switch (input.type) {
    case "move":
      follow(s);
      break;
    case "down":
      s.pressed = { button: input.button, x: input.x, y: input.y };
      break;
    case "up":
      if (s.pressed?.button !== input.button) break;
      if (input.button === "right") end(s, null);
      else take(s, s.pressed);
      break;
    case "key": {
      if (input.vk === VK_ESCAPE) return end(s, null);
      if (input.vk === VK_RETURN) return take(s, cursorPos());
      const nudge = NUDGES[input.vk];
      if (!nudge) break;
      const p = cursorPos();
      setCursorPos(p.x + nudge[0], p.y + nudge[1]);
      break;
    }
    case "wheel": {
      const { index, rest } = zoomBy(s.zoom, s.wheel, input.delta);
      s.wheel = rest;
      if (index !== s.zoom) {
        s.zoom = index;
        s.drawnAt = null;
        follow(s);
      }
      break;
    }
    case "inactive":
    case "display":
      end(s, null);
  }
}

function take(s: Session, p: Point) {
  const rgb = colorAt(s.shots, p.x, p.y);
  s.pressed = null;
  // Off every monitor (a gap between them) there is nothing to take.
  if (rgb >= 0) end(s, hexOf(rgb));
}

/** Every way a pick ends (taken, cancelled, failed, the session locked, the displays changed): it lets go of all it held. */
function end(s: Session, hex: string | null, error?: unknown) {
  if (s.ended) return;
  s.ended = true;
  if (error !== undefined) console.error("[color-picker]", error);
  if (session === s) session = null;
  state.picking = false;
  try {
    if (s.frame) handle?.cancelAnimationFrame(s.frame);
    s.unsubscribe?.();
    const overlay = s.overlay;
    if (overlay) {
      try {
        // Back to the window that had the keyboard before the overlay goes: Windows would hand it to whatever lies below.
        if (foregroundWindow() === overlay.hwnd && s.previous && isWindowVisible(s.previous)) activateWindow(s.previous);
      } finally {
        overlay.dispose();
      }
    }
  } catch (failure) {
    console.error("[color-picker]", failure);
  } finally {
    s.shots = [];
    s.samples = new Int32Array(0);
    if (hex) void confirm(hex);
    else hideLoupe();
    s.resolve(hex);
  }
}

/** Copies the hex, then says so in the loupe for a moment. */
async function confirm(hex: string) {
  try {
    await handle!.clipboard.writeText(hex);
  } catch (error) {
    console.error("[color-picker] could not copy", error);
    if (!session) hideLoupe();
    return;
  }
  if (session) return;
  loupe.mode = "done";
  loupe.hex = hex;
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(hideLoupe, CONFIRM_MS);
}

export async function initColorPicker(app: AppHandle) {
  handle = app.openWindow(LoupeView, { id: "color-picker", renderer: POPUP_RENDERER, closeBehavior: "hide" });
  // The overlay's window would keep the process alive once the app closed.
  void handle.closed.then(() => session && end(session, null));
  await handle.ready;
}
