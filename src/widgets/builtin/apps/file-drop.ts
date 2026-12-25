import { dragOverApp } from "../../../menu/window-preview";
import { desktop, focusWindow, type AppWindow } from "../../../services/windows";
import { dropFilesOn } from "../../../native/drop-target";
import { cursorPos, mouseHoverTime } from "../../../native/win32";
import type { Item } from "./item";

export let dragTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Files dragged over a button, as on the taskbar: once they rest there for the system hover time
 * (SPI_GETMOUSEHOVERTIME, what Explorer waits), the app's most recent window comes forward so the
 * files can be dropped into it; an app with several windows opens its thumbnails instead, and the
 * files go on to one of them. A window's own button (`only`) brings that window. Never minimizes, unlike a click.
 */
export function dragHoverApp(key: string, hovered: boolean, only?: AppWindow["hwnd"]) {
  clearTimeout(dragTimer);
  if (!hovered) return dragOverApp(key, false);
  dragTimer = setTimeout(() => {
    if (only) {
      focusWindow(only);
      return;
    }
    const app = desktop.apps.find((a) => a.key === key);
    if (!app?.windows.length) return;
    if (app.windows.length > 1) return dragOverApp(key, true);
    const minimized = new Set(app.windows.filter((w) => w.minimized).map((w) => w.hwnd));
    const target = app.recent.find((h) => !minimized.has(h)) ?? app.recent[0];
    if (target) focusWindow(target as never);
  }, mouseHoverTime());
}

/** Files dropped on a button open with that app: the shell drop handler of its pin, .lnk or program. */
export function dropOnApp(item: Item, paths: string[]) {
  clearTimeout(dragTimer);
  dragOverApp(item.key, false);
  // After Tarve's own Drop has returned to the drag source.
  setTimeout(() => {
    if (!dropFilesOn(item.launch, paths, cursorPos())) console.error("[apps] O app não aceitou os arquivos", item.launch);
  }, 0);
}
