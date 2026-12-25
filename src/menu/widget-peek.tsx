import { View, Window, store, type AppHandle } from "@tarve/core";
import { config } from "../config";
import { WIDGET_DRAG, dockUi, widgetDrag } from "../dock/state";
import { DockWindow } from "../native/dock-window";
import { POPUP_RENDERER, surfaceChanged } from "../dock/surfaces";
import { mountWidget } from "../widgets/host";
import { setFullForm } from "../widgets/form";
import { onShellEvent, watchPointerLeave } from "../native/shell-events";
import { cursorPos } from "../native/win32";
import { dockVertical, onTaskbarPrefsChange } from "../services/taskbar-prefs";
import { menuOpen } from "./dock-menu";
import { createDockPopup } from "./dock-popup";
import { barTheme, popupFrame, popupSurface } from "./popup";
import { previewOpen } from "./window-preview";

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
  const instance = config.widgets.find((w) => w.id === peek.id);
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
      theme={barTheme()}
      style={popupFrame}
    >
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
        style={popupSurface({
          alignSelf: "start",
          shrink: 0,
          padding: 6,
        })}
      >
        {widget && WidgetView ? <WidgetView state={widget.state} ctx={widget.ctx} preview={false} /> : null}
      </View>
    </Window>
  );
}

function blocked() {
  return menuOpen() || previewOpen() || dockUi.editing || !!widgetDrag.source;
}

async function open(id: string) {
  if (blocked() || hovered !== id) return;
  if (!(await popup.locate(() => hovered === id))) return;
  peek.id = id;
  if (!(await popup.measure(() => hovered === id && peek.id === id && !blocked()))) return;
  popup.show();
  surfaceChanged();
}

function scheduleLeave() {
  clearTimeout(leaveTimer);
  // The moment covers the gap between the dock and the peek.
  leaveTimer = setTimeout(() => {
    if (!hovered && !overPeek) hidePeek();
  }, 250);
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
  else hovered = "";
  scheduleLeave();
});

/** Puts the peek away now (a click on a widget, a menu, the dock leaving the side edge). */
export function hidePeek() {
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  stopWatching();
  hovered = "";
  overPeek = false;
  if (!popup.shown) return;
  popup.hide();
  surfaceChanged();
}

export function peekOpen() {
  return popup.shown;
}

/** The pointer entered (or left) the dock widget `id`; another peek already up switches at once. */
export function peekWidget(id: string, over: boolean) {
  if (!over) {
    if (hovered !== id) return;
    hovered = "";
    clearTimeout(showTimer);
    scheduleLeave();
    return;
  }
  watchLeave(Number(DockWindow.handle() ?? 0));
  if (hovered === id) return;
  hovered = id;
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  showTimer = setTimeout(() => void open(id), popup.shown ? 0 : DELAY);
}

export async function initWidgetPeek(app: AppHandle) {
  handle = app.openWindow(PeekView, { id: "peek", renderer: POPUP_RENDERER, closeBehavior: "hide" });
  await handle.ready;
  popup.attach(handle);
  // The peek belongs to a side-edge dock: the bar moving to the top or bottom puts it away.
  onTaskbarPrefsChange(() => {
    if (!dockVertical()) hidePeek();
  });
}
