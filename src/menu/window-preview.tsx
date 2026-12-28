
import { Image, Pressable, Row, Text, View, peekWindow, setWindowPeek, store, windowThumbnail, type AppHandle, type ScreenInfo, type WindowThumbnail } from "@tarve/core";
import { Window } from "../window";
import { config } from "../config";
import { FluentGlyph } from "./dock-menu";
import { mayOpenOnHover, registerSurface, surfaceOpened } from "./on-screen";
import { leaveAfter, monitorAt, wavePast } from "./dock-popup";
import type { DropHost } from "./drop";
import type { Box } from "./drop-shape";
import { popupTheme, MARGIN, createPopup, popupHover, popupSurface } from "./popup";
import { corner, space, textSize, textWidth } from "./look";
import { DockWindow } from "../native/dock-window";
import { POPUP_RENDERER, surfaceChanged } from "../dock/surfaces";
import { onShellEvent } from "../native/shell-events";
import {
  activateWindow,
  closeWindow,
  cursorPos,
  foregroundWindow,
  
  visibleFrame,
  type HWND,
  clientRectInWindow, mouseHoverTime } from "../native/win32";
import { popupSystemMenu } from "../native/system-menu";
import { readUserValue } from "../native/shell-item";
import { iconFor } from "../services/icons";
import { cycleApp, desktop, focusWindow, scheduleRefresh } from "../services/windows";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { ui, veil, onWhite } from "../theme";
import { thumbBars, thumbButtonImage, type ThumbBar, type ThumbButton } from "../services/taskbar-host";
import { clickThumbButton, windowAlive } from "../native/tray-host";

const TITLE = "WindowsBar Preview";
// Fixed geometry: DWM paints each live thumbnail into a rectangle we compute from these and spacing().
const BORDER = 1;
/** A card's title row: its text fits up to the look's largest (130 %). */
const HEADER = 24;
/** Thumbnails share one height and take their window's shape, as on the taskbar. */
const THUMB_H = 126;
const THUMB_W = 224;
/** Narrow (portrait) windows still leave room for a readable title. */
const THUMB_MIN_W = 150;
const THUMB_MAX_W = 300;

/**
 * The preview's padding, gap between cards and their own padding at the look's density, and with
 * too many windows for one row of thumbnails a list of titles instead, as the taskbar does: its
 * rows' height and width. The view and layout() take the same.
 */
const spacing = () => ({ pad: space(8), gap: space(8), card: space(6), row: space(36), list: textWidth(320) });

/** The thumbnail toolbar's row under the picture, and one button of it. */
const BAR_H = 32;
const BAR_BUTTON_W = 34;
const BAR_BUTTON_H = 28;

function cardHeight() {
  const { card } = spacing();
  return card + HEADER + card + THUMB_H + card + (preview.bar ? BAR_H : 0);
}

/** The buttons an app shows under its window's thumbnail (THBF_HIDDEN ones left out). */
function visibleButtons(bar: ThumbBar | undefined): ThumbButton[] {
  return bar ? bar.buttons.filter((b) => !(b.flags & 0x8)) : [];
}

/** The pointer is on a window's thumbnail (button null) or on one of its toolbar buttons. */
function showTip(target: HWND, button: number | null, hovered: boolean) {
  const id = Number(target);
  if (hovered) {
    if (preview.tip.hwnd !== id || preview.tip.button !== button) preview.tip = { hwnd: id, button };
  } else if (preview.tip.hwnd === id && preview.tip.button === button) {
    preview.tip = { hwnd: 0, button: null };
  }
}

/** The text the header shows instead of the title: SetThumbnailTooltip's, or the hovered button's tip (kept current by UpdateButtons). */
function tipText(target: HWND): string {
  if (preview.tip.hwnd !== Number(target)) return "";
  const bar = thumbBars[String(target)];
  if (!bar) return "";
  if (preview.tip.button === null) return bar.tooltip;
  return bar.buttons.find((b) => b.id === preview.tip.button)?.tip ?? "";
}

function clickThumb(target: HWND, button: ThumbButton) {
  if (button.flags & 0x11) return; // THBF_DISABLED, THBF_NONINTERACTIVE
  clickThumbButton(Number(target), button.id);
  if (button.flags & 0x2) hidePreview(true); // THBF_DISMISSONCLICK
}

/** ITaskbarList3's thumbnail toolbar: the app's buttons, centred under the picture, as Explorer draws them. */
function ThumbBarRow(props: { hwnd: HWND }) {
  const bar = thumbBars[String(props.hwnd)];
  const buttons = visibleButtons(bar);
  return (
    <Row style={{ height: BAR_H, align: "center", justify: "center", gap: 2 }}>
      {bar
        ? buttons.map((b) => {
            const image = thumbButtonImage(bar, b);
            const inert = !!(b.flags & 0x11);
              // Explorer draws every button at the small-icon size (SM_CXSMICON, 16 logical px),
              // whatever size the app's hIcon or image list has: Discord hands over 48 px icons.
              const size = Math.round(16 * preview.scale) / preview.scale;
            return (
              <Pressable
                key={b.id}
                onHover={(hovered) => showTip(props.hwnd, b.id, hovered)}
                onClick={() => clickThumb(props.hwnd, b)}
                style={{
                  width: BAR_BUTTON_W,
                  height: BAR_BUTTON_H,
                  radius: corner(7),
                  align: "center",
                  justify: "center",
                  opacity: b.flags & 0x1 ? 0.4 : 1,
                  hover: inert || b.flags & 0x4 ? {} : { background: veil(0.12) },
                }}
              >
                {image ? <Image src={image.src} width={size} height={size} fit="contain" style={{ radius: 0 }} /> : null}
              </Pressable>
            );
          })
        : null}
    </Row>
  );
}

const preview = store({
  key: "",
  /** The one window shown, for an uncombined button (0: all of the app's windows). */
  only: 0,
  /** Thumbnail width per card, in logical px. */
  widths: [] as number[],
  list: false,
  /** Windows just closed from the preview: hidden until the next window scan drops them. */
  closed: [] as number[],
  /** Some window has a thumbnail toolbar (ThumbBarAddButtons): every card gets its row, as on the taskbar. */
  bar: false,
  /** The thumbnail tooltip or toolbar button tip under the pointer, shown in its card's header. */
  tip: { hwnd: 0, button: null as number | null },
  /** The preview's monitor's scale, which the toolbar's icons are drawn at. */
  scale: 1,
  /** The preview just closed, drawn on while it goes back into the bar (a drop's close: createPopup.leave). */
  leaving: null as { key: string; only: number } | null,
});

/** How far the preview's content has faded in and where its surface shows, which the live thumbnails DWM draws over it follow (a drop's opening: createPopup). */
let thumbsShown = 1;
let thumbsMoved: Parameters<NonNullable<DropHost["content"]>>[1] = null;
const popup = createPopup({
  content: (shown, moved) => {
    if (shown === thumbsShown && !moved && !thumbsMoved) return;
    thumbsShown = shown;
    thumbsMoved = moved;
    for (const t of thumbs) ifAlive(t.source, () => t.thumb.update({ opacity: shown, ...(t.rect ? { rect: rectNow(t.rect) } : {}) }));
  },
});
/** Where a thumbnail laid at `rect` (window px, its card's place at rest) shows now. */
function rectNow(rect: Box): Box {
  let { x, y, width, height } = rect;
  if (thumbsMoved) {
    const { from, to } = thumbsMoved;
    const kx = to.width / from.width;
    const ky = to.height / from.height;
    [x, y, width, height] = [to.x + (x - from.x) * kx, to.y + (y - from.y) * ky, width * kx, height * ky];
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(x + width) - Math.round(x), height: Math.round(y + height) - Math.round(y) };
}
let handle: AppHandle | undefined;
/** The window in front before a click opened the list: it gets the keyboard back when the list goes. */
let beforeList: HWND | null = null;
let hwnd: HWND | null = null;
/** `rect`: where it was last laid, window px, unrounded. */
let thumbs: { source: HWND; thumb: WindowThumbnail; rect?: Box }[] = [];
/** Thumbnails registered ahead for the app about to take over the shown preview (see stage). */
let staged: { source: HWND; thumb: WindowThumbnail }[] = [];
let showTimer: ReturnType<typeof setTimeout> | undefined;
/** Where the preview opens, in physical screen px: the pointer's x and the monitor under it. */
let anchorX = 0;
/** Opened by a click on the icon: stays until picked or dismissed, not by the pointer leaving. */
let pinned = false;
let area = { x: 0, y: 0, width: 1920, height: 1080 };
/** The dock button under the pointer (its node id), as reported by the buttons' hover events. */
let hoveredKey = "";
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
let peekTimer: ReturnType<typeof setTimeout> | undefined;
let peeking = false;
/** The monitors, kept current by the app's screen events: opening a preview asks nothing of the renderer. */
let screens: ScreenInfo[] = [];
/** Last bounds given to the window, so a relayout that changes nothing sends nothing. */
let placed = "";
/** The hovered button's centre, asked of the dock's renderer as the pointer arrives (during the hover delay). */
let center: { key: string; at: Promise<number | null> } | null = null;
/** On screen: a preview is laid out (preview.key set) while hidden, ahead of its delay (see hoverApp). */
let shown = false;
/**
 * How long before the hover delay is up a hidden preview starts being laid out: about what that
 * takes (10–45 ms on a busy dock, most of it registering the DWM thumbnails), so it only has to show then.
 */
const PREPARE_AHEAD = 50;

/** The node id of the dock button a preview of app `key` (or of its window `only`) belongs to. */
const anchorOf = (key: string, only: number) => (only ? "win:" + only : "app:" + key);

/** Stays visible while a window is peeked from the preview (DWMWA_EXCLUDED_FROM_PEEK). */
function excludeFromPeek(window: HWND) {
  setWindowPeek(window, { excluded: true });
}

/**
 * Shows and hides at once, as the taskbar's thumbnail window does: without this DWM plays its
 * window open/close animation on every show(), which held the preview back after the hover delay.
 */
function disableTransitions(window: HWND) {
  setWindowPeek(window, { transitions: false });
}

function startPeek(target: HWND) {
  clearTimeout(peekTimer);
  // Performance Options > "Enable Peek" off: hovering a thumbnail peeks at nothing, as on the taskbar.
  if (readUserValue("Software\\Microsoft\\Windows\\DWM", "EnableAeroPeek", "dword") === 0) return;
  // The wait Explorer takes from ThumbnailLivePreviewHoverTime when it is set.
  const wait = readUserValue("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced", "ThumbnailLivePreviewHoverTime", "dword");
  peekTimer = setTimeout(() => {
    peeking = true;
    // Exclusion keeps a window visible, but only keepOnTop keeps it above the peek target.
    const dock = DockWindow.handle();
    if (dock) excludeFromPeek(dock);
    try {
      peekWindow(target, hwnd ? { keepVisible: hwnd } : {});
    } catch (error) {
      console.error("[preview] peek", error);
    }
  }, typeof wait === "number" ? wait : 350);
}

function stopPeek() {
  clearTimeout(peekTimer);
  if (!peeking) return;
  peeking = false;
  try {
    peekWindow(null);
  } catch {}
}

/**
 * The windows a preview of app `key` shows: all of them, or window `only` (an uncombined button's).
 * Not one already gone that the window scan still lists: DWM has no thumbnail of it.
 */
function windowsOf(key: string, only: number) {
  const all = desktop.apps.find((a) => a.key === key)?.windows ?? [];
  const windows = only ? all.filter((w) => Number(w.hwnd) === only) : all;
  return windows.filter((w) => !preview.closed.includes(Number(w.hwnd)) && windowAlive(Number(w.hwnd)));
}

/**
 * `call` on a DWM thumbnail of window `source`, or null when that window closed meanwhile: DWM
 * fails every call on a thumbnail of a destroyed window (E_INVALIDARG). Other failures are thrown.
 */
function ifAlive<T>(source: HWND, call: () => T): T | null {
  try {
    return call();
  } catch (error) {
    if (windowAlive(Number(source))) throw error;
    return null;
  }
}

/** Closes one window and keeps the preview up for the others, as the taskbar does. */
function closeFromPreview(target: HWND) {
  stopPeek();
  closeWindow(target);
  const id = Number(target);
  preview.closed = [...preview.closed, id];
  // A window that asks first (unsaved changes) is still there afterwards: show it again.
  setTimeout(() => (preview.closed = preview.closed.filter((h) => h !== id)), 2500);
  scheduleRefresh();
  layout();
}

function CloseButton(props: { hwnd: HWND }) {
  return (
    <Pressable
      onClick={() => closeFromPreview(props.hwnd)}
      style={{
        // Windows 11's thumbnail close button: a small square with the ChromeClose glyph, red on hover.
        width: 24,
        height: 24,
        radius: corner(7, 12),
        align: "center",
        justify: "center",
        opacity: 0,
        groupHover: { opacity: 1 },
        hover: { background: onWhite() ? "rgba(196,43,28,0.3)" : "#c42b1c" },
      }}
    >
      <FluentGlyph code={0xe8bb} size={10} />
    </Pressable>
  );
}

/** The card or row under the pointer: a middle click closes its window, as on the taskbar's thumbnails. */
let hoveredWindow: HWND | null = null;

function hoverWindow(target: HWND, hovered: boolean) {
  if (hovered) {
    hoveredWindow = target;
    startPeek(target);
  } else {
    if (hoveredWindow === target) hoveredWindow = null;
    stopPeek();
  }
}

function pick(target: HWND) {
  stopPeek();
  hidePreview(true);
  focusWindow(target);
}

/** Right-click on a thumbnail or row: the window's own system menu at the pointer, as on the taskbar. */
function windowMenu(target: HWND) {
  const at = cursorPos();
  hidePreview(true);
  popupSystemMenu(target, at.x, at.y);
}


/** The app icon files are dragged over, and the card they rest on (see dragOverApp). */
let dragKey = "";
let dragCard: HWND | null = null;
let dragCardTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Files dragged over the icon of an app with several windows, once they rested there for the
 * hover time: its thumbnails open without taking the foreground, as on the taskbar, so the files
 * can go on to one of its windows. They close a moment after the files leave the icon and cards.
 */
export function dragOverApp(key: string, hovered: boolean) {
  if (hovered) {
    clearTimeout(leaveTimer);
    dragKey = key;
    void showFor(key, 0, () => dragKey === key || dragCard !== null);
    return;
  }
  if (dragKey === key) dragKey = "";
  dragLeft();
}

function dragLeft() {
  if (!preview.key || pinned) return;
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    if (!dragKey && !dragCard && !hoveredKey) hidePreview(true);
  }, 300);
}

/** Files resting on a card for the hover time bring its window forward, as the taskbar's thumbnails do. */
function dragOverCard(target: HWND, hovered: boolean) {
  clearTimeout(dragCardTimer);
  if (!hovered) {
    if (dragCard === target) dragCard = null;
    dragLeft();
    return;
  }
  dragCard = target;
  clearTimeout(leaveTimer);
  dragCardTimer = setTimeout(() => {
    if (dragCard !== target) return;
    dragCard = null;
    pick(target);
  }, mouseHoverTime());
}

function Card(props: { hwnd: HWND; title: string; exe: string; width: number }) {
  const icon = iconFor(props.exe, 16);
  const { card } = spacing();
  return (
    <Pressable
      onHover={(hovered) => hoverWindow(props.hwnd, hovered)}
      onClick={() => pick(props.hwnd)}
      onContextMenu={() => windowMenu(props.hwnd)}
      onFileDragEnter={() => dragOverCard(props.hwnd, true)}
      onFileDragLeave={() => dragOverCard(props.hwnd, false)}
      style={{
        width: props.width + card * 2,
        height: cardHeight(),
        padding: card,
        gap: card,
        radius: corner(9),
        cursor: "pointer",
        group: true,
        ...popupHover(),
      }}
    >
      <Row style={{ height: HEADER, align: "center", gap: 8 }}>
        {icon ? <Image src={icon} width={16} height={16} fit="contain" style={{ radius: 0 }} /> : null}
        <Text size={textSize(12)} color={ui.text} style={{ flex: 1, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
          {tipText(props.hwnd) || props.title}
        </Text>
        <CloseButton hwnd={props.hwnd} />
      </Row>
      {/* DWM draws the live window here; nothing painted under it, so no frame shows around it. */}
      <View
          onPointerMove={() => showTip(props.hwnd, null, true)}
          onPointerLeave={() => showTip(props.hwnd, null, false)}
          style={{ width: props.width, height: THUMB_H }}
        />
        {preview.bar ? <ThumbBarRow hwnd={props.hwnd} /> : null}
    </Pressable>
  );
}

function ListRow(props: { hwnd: HWND; title: string; exe: string }) {
  const icon = iconFor(props.exe, 16);
  const { row, list } = spacing();
  return (
    <Pressable
      onHover={(hovered) => hoverWindow(props.hwnd, hovered)}
      onClick={() => pick(props.hwnd)}
      onContextMenu={() => windowMenu(props.hwnd)}
      onFileDragEnter={() => dragOverCard(props.hwnd, true)}
      onFileDragLeave={() => dragOverCard(props.hwnd, false)}
      style={{
        width: list,
        height: row,
        padding: { left: 10, right: 7 },
        direction: "row",
        align: "center",
        gap: 10,
        radius: corner(9),
        cursor: "pointer",
        group: true,
        ...popupHover(),
      }}
    >
      {icon ? <Image src={icon} width={16} height={16} fit="contain" style={{ radius: 0 }} /> : null}
      <Text size={textSize(12)} color={ui.text} style={{ flex: 1, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
        {props.title}
      </Text>
      <CloseButton hwnd={props.hwnd} />
    </Pressable>
  );
}

function PreviewView() {
  const { key, only } = preview.key ? preview : (preview.leaving ?? preview);
  const app = desktop.apps.find((a) => a.key === key);
  const windows = windowsOf(key, only);
  const { pad, gap, card } = spacing();
  return (
    <Window
      title={TITLE}
      width={(BORDER + pad) * 2 + (THUMB_W + card * 2) * 4 + gap * 3}
      height={cardHeight() + (BORDER + pad) * 2}
      frameless
      resizable={false}
      skipTaskbar
      activation="never"
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      theme={popupTheme()}
      style={popup.frame()}
    >
      {popup.layer()}
      <View
        onPointerMove={checkPointer}
        onPointerLeave={checkPointer}
        onSize={() => layout()}
        style={{
          ...popupSurface({
            alignSelf: "start",
            direction: preview.list ? "column" : "row",
            gap: preview.list ? 2 : gap,
            padding: pad,
          }),
          ...popup.surface(),
        }}
      >
        {app
          ? windows.map((w, i) =>
              preview.list ? (
                <ListRow key={String(w.hwnd)} hwnd={w.hwnd} title={w.title} exe={app.exe} />
              ) : (
                <Card key={String(w.hwnd)} hwnd={w.hwnd} title={w.title} exe={app.exe} width={preview.widths[i] ?? THUMB_W} />
              ),
            )
          : null}
      </View>
    </Window>
  );
}

const pointerInsidePreview = () => shown && popup.pointerOver();

/** Thumbnails of the app the shown preview leaves: on screen until the next one's cards are. */
let retired: typeof thumbs = [];
/** Bumped by each layout and by hiding: one waiting for its frame then does nothing. */
let landing = 0;
/** The thumbnails as last laid, and the room past the window's margin they were laid for (createPopup reach), which an opening sets. */
let landed: { again: () => void; reach: string } | null = null;

function clearThumbs() {
  if (shown) retired.push(...thumbs);
  else for (const t of thumbs) t.thumb.dispose();
  thumbs = [];
}

function clearRetired() {
  for (const t of retired) t.thumb.dispose();
  retired = [];
}

/**
 * Registers, hidden, the live thumbnails of the windows a preview of `key` (or of its window
 * `only`) shows, while another app's preview is up: taking over from it then registers nothing.
 */
function stage(key: string, only: number) {
  const dest = hwnd;
  if (!dest) return;
  const sources = windowsOf(key, only).map((w) => w.hwnd);
  for (const t of staged) if (!sources.includes(t.source)) t.thumb.dispose();
  staged = staged.filter((t) => sources.includes(t.source));
  for (const source of sources) {
    if (staged.some((t) => t.source === source) || thumbs.some((t) => t.source === source)) continue;
    const thumb = ifAlive(source, () => windowThumbnail(dest, source, { visible: false }));
    if (thumb) staged.push({ source, thumb });
  }
}

/** The visible size of a window (its invisible resize borders cropped) and the crop itself. */
function sourceOf(source: HWND, thumb: WindowThumbnail) {
  // SetThumbnailClip: only that part of the client area, as Explorer shows it.
  const clip = thumbBars[String(source)]?.clip;
  const crop = (clip && clientRectInWindow(source, clip)) || visibleFrame(source);
  if (crop) return { crop, width: crop.right - crop.left, height: crop.bottom - crop.top };
  return { crop: null, ...thumb.sourceSize };
}

/** Sizes and places the window above its icon, then lays the live thumbnails into their cards. */
function layout() {
  const dest = hwnd;
  if (!dest || !preview.key) return;
  const windows = windowsOf(preview.key, preview.only);
  if (!windows.length) return hidePreview(true);
  const { scale } = preview;
  const gap = Math.round(8 * scale);
  const room = area.width / scale - 16;
  const s = spacing();

  const sources = windows.map((w) => w.hwnd);
  const bar = sources.some((s) => visibleButtons(thumbBars[String(s)]).length > 0);
  if (preview.bar !== bar) preview.bar = bar;
  if (thumbs.length !== sources.length || thumbs.some((t, i) => t.source !== sources[i])) {
    const old = thumbs;
    thumbs = [];
    for (const source of sources) {
      const kept = old.findIndex((t) => t.source === source);
      const ready = kept >= 0 ? old.splice(kept, 1)[0] : staged.find((t) => t.source === source);
      if (ready) {
        staged = staged.filter((t) => t !== ready);
        thumbs.push(ready);
        continue;
      }
      const thumb = ifAlive(source, () => windowThumbnail(dest, source));
      if (thumb) thumbs.push({ source, thumb });
    }
    for (const t of old) t.thumb.dispose();
  }
  // A window that closed since windowsOf loses its thumbnail here, and its card with the next layout.
  const shapes = new Map<HWND, ReturnType<typeof sourceOf>>();
  thumbs = thumbs.filter((t) => {
    const shape = ifAlive(t.source, () => sourceOf(t.source, t.thumb));
    if (shape) shapes.set(t.source, shape);
    else t.thumb.dispose();
    return shape !== null;
  });
  const widths = sources.map((source) => {
    const shape = shapes.get(source);
    const natural = shape && shape.width && shape.height ? (THUMB_H * shape.width) / shape.height : THUMB_W;
    return Math.round(Math.max(THUMB_MIN_W, Math.min(THUMB_MAX_W, natural)));
  });
  const rowWidth = (BORDER + s.pad) * 2 + widths.reduce((sum, w) => sum + w + s.card * 2, 0) + s.gap * (widths.length - 1);
  const list = rowWidth > room;
  if (preview.list !== list) preview.list = list;
  if (!list && widths.join() !== preview.widths.join()) preview.widths = widths;
  // The cards render at these sizes before the window moves or resizes to fit them: no frame
  // shows the previous app's cards at the new place.
  handle?.flush();

  const width = Math.ceil((list ? (BORDER + s.pad) * 2 + s.list : rowWidth) * scale);
  const height = Math.ceil(
    (list ? (BORDER + s.pad) * 2 + windows.length * s.row + 2 * (windows.length - 1) : cardHeight() + (BORDER + s.pad) * 2) * scale,
  );
  // Centred on the app's icon (anchorX, see centerOf), as the taskbar does, wherever on the icon the pointer was.
  const { x, y } = DockWindow.placePopup(width, height, gap, area, anchorX, 80, wavePast());
  const land = () => {
    const bounds = `${x},${y},${width},${height}`;
    if (bounds !== placed) {
      placed = bounds;
      popup.anchor(anchorX);
      popup.place({ x, y, width, height }, scale);
    }
    // The surface lies past the window's margin, and past the room a drop reaches towards the bar.
    const reach = popup.reach();
    landed = { again: land, reach: `${reach.left},${reach.top}` };

    let left = (MARGIN + BORDER + s.pad + s.card) * scale + reach.left;
    sources.forEach((source, i) => {
      const t = thumbs.find((t) => t.source === source);
      const shape = shapes.get(source);
      const boxW = widths[i]! * scale;
      if (t && shape) {
        const boxH = THUMB_H * scale;
        const fit = shape.width && shape.height ? Math.min(boxW / shape.width, boxH / shape.height, 1) : 1;
        const w = (shape.width || boxW) * fit;
        const h = (shape.height || boxH) * fit;
        const x0 = left + (boxW - w) / 2;
        const y0 = (MARGIN + BORDER + s.pad + s.card + HEADER + s.card) * scale + reach.top + (boxH - h) / 2;
        const c = shape.crop;
        t.rect = { x: x0, y: y0, width: w, height: h };
        const rect = rectNow(t.rect);
        ifAlive(source, () =>
          t.thumb.update({
            rect,
            source: c ? { x: c.left, y: c.top, width: c.right - c.left, height: c.bottom - c.top } : null,
            visible: !list,
            ...(thumbsShown < 1 ? { opacity: thumbsShown } : {}),
          }),
        );
      }
      left += boxW + (s.card * 2 + s.gap) * scale;
    });
    clearRetired();
  };
  const mine = ++landing;
  if (!shown) return land();
  // DWM moves the window and its pictures at once, the cards come with their next frame: all together.
  // Answered once the cards are with the window's thread; a frame is announced as it starts, so the
  // second one from there comes with the first on screen.
  void handle?.layoutAsync([]).then(() => handle?.requestAnimationFrame(() => handle?.requestAnimationFrame(() => mine === landing && land())));
}

/**
 * The preview stays while the pointer is on its icon or on the preview itself, and closes a
 * moment after it leaves both: the moment covers the gap between the dock and the preview. On a
 * neighbouring icon it stays too (on the way to the first or last card); hoverApp switches it
 * only if the pointer rests there.
 */
function checkPointer() {
  clearTimeout(leaveTimer);
  // DWM transitions can invalidate hover events without the physical pointer leaving.
  if (!preview.key || pinned || hoveredKey || pointerInsidePreview()) return;
  leaveAfter(
    300,
    () => !!hoveredKey || pointerInsidePreview(),
    () => wavePast() > 0 && popup.pointerBetween(),
    () => hidePreview(true),
    (timer) => (leaveTimer = timer),
  );
}

/**
 * The centre of dock button `anchor` (its node id) in physical px. Asked of the dock's renderer without blocking
 * (a synchronous layout read waited up to 1 s while it was busy); hoverApp asks as the pointer
 * arrives, so the answer is usually in by the time the preview opens. A slow answer does not hold
 * the preview: it opens at the pointer and moves over the icon when the answer comes.
 */
function centerOf(anchor: string, fresh = false): Promise<number | null> {
  if (fresh || center?.key !== anchor) center = { key: anchor, at: DockWindow.nodeCenterAsync(anchor).catch(() => null) };
  const at = center.at;
  return Promise.race([at, new Promise<null>((resolve) => setTimeout(() => resolve(null), 80))]).then((x) => {
    if (x === null)
      void at.then((late) => {
        if (late === null || !preview.key || anchorOf(preview.key, preview.only) !== anchor) return;
        anchorX = late;
        layout();
      });
    return x;
  });
}

export async function initWindowPreview(app: AppHandle) {
  handle = app.openWindow(PreviewView, { id: "preview", renderer: POPUP_RENDERER, closeBehavior: "hide", keyboardEvents: true, pointerEvents: true });
  await handle.ready;
  popup.attach(handle);
  // Screens once here, then from the change events: opening a preview needs no round trip for them.
  handle.onScreensChange((list) => (screens = list));
  screens = (await handle.screens()).screens;
  const native = handle.nativeHandle();
  hwnd = native ? (Number(native) as unknown as HWND) : null;
  if (hwnd) {
    excludeFromPeek(hwnd);
    disableTransitions(hwnd);
  }
  handle.onEvent((event) => {
    if (event.type === "keyboard" && (event as { key?: string }).key === "Escape") hidePreview(true);
    // Middle button released over a card or row: close that window, as the taskbar's thumbnails do.
    const pointer = event as { type: string; phase?: string; button?: number };
    if (pointer.type === "pointer" && pointer.phase === "up" && pointer.button === 1 && hoveredWindow) closeFromPreview(hoveredWindow);
  });
  handle.onFocusChange((focused, change) => {
    // A list opened by a click closes when something else is clicked (it lost focus). A press on
    // its own icon leaves it to clickApp, which closes it when that click arrives.
    if (focused || !pinned || (peeking && pointerInsidePreview())) return;
    const anchor = anchorOf(preview.key, preview.only);
    if (change.to === "main" && DockWindow.pressedOn(anchor, change.pointerTarget)) return;
    hidePreview(true);
  });
}

/**
 * Lays out the preview for `key` (its window `only`, or all of them) above its icon: its cards,
 * bounds and live thumbnails, in the window as it is (hidden, or showing another app's). False
 * when `still()` turned false meanwhile.
 */
async function prepare(key: string, only: number, still: () => boolean): Promise<boolean> {
  if (!handle) return false;
  const cursor = cursorPos();
  const iconX = await centerOf(anchorOf(key, only));
  if (!still() || !handle) return false;
  const at = monitorAt(screens, cursor);
  if (at) ({ scale: preview.scale, area } = at);
  anchorX = iconX ?? DockWindow.along(cursor, area);
  if (preview.key !== key || preview.only !== only) clearThumbs();
  preview.key = key;
  preview.only = only;
  preview.leaving = null;
  layout();
  return true;
}

/** Shows the prepared preview. */
function reveal() {
  if (!preview.key || !handle) return;
  // activation="never": shown without taking the foreground, as the taskbar shows its thumbnails.
  popup.show();
  const reach = popup.reach();
  if (landed && landed.reach !== `${reach.left},${reach.top}`) landed.again();
  surfaceOpened("preview");
  if (shown) return;
  shown = true;
  surfaceChanged();
}

/** Places the preview for `key` (its window `only`, or all of them) and shows it, unless `still()` turned false meanwhile. */
async function showFor(key: string, only: number, still: () => boolean) {
  if (await prepare(key, only, still)) reveal();
}

/**
 * A click on the icon of an app with several windows, as on the Windows taskbar: the list of its
 * windows opens and stays (whatever the hover setting) until a window is picked, the icon is
 * clicked again, Esc, or a click elsewhere. Returns false when the click should go on as usual.
 * The dock's "recent" choice stands; its "list" (Windows' default) follows LastActiveClick.
 */
export function clickApp(key: string): boolean {
  clearTimeout(showTimer);
  if (windowsOf(key, 0).length < 2 || config.multiWindowClick === "recent") {
    hidePreview(true);
    return false;
  }
  if (taskbarPrefs.lastActiveClick) {
    hidePreview(true);
    cycleApp(key);
    return true;
  }
  if (pinned && preview.key === key) {
    hidePreview(true);
    return true;
  }
  pinned = true;
  void showFor(key, 0, () => pinned).then(() => {
    // Focus lets a click elsewhere (focus loss) or Esc close it, like the taskbar's list. The dock
    // never takes the foreground, so this does not take the pointer's hover from it.
    if (!pinned || preview.key !== key) return;
    beforeList = foregroundWindow();
    handle?.activate();
  });
  return true;
}

/**
 * The pointer entered (or left) the button of app `key`, or the uncombined button of its window
 * `only`, which previews that window alone, as on the taskbar.
 */
export function hoverApp(key: string, hovered: boolean, only = 0) {
  clearTimeout(showTimer);
  const anchor = anchorOf(key, only);
  if (!hovered) {
    if (hoveredKey === anchor) hoveredKey = "";
    checkPointer();
    return;
  }
  hoveredKey = anchor;
  checkPointer();
  if (shown && anchor === anchorOf(preview.key, preview.only)) return;
  if (config.hoverPreview) void centerOf(anchor, true);
  // With a preview up, another icon takes over only if the pointer rests on it a moment, so
  // reaching for the first or last window across neighbouring icons keeps the preview.
  // The user's delay caps the switch too, so a short delay is short everywhere.
  const delay = Math.max(0, Number(config.previewDelay ?? 400));
  const wait = shown ? Math.min(220, delay) : delay;
  const due = performance.now() + wait;
  const still = () => hoveredKey === anchor && !pinned && mayOpenOnHover("preview");
  const open = async () => {
    // The pointer may have only crossed this icon on its way up to the open preview.
    if (!still() || !handle) return;
    if (!config.hoverPreview || !windowsOf(key, only).length) return hidePreview(true);
    if (!(await prepare(key, only, still))) return;
    const left = due - performance.now();
    if (left <= 0) return reveal();
    showTimer = setTimeout(() => still() && reveal(), left);
  };
  // A hidden preview is laid out ahead, so only showing it is left when the delay is up. A shown
  // one changes on screen as it is laid out, so that waits for the delay; its thumbnails register ahead.
  showTimer = setTimeout(() => {
    if (!shown) return void open();
    if (still()) stage(key, only);
    showTimer = setTimeout(() => void open(), Math.max(0, due - performance.now()));
  }, Math.max(0, wait - PREPARE_AHEAD));
}

export function previewOpen() {
  return shown;
}
registerSurface("preview", { shown: previewOpen, clicked: () => pinned, close: () => hidePreview(true) });

export function hidePreview(now = false) {
  clearTimeout(showTimer);
  if (!now) return;
  stopPeek();
  // Closed with Esc or a second click on the icon, the list still has the keyboard: give it back.
  if (pinned && hwnd && beforeList && beforeList !== hwnd && foregroundWindow() === hwnd) activateWindow(beforeList);
  beforeList = null;
  pinned = false;
  if (!preview.key) return;
  shown = false;
  preview.leaving = { key: preview.key, only: preview.only };
  preview.key = "";
  preview.only = 0;
  clearTimeout(leaveTimer);
  landing++;
  clearRetired();
  for (const t of staged) t.thumb.dispose();
  staged = [];
  // The live thumbnails fade out with the cards while it goes back into the bar, and go with it.
  popup.leave(() => {
    clearThumbs();
    preview.leaving = null;
  });
  surfaceChanged();
}

// Windows open, close, resize or minimize while a preview is up: the shell events keep the cards'
// thumbnails in step (one layout per burst), instead of a timer.
let relayout: ReturnType<typeof setTimeout> | undefined;
onShellEvent((event) => {
  if (!preview.key || event.type === "setting" || event.type === "changed" || event.type === "power") return;
  clearTimeout(relayout);
  // The icon may have moved too (the dock re-centres when an app opens or closes).
  relayout = setTimeout(() => {
    if (!preview.key) return;
    const anchor = anchorOf(preview.key, preview.only);
    layout();
    void centerOf(anchor, true).then((x) => {
      if (x === null || !preview.key || anchorOf(preview.key, preview.only) !== anchor || x === anchorX) return;
      anchorX = x;
      layout();
    });
  }, 60);
});
