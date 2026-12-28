import { View, store, type AppHandle } from "@tarve/core";
import { Window } from "../window";
import { barWidgets } from "../config";
import { WIDGET_DRAG, dockUi, widgetDrag } from "../dock/state";
import { DockWindow } from "../native/dock-window";
import { POPUP_RENDERER, surfaceChanged } from "../dock/surfaces";
import { mountWidget } from "../widgets/host";
import { setFullForm } from "../widgets/form";
import { onShellEvent, watchPointerLeave } from "../native/shell-events";
import { cursorPos, mouseButtonDown } from "../native/win32";
import { dockVertical, onTaskbarPrefsChange } from "../services/taskbar-prefs";
import { mayOpenOnHover, registerSurface, surfaceOpened } from "./on-screen";
import { heldRests } from "./hover-blocks";
import { createDockPopup, leaveAfter } from "./dock-popup";
import { popupTheme, popupSurface } from "./popup";
import { space } from "./look";

/**
 * On a side edge the dock draws its widgets minimal (their icon, ring or number); resting the
 * pointer on one shows the whole widget beside the dock, live and clickable, the way the taskbar
 * shows a button's details on hover. It stays while the pointer is on the widget or on the peek.
 */

const TITLE = "WindowsBar Peek";
const DELAY = 300;
const SURFACE = "peek-surface";

const peek = store({ id: "" });

/** Beside the dock, centred on the widget, kept inside the work area. */
const popup = createDockPopup(SURFACE, {
  workArea: true,
  center: (area) => DockWindow.nodeCenter(WIDGET_DRAG + peek.id) ?? DockWindow.along(cursorPos(), area),
});
let handle: AppHandle | undefined;
let overPeek = false;
let hovered = "";
let showTimer: ReturnType<typeof setTimeout> | undefined;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;

function PeekView() {
  // This window draws the widget in full (see widgets/form.ts).
  setFullForm(true);
  const instance = barWidgets().find((w) => w.id === peek.id);
  const widget = instance ? mountWidget(instance) : undefined;
  const WidgetView = widget?.definition.View;
  return (
    <Window
      title={TITLE}
      width={480}
      height={200}
      frameless
      resizable={false}
      skipTaskbar
      // Clickable, but it never takes the foreground from the app in use, like the dock.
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
        id={SURFACE}
        onPointerMove={() => {
          overPeek = true;
          clearTimeout(leaveTimer);
          watchLeave(peekHwnd());
        }}
        onPointerLeave={() => {
          overPeek = false;
          scheduleLeave();
        }}
        onSize={popup.resized}
        style={{ ...popupSurface({ alignSelf: "start", shrink: 0, padding: space(6) }), ...popup.surface() }}
      >
        {widget && WidgetView ? <WidgetView state={widget.state} ctx={widget.ctx} preview={false} /> : null}
      </View>
    </Window>
  );
}

/** What keeps the peek away: a panel open (none over it), the pointer on a tile whose panel opens on hover (only the panel shows). */
const held = { panel: false, tile: false };

function blocked() {
  return !mayOpenOnHover("peek") || dockUi.editing || !!widgetDrag.source || mouseButtonDown() || held.panel || held.tile;
}

/** A rest a menu, a drag or a held button ended rests again once it lets go; a click on the widget spends it. */
const rests = heldRests({
  blocked,
  hovered: () => hovered,
  rest: (id) => {
    clearTimeout(showTimer);
    showTimer = setTimeout(() => void open(id), DELAY);
  },
  stop: () => clearTimeout(showTimer),
});

/** Keeps the peek away while `on` (menu/panel.tsx); once nothing holds it, the widget the pointer rests on peeks after the usual rest. */
export function holdPeek(why: keyof typeof held, on: boolean) {
  if (held[why] === on) return;
  held[why] = on;
  clearTimeout(showTimer);
  if (on) {
    overPeek = false;
    if (popup.shown) {
      popup.leave();
      surfaceChanged();
    }
  } else if (hovered && !rests.spent(hovered)) {
    const id = hovered;
    showTimer = setTimeout(() => void open(id), DELAY);
  }
}

async function open(id: string) {
  if (hovered !== id) return;
  if (blocked()) return rests.hold(id);
  if (!(await popup.locate(() => hovered === id))) return;
  peek.id = id;
  if (!(await popup.measure(() => hovered === id && peek.id === id && !blocked()))) return;
  popup.show();
  surfaceChanged();
  surfaceOpened("peek");
}

function scheduleLeave() {
  clearTimeout(leaveTimer);
  // The moment covers the gap between the dock and the peek.
  leaveAfter(250, () => !!hovered || overPeek, popup.onWay, hidePeek, (timer) => (leaveTimer = timer));
}

/**
 * A pointer that leaves fast (off the screen edge, onto another window) may not deliver the
 * hover-out, which left the peek on screen. While it is up, the shell-events worker reports the
 * pointer moving off the dock or the peek (watchPointerLeave, hooked only meanwhile).
 */
const watching = new Map<number, () => void>();

function watchLeave(owner: number | null) {
  if (!owner || watching.has(owner)) return;
  watching.set(owner, watchPointerLeave(owner));
}

function stopWatching() {
  for (const stop of watching.values()) stop();
  watching.clear();
}

function peekHwnd() {
  const native = handle?.nativeHandle();
  return native ? Number(native) : null;
}

onShellEvent((event) => {
  if (event.type !== "pointerLeft" || !watching.has(event.owner)) return;
  watching.delete(event.owner);
  if (event.owner === peekHwnd()) overPeek = false;
  else {
    hovered = "";
    rests.moved();
  }
  scheduleLeave();
});

/**
 * Puts the peek away now (a click on a widget, a menu). The widget the pointer rests on peeks again
 * after a rest once the menu lets go, never after a click on it.
 */
export function hidePeek() {
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  if (hovered) rests.hold(hovered);
  overPeek = false;
  if (!popup.shown) return;
  popup.leave();
  surfaceChanged();
}

export function peekOpen() {
  return popup.shown;
}
registerSurface("peek", { shown: peekOpen, clicked: () => false, close: hidePeek });

/** The pointer entered (or left) the dock widget `id`; another peek already up switches at once. */
export function peekWidget(id: string, over: boolean) {
  if (!over) {
    if (hovered !== id) return;
    hovered = "";
    rests.moved();
    clearTimeout(showTimer);
    scheduleLeave();
    return;
  }
  watchLeave(Number(DockWindow.handle() ?? 0));
  if (hovered === id) return;
  hovered = id;
  rests.moved();
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  showTimer = setTimeout(() => void open(id), popup.shown ? 0 : DELAY);
}

export async function initWidgetPeek(app: AppHandle) {
  handle = app.openWindow(PeekView, { id: "peek", renderer: POPUP_RENDERER, closeBehavior: "hide", pointerEvents: true });
  await handle.ready;
  popup.attach(handle);
  // The peek belongs to a side-edge dock: the bar moving to the top or bottom puts it away for good.
  onTaskbarPrefsChange(() => {
    if (dockVertical()) return;
    hovered = "";
    rests.moved();
    stopWatching();
    hidePeek();
  });
}
