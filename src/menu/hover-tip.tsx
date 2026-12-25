import { Text, View, Window, store, type AppHandle, type Child } from "@tarve/core";
import { dockUi, widgetDrag } from "../dock/state";
import { POPUP_RENDERER } from "../dock/surfaces";
import { DockWindow } from "../native/dock-window";
import { menuOpen } from "./dock-menu";
import { createDockPopup } from "./dock-popup";
import { barTheme, popupFrame, popupSurface } from "./popup";
import { previewOpen } from "./window-preview";
import { dockVertical } from "../services/taskbar-prefs";
import { mouseButtonDown } from "../native/win32";
import { ui } from "../theme";

/**
 * The small info popup the Windows taskbar shows over the clock, network, volume, battery,
 * language and tray icons: a moment after the pointer rests on one, above the dock, centred on
 * it. It follows its source while up (the clock ticks) and goes on leave, click or a menu.
 */

const TITLE = "WindowsBar Tip";
const DELAY = 500;
const SURFACE = "tip-surface";

const tip = store({ lines: [] as string[] });

let anchor = "";
let source: (() => string[]) | null = null;
let showTimer: ReturnType<typeof setTimeout> | undefined;
/** A click puts the tip away until the pointer leaves that node, as on the taskbar. */
let dismissed = "";
/** Physical screen box of a source outside the dock (an icon in the hidden-icons flyout). */
type Rect = { x: number; y: number; width: number; height: number };
let anchorRect: (() => Rect | null) | null = null;

/** Above the dock, centred on the hovered node, kept on screen. */
const popup = createDockPopup(SURFACE, {
  center: () => DockWindow.nodeCenter(anchor),
  at: (width, height, gap, area) => {
    const rect = anchorRect?.();
    if (!rect) return null;
    // Above the flyout icon, centred on it, kept on its screen (below it when there is no room).
    const x = Math.round(Math.min(Math.max(rect.x + rect.width / 2 - width / 2, area.x), area.x + area.width - width));
    const above = rect.y - gap - height;
    return { x, y: above >= area.y ? above : rect.y + rect.height + gap };
  },
});

function TipView() {
  return (
    <Window
      title={TITLE}
      width={480}
      height={160}
      frameless
      resizable={false}
      skipTaskbar
      // A tip never takes the foreground from the app in use.
      activation="never"
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      theme={barTheme()}
      style={popupFrame}
    >
      <View
        id={SURFACE}
        onSize={popup.resized}
        style={popupSurface({
          alignSelf: "start",
          shrink: 0,
          gap: 3,
          padding: { left: 11, right: 11, top: 7, bottom: 8 },
          radius: 10,
        })}
      >
        {tip.lines.map((line, i) => (
          <Text key={i} size={12} color={i === 0 ? ui.text : ui.muted} style={{ whiteSpace: "nowrap" }}>
            {line}
          </Text>
        ))}
      </View>
    </Window>
  );
}

function blocked() {
  // A tip for an icon inside the flyout shows while that flyout (a dock menu) is open.
  // A held button (a press, the start of a drag) puts tips away, as the taskbar's tooltips go on button down.
  return (!anchorRect && menuOpen()) || previewOpen() || dockUi.editing || !!widgetDrag.source || mouseButtonDown();
}

function read(get: () => string[]) {
  try {
    return get().filter(Boolean);
  } catch (error) {
    console.error("[hover-tip]", error);
    return [];
  }
}

async function open(id: string, get: () => string[]) {
  if (blocked() || anchor !== id) return;
  const lines = read(get);
  if (!lines.length) return;
  if (!(await popup.locate(() => anchor === id))) return;
  source = get;
  tip.lines = lines;
  if (!(await popup.measure(() => anchor === id && source === get && !blocked()))) return;
  popup.show();
  startRefresh();
}

let leaveTimer: ReturnType<typeof setTimeout> | undefined;

function close() {
  stopRefresh();
  source = null;
  anchorRect = null;
  if (popup.shown) popup.hide();
}

/** Puts the tip away now (a click, a menu); it stays away until the pointer leaves that node. */
export function hideTip() {
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  if (anchor) dismissed = anchor;
  anchor = "";
  close();
}

/** The pointer entered (or left) a node with a tip. Another tip already up switches at once. */
export function hoverTip(id: string, get: () => string[], hovered: boolean) {
  hoverTipAt(id, get, hovered, null);
}

/**
 * hoverTip for something drawn outside the dock window (the hidden-icons flyout): `rect` gives its
 * physical screen box, and the tip goes above it, as Windows shows the tooltips of overflow icons.
 */
export function hoverTipAt(id: string, get: () => string[], hovered: boolean, rect: (() => Rect | null) | null) {
  if (!hovered) {
    if (dismissed === id) dismissed = "";
    if (anchor !== id) return;
    clearTimeout(showTimer);
    anchor = "";
    // A short grace: moving onto the next icon switches the tip instead of closing it.
    leaveTimer = setTimeout(close, 150);
    return;
  }
  if (anchor === id || dismissed === id) return;
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  anchor = id;
  anchorRect = rect;
  showTimer = setTimeout(() => void open(id, get), popup.shown ? 0 : DELAY);
}

export async function initHoverTip(app: AppHandle) {
  const handle = app.openWindow(TipView, { id: "tip", renderer: POPUP_RENDERER, closeBehavior: "hide" });
  await handle.ready;
  popup.attach(handle);
}

let refreshTimer: ReturnType<typeof setInterval> | undefined;

/**
 * Keeps the text current while the tip is up (the minute turning, the volume) and puts it away
 * for menus and drags. Runs only while shown; it repaints only when the text changed.
 */
function startRefresh() {
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    if (!popup.shown || !source) return stopRefresh();
    if (blocked()) return hideTip();
    const lines = read(source);
    if (!lines.length) return hideTip();
    if (lines.join("\n") !== tip.lines.join("\n")) tip.lines = lines;
  }, 1000);
}

function stopRefresh() {
  clearInterval(refreshTimer);
  refreshTimer = undefined;
}

/**
 * Wraps a part of a widget with its hover tip. `id` must be unique in the dock (it anchors the
 * popup); `disabled` (the gallery preview) draws the child as is. On a side edge a widget's
 * details are its hover peek (menu/widget-peek.tsx), so only the taskbar's own items (`side`:
 * tray and status icons) keep their tips there.
 */
export function HoverTip(props: { id: string; tip: () => string[]; disabled?: boolean; side?: "full"; children: Child }) {
  if (props.disabled || (dockVertical() && props.side !== "full")) return <>{props.children}</>;
  return (
    <View
      id={props.id}
      onPointerMove={() => hoverTip(props.id, props.tip, true)}
      onPointerLeave={() => hoverTip(props.id, props.tip, false)}
      style={{ direction: "row", align: "center", shrink: 0 }}
    >
      {props.children}
    </View>
  );
}
