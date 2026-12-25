import type { ImageRgbaSource } from "@tarve/core";
import { iconFor, withIcons } from "../../../services/icons";
import { glyph, showDockMenu, type DockMenuItem, updateDockMenu, type DockMenuSpec } from "../../../menu/dock-menu";
import { closeApp, desktop, endTask, focusWindow, launch, openFileLocation, minimizeApp, restoreApp, showWindowSystemMenu } from "../../../services/windows";
import { taskbarPrefs } from "../../../services/taskbar-prefs";
import { unpinFromTaskbar } from "../../../services/taskbar-pins";
import { cursorPos } from "../../../native/win32";
import { readJumpList, type JumpCategory, type JumpItem, type JumpList } from "../../../native/jump-list";
import { systemScale } from "../../../native/shell-icon";
import { t as tr } from "../../../i18n";
import type { DockPin, Item } from "./item";
import { lastPress, pressWith } from "./presses";

/**
 * How long a right-click waits for the app's jump list before its menu opens with the app's own
 * entries only: the slowest first list measured (~130 ms) plus one icon the shell worker may be
 * reading when asked (up to ~100 ms). Past that the shell is stuck on the list, as on an item of a
 * share that is gone.
 */
const JUMP_LIST_WAIT = 250;
/** Right-clicks on the buttons so far: a menu opens only for the last one. */
let rightClicks = 0;
/** The list the last jump-list menu opened with, kept until another takes its place. */
let shownList: JumpList | null = null;
function showingList(list: JumpList | null) {
  if (shownList !== list) shownList?.release();
  shownList = list;
}

const JUMP_TITLES: Record<JumpCategory["kind"], string> = { pinned: tr("widgets.apps.pinned"), recent: tr("widgets.apps.recent"), frequent: tr("widgets.apps.frequent"), tasks: tr("widgets.apps.tasks"), custom: "" };

/** The app's jump list as menu sections, each under the heading the taskbar gives it. */
function jumpSections(categories: JumpCategory[], refresh: () => void): { sections: DockMenuItem[][]; titles: string[] } {
  return {
    sections: categories.map((category) =>
      category.items.map((entry): DockMenuItem => {
        const image = jumpIcon(entry);
        return {
          label: entry.label,
          icon: image ? { image } : { fluent: 0xe8a5 },
          onSelect: entry.open,
          trailing: entry.pinnable
            ? {
                icon: entry.pinned ? glyph.unpin : glyph.pin,
                label: entry.pinned ? tr("widgets.apps.unpinFromThisList") : tr("widgets.apps.pinToThisList"),
                onSelect: () => void entry.togglePin().then(refresh),
              }
            : undefined,
        };
      }),
    ),
    titles: categories.map((category) => category.title || JUMP_TITLES[category.kind]),
  };
}
/** A jump-list row's icon: a link's own icon resource, else the shell's icon for the item. */
function jumpIcon(entry: JumpItem): ImageRgbaSource | string | undefined {
  if (!entry.iconPath) return undefined;
  return entry.icon ?? iconFor(entry.iconPath, 16);
}

// The entries the Windows taskbar offers, in the dock's own menu above the icon.
export function showMenu(item: Item, pinToDock: (item: Item) => void, unpinFromDock: (pin: DockPin) => void) {
  const click = ++rightClicks;
  const press = lastPress;
  const windows = desktop.apps.find((a) => a.key === item.key)?.windows ?? [];
  // Shift+right-click, as on the taskbar: one window shows its own system menu; a group gets
  // the taskbar's group menu (restore, minimize or close all its windows).
  if (pressWith(2)?.shift && windows.length) {
    const at = cursorPos();
    if (showWindowSystemMenu(item.key, at.x, at.y)) return;
    if (windows.length > 1) {
      const groupId = `windows:${item.key}`;
      const group = (): DockMenuSpec =>
        withIcons(
          () => ({
            id: groupId,
            title: item.name,
            subtitle: tr("widgets.apps.openWindows", { count: windows.length }),
            image: iconFor(item.exe, 28),
            sections: [
              [
                { label: tr("widgets.apps.restoreAllWindows"), icon: glyph.window, onSelect: () => restoreApp(item.key) },
                { label: tr("widgets.apps.minimizeAllWindows"), icon: glyph.window, onSelect: () => minimizeApp(item.key) },
              ],
              [{ label: tr("widgets.apps.closeAllWindows"), icon: "x", danger: true, onSelect: () => closeApp(item.key) }],
            ],
          }),
          () => updateDockMenu(groupId, group),
        );
      showDockMenu(group());
      return;
    }
  }
  const windowItems: DockMenuItem[] = windows.slice(0, 8).map((w) => ({
    label: w.title,
    icon: glyph.window,
    onSelect: () => focusWindow(w.hwnd),
  }));
  const actions: DockMenuItem[] = [
    { label: windows.length ? tr("widgets.apps.newWindow") : tr("widgets.apps.open"), icon: "plus", onSelect: () => launch(item.launch) },
    item.pin
      ? { label: tr("widgets.apps.unpinFromTaskbar"), icon: glyph.unpin, onSelect: () => void unpinFromTaskbar(item.pin!) }
      : item.dockPin
        ? { label: tr("widgets.apps.unpinFromDock"), icon: glyph.unpin, onSelect: () => unpinFromDock(item.dockPin!) }
        : { label: tr("widgets.apps.pinToDock"), icon: glyph.pin, onSelect: () => pinToDock(item) },
    ...(/^[a-z]:\\/i.test(item.exe)
      ? [{ label: tr("widgets.apps.openFileLocation"), icon: "folder" as const, onSelect: () => openFileLocation(item.exe) }]
      : []),
  ];
  const close: DockMenuItem[] = windows.length
    ? [
        // Settings > System > For developers > End task: above "Close", as on the taskbar.
        ...(taskbarPrefs.endTask
          ? [{ label: tr("widgets.apps.endTask"), icon: glyph.endTask, danger: true, onSelect: () => endTask(item.key) }]
          : []),
        {
          // The taskbar's wording: "Close window", or "Close all windows" for a group.
          label: windows.length > 1 ? tr("widgets.apps.closeAllWindows") : tr("widgets.apps.closeWindows", { count: 1 }),
          icon: "x",
          danger: true,
          onSelect: () => closeApp(item.key),
        },
      ]
    : [];
  // The app's jump list (pinned, recent/frequent, its own categories, tasks) above the app's
  // entries, as on the taskbar. It is read off the dock's thread: the menu opens once, with it
  // or after JUMP_LIST_WAIT without it, unless another press on the dock came meanwhile.
  // Pinning an item redraws this menu in place, while it is open.
  const menuId = `jump:${item.key}:${click}`;
  const px = Math.round(16 * systemScale());
  let list: JumpList | null = null;
  const refresh = () => {
    if (!list) return;
    void readJumpList({ appId: list.appId }, px).then((read) => {
      if (!read) return;
      let shown = false;
      updateDockMenu(menuId, () => {
        shown = true;
        list = read;
        showingList(read);
        return spec();
      });
      if (!shown) read.release();
    });
  };
  const spec = (): DockMenuSpec =>
    withIcons(() => {
      const jump = jumpSections(list?.categories ?? [], refresh);
      return {
        id: menuId,
        title: item.name,
        subtitle: windows.length ? tr("widgets.apps.openWindows", { count: windows.length }) : tr("widgets.apps.notOpen"),
        image: iconFor(item.exe, 28),
        sections: [...jump.sections, windowItems, actions, close],
        sectionTitles: jump.titles,
      };
    }, () => updateDockMenu(menuId, spec));
  const target = { hwnd: Number(windows[0]?.hwnd ?? 0), path: item.pin?.path ?? item.dockPin?.path ?? item.launch };
  const at = cursorPos();
  void readJumpList(target, px, JUMP_LIST_WAIT).then((read) => {
    if (click !== rightClicks || lastPress !== press) return void read?.release();
    list = read;
    showingList(read);
    showDockMenu(spec(), { at });
  });
}
