import { View } from "@tarve/core";
import { acquireBadges } from "../../../services/badges";
import { barGlom, desktop, flashing, launch, prettyName, windowsPoller, type AppWindow, type RunningApp } from "../../../services/windows";
import { lightBar } from "../../../config";
import { MAX_ORDER, mergeOrder, mergePins, pinnedInWindows, placeInOrder } from "./shared";
import { ui } from "../../../theme";
import { dockVertical } from "../../../services/taskbar-prefs";
import { taskbarPins, watchTaskbarPins } from "../../../services/taskbar-pins";
import { elastic } from "../../../motion";
import { SlidingPlate } from "../../ui";
import { plateGoes } from "../../../dock/wave-window";
import { appRoom, dockIndex, setAppCount, spreading } from "../../magnify";
import { defineWidget } from "../../types";
import { t as tr } from "../../../i18n";
import { AppIcon } from "./app-icon";
import { iconPath, type DockPin, type Item } from "./item";
import { showMenu } from "./menu";
import { OverflowButton } from "./overflow-button";
import { activePlate, frontLights, noteFront } from "./plate";
import { middleTargets, watchPresses } from "./presses";
import { appDrag, appDragProps, appShifts, applyOrder } from "./reorder";
import { start } from "./starting";
import { WindowButton } from "./window-button";

/** Width of a labelled button, in app slots: at most LABEL_MAX, never below LABEL_MIN (then the taskbar combines or overflows). */
const LABEL_MAX = 4;
const LABEL_MIN = 2;

/** One button of the row: an app (icon only), or one window of it with its title (the taskbar not combining). */
interface Button {
  item: Item;
  win?: AppWindow;
}

/**
 * The buttons for Settings > Taskbar > "Combine taskbar buttons and hide labels" (TaskbarGlomLevel,
 * MMTaskbarGlomLevel on the other displays' bars), as Explorer lays them out: 0 always, one icon per
 * app; 1 when the taskbar is full, one labelled button per window while they fit, combined icons once
 * they do not; 2 never, labelled buttons that narrow and then overflow behind "•••". Apps that are not
 * running keep an icon-only button. A side-edge column has no room for labels: it always combines.
 */
function layoutButtons(instanceId: string, items: Item[]) {
  const glom = barGlom();
  const combined = (): { visible: Button[]; overflow: Item[]; slots: number[] } => {
    const room = appRoom(instanceId, items.length);
    const overflow = items.length > room ? items.slice(Math.max(0, room - 1)) : [];
    const shown = overflow.length ? items.slice(0, Math.max(0, room - 1)) : items;
    return { visible: shown.map((item) => ({ item })), overflow, slots: shown.map(() => 1) };
  };
  if (glom === 0 || dockVertical()) return combined();
  const buttons: Button[] = items.flatMap((item): Button[] => {
    const wins = item.running ? (desktop.apps.find((a) => a.key === item.key)?.windows ?? []) : [];
    return wins.length ? wins.map((win) => ({ item, win })) : [{ item }];
  });
  const labelled = buttons.filter((b) => b.win).length;
  const icons = buttons.length - labelled;
  const room = appRoom(instanceId, icons + labelled * LABEL_MAX);
  const per = labelled ? Math.min(LABEL_MAX, Math.floor((room - icons) / labelled)) : LABEL_MAX;
  if (per >= LABEL_MIN) return { visible: buttons, overflow: [] as Item[], slots: buttons.map((b) => (b.win ? per : 1)) };
  if (glom === 1) return combined();
  // Never combine, and still no room: the narrowest labels, the rest behind the overflow button.
  const visible: Button[] = [];
  const slots: number[] = [];
  let used = 1;
  for (const b of buttons) {
    const w = b.win ? LABEL_MIN : 1;
    if (used + w > room) break;
    visible.push(b);
    slots.push(w);
    used += w;
  }
  const shownKeys = new Set(visible.map((b) => b.win ?? b.item.key));
  const overflow = items.filter((item, i, all) => all.indexOf(item) === i && buttons.some((b) => b.item === item && !shownKeys.has(b.win ?? b.item.key)));
  return { visible, overflow, slots };
}

export default defineWidget({
  type: "apps",
  name: tr("widgets.apps.apps"),
  description: tr("widgets.apps.appsPinnedToWindows"),
  category: "apps",
  defaultConfig: { showUnpinned: true, dockPins: [] as DockPin[], order: [] as string[] },
  settings: [{ kind: "toggle", key: "showUnpinned", label: tr("widgets.apps.showOpenAppsThat") }],
  // The same on every bar (shared.ts): two bars' pins and drags made at once are all kept.
  merge: { dockPins: mergePins, order: mergeOrder },
  setup(ctx) {
    watchTaskbarPins();
    ctx.onDispose(windowsPoller.acquire());
    // Badges come with hosting the task band: a gallery preview draws what is already hosted.
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(acquireBadges());
    // The app handle is set right after the first render; until then the presses are not needed.
    let unwatch: (() => void) | null = null;
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) unwatch = watchPresses(ctx.app);
    });
    ctx.onDispose(() => {
      disposed = true;
      unwatch?.();
      middleTargets.delete(ctx.instanceId);
    });
    return {};
  },
  menu() {
    return [
      [
        { label: tr("widgets.apps.fileExplorer"), icon: "folder", onSelect: () => launch("explorer.exe") },
        { label: tr("widgets.apps.pinAndArrangeOn"), icon: "settings", onSelect: () => launch("ms-settings:taskbar") },
      ],
    ];
  },
  View({ ctx }) {
    // Pins come from the Windows taskbar itself (same apps, same order); pin, unpin and reorder there.
    const running = new Map(desktop.apps.map((a) => [a.key, a]));
    const attention = (key: string) => !!running.get(key)?.windows.some((w) => flashing(Number(w.hwnd)));
    const hwnds = (app: RunningApp | undefined) => app?.windows.map((w) => Number(w.hwnd)) ?? [];
    const items: Item[] = [];
    for (const pin of taskbarPins.items) {
      // As the taskbar matches a pin: by AppUserModelID, else (windows that set none) by program.
      const app = running.get(pin.key) ?? desktop.apps.find((a) => !a.explicitId && a.program === pin.program);
      const key = app?.key ?? pin.key;
      if (items.some((i) => i.key === key)) continue;
      items.push({
        key,
        orderKey: pin.key,
        exe: pin.exe,
        launch: pin.path,
        pin,
        name: pin.name || prettyName(pin.exe),
        pinned: true,
        running: !!app,
        active: desktop.activeKey === key,
        windows: app?.windows.length ?? 0,
        hwnds: hwnds(app),
        attention: attention(key),
      });
    }
    // Then the dock's own pins, in the order they were pinned: the same on every bar (shared.ts).
    const dockPins = ctx.config.dockPins ?? [];
    for (const pin of dockPins) {
      // A dock pin kept under its program's path takes that program's windows whatever ID they carry.
      const app =
        running.get(pin.key) ??
        desktop.apps.find((a) => !a.explicitId && a.program === pin.program) ??
        (pin.key.startsWith("shell:appsfolder\\") ? undefined : desktop.apps.find((a) => a.program === pin.program));
      const key = app?.key ?? pin.key;
      if (items.some((i) => i.key === key) || (!app && pinnedInWindows(pin, taskbarPins.items))) continue;
      items.push({
        key,
        orderKey: pin.key,
        exe: app?.exe ?? pin.path,
        launch: pin.path,
        dockPin: pin,
        name: app?.name ?? pin.name,
        pinned: true,
        running: !!app,
        active: desktop.activeKey === key,
        windows: app?.windows.length ?? 0,
        hwnds: hwnds(app),
        attention: attention(key),
      });
    }
    for (const app of desktop.apps) {
      if (ctx.config.showUnpinned === false) break;
      if (items.some((i) => i.key === app.key)) continue;
      items.push({
        key: app.key,
        orderKey: app.key,
        exe: app.exe,
        launch: app.exe,
        name: app.name,
        pinned: false,
        running: true,
        active: desktop.activeKey === app.key,
        windows: app.windows.length,
        hwnds: hwnds(app),
        attention: attention(app.key),
      });
    }
    // No room for every icon: the last slot becomes the overflow button, as on the taskbar.
    // Labelled per-window buttons when Windows is set not to combine (TaskbarGlomLevel).
    // In the order the buttons were dragged to (the dock's own: see appDrag).
    const ordered = applyOrder(items, ctx.config.order ?? []);
    const moveApp = (source: string, target: string) => {
      const keys = ordered.map((i) => i.orderKey);
      const from = keys.indexOf(source);
      const to = keys.indexOf(target);
      if (from < 0 || to < 0 || from === to) return;
      keys.splice(to, 0, keys.splice(from, 1)[0]!);
      // Apps closed now, and those only the other bars show, keep their places.
      ctx.config.order = placeInOrder(ctx.config.order ?? [], keys).slice(0, MAX_ORDER);
      ctx.save();
    };
    const { visible, overflow, slots } = layoutButtons(ctx.instanceId, ordered);
    // Slot offsets along the group, for the magnification and the group's room.
    const offsets = slots.map((_, i) => slots.slice(0, i).reduce((a, b) => a + b, 0));
    // While a button is dragged, the looks slide to show the order it would leave.
    const shifts = appShifts(ctx.instanceId, visible.map((b) => b.item.orderKey), slots);
    const used = slots.reduce((a, b) => a + b, 0);
    setAppCount(ctx.instanceId, used + (overflow.length ? 1 : 0));
    middleTargets.set(
      ctx.instanceId,
      visible.map(({ item, win }) => ({ id: win ? "win:" + Number(win.hwnd) : "app:" + item.key, launch: item.launch })),
    );
    const pinToDock = (item: Item) => {
      const app = desktop.apps.find((a) => a.key === item.key);
      if (!app || dockPins.some((p) => p.key === app.key)) return;
      ctx.config.dockPins = [...dockPins, { path: app.exe, key: app.key, program: app.program, name: app.name }];
      ctx.save();
    };
    const unpinFromDock = (pin: DockPin) => {
      ctx.config.dockPins = dockPins.filter((p) => p.key !== pin.key);
      ctx.save();
    };
    // One plate for the row: with every button an icon in its own slot, in a row, and none of them being dragged.
    // The bar of light always has it: its light lies behind the other icons.
    const slides = (elastic() || lightBar()) && !dockVertical() && !spreading() && !appDrag.source && visible.every((b) => !b.win);
    const front = visible.findIndex(({ item }) => item.active && item.running && !item.attention);
    if (front >= 0) noteFront(ctx.instanceId, visible[front]!.item.key, front);
    return (
      <View style={{ position: "relative", direction: dockVertical() ? "column" : "row", ...(dockVertical() ? { width: ui.tile.height } : { height: ui.tile.height }), align: "center", gap: 0, shrink: 0 }}>
        {slides ? (
          <SlidingPlate
            id={ctx.instanceId}
            selected={front < 0 ? null : { key: visible[front]!.item.key, at: front }}
            slot={ui.app.slot}
            plate={ui.app.plate}
            height={ui.tile.height}
            out={ui.app.plateOut}
            onGo={(shown, ms) => plateGoes(ctx.instanceId, shown, ms)}
            look={activePlate(front < 0 ? "" : iconPath(visible[front]!.item))}
          >
            {front < 0 ? null : frontLights(visible[front]!.item, ctx.instanceId)}
          </SlidingPlate>
        ) : null}
        {visible.map(({ item, win }, index) =>
          win ? (
            <WindowButton key={"win:" + Number(win.hwnd)} item={item} win={win} slots={slots[index]!} onContextMenu={() => showMenu(item, pinToDock, unpinFromDock)} drag={appDragProps(ctx.instanceId, item, moveApp)} shift={shifts[index]!} />
          ) : (
          <AppIcon
            key={item.key}
            item={item}
            dockIndex={dockIndex(ctx.instanceId, offsets[index]!)}
            onClick={() => start(item)}
            onContextMenu={() => showMenu(item, pinToDock, unpinFromDock)}
              drag={appDragProps(ctx.instanceId, item, moveApp)}
            shift={shifts[index]!}
            slides={slides}
          />
          ),
        )}
        {overflow.length ? (
          <OverflowButton instanceId={ctx.instanceId} items={overflow} dockIndex={dockIndex(ctx.instanceId, used)} onContextMenu={(item) => showMenu(item, pinToDock, unpinFromDock)} />
        ) : null}
      </View>
    );
  },
});
