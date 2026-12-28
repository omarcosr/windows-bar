import { store, type AppHandle } from "@tarve/core";
import { config, newInstanceId, saveConfig, secondaryDefaults, type WidgetInstance } from "../config";
import { addWidget, dropSide, moveWidget, removeWidget, widgetDrag, widgetDragProps } from "../dock/state";
import { t } from "../i18n";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { getWidget } from "../widgets/registry";
import { editWidgetSettings, widgetSettings } from "../widgets/settings";

/**
 * The bars on several displays, as the settings window sets them up: the main bar's widgets
 * (config.widgets), drawn by this process, or the other displays' bars' (config.secondaryWidgets),
 * each drawn by a process of its own (runtime/bar.ts). The main list goes through dock/state.ts,
 * which acts on this process's bar; the other one is changed here.
 */

/** The displays connected, as the settings window last heard (followDisplays). */
export const displays = store({ count: 1 });

/** With the choice made, the other displays get a bar, connected or not: all of them, or as Windows gives them its taskbar (MMTaskbarEnabled). */
export const barsOnOtherDisplays = () => config.multiMonitor === "all" || (config.multiMonitor === "system" && taskbarPrefs.mmEnabled);

/** Other displays do have a bar now. */
export const otherBars = () => displays.count > 1 && barsOnOtherDisplays();

/** The settings window while it is open: the other displays' widgets open their file dialogs over it. */
export let settingsWindow: AppHandle | undefined;

/** Follows the displays connected while the settings window is open; returns the stop. */
export function followDisplays(window: AppHandle): () => void {
  settingsWindow = window;
  const count = (screens: readonly unknown[]) => {
    if (displays.count !== screens.length) displays.count = screens.length;
  };
  void window.screens().then(
    ({ screens }) => count(screens),
    (error) => console.error("[gallery]", error),
  );
  const off = window.onScreensChange(count);
  return () => {
    off();
    if (settingsWindow === window) settingsWindow = undefined;
  };
}

export type BarList = "main" | "others";

const lists = store({ chosen: "main" as BarList });

const listOf = (id: string | null): BarList | undefined =>
  !id ? undefined : config.widgets.some((w) => w.id === id) ? "main" : config.secondaryWidgets?.some((w) => w.id === id) ? "others" : undefined;

/**
 * The list the widgets' pages show: the main bar's while no other display has a bar; else the one
 * holding the widget whose options are open (a bar opens the window at one of its own), or the one chosen.
 */
export function shownList(): BarList {
  if (!otherBars()) return "main";
  return listOf(widgetSettings.editing) ?? lists.chosen;
}

/** The window opens at a page, maybe at a widget's options: that widget's list stays chosen once it is gone. */
export function followEditing() {
  lists.chosen = listOf(widgetSettings.editing) ?? lists.chosen;
}

export function selectIn(list: BarList, id: string) {
  lists.chosen = list;
  editWidgetSettings(id);
}

export function chooseList(list: BarList) {
  if (list === shownList()) return;
  if (list === "others") others();
  lists.chosen = list;
  if (listOf(widgetSettings.editing) !== list) editWidgetSettings(null);
}

export const widgetsOf = (list: BarList): WidgetInstance[] => (list === "main" ? config.widgets : (config.secondaryWidgets ?? []));

/** The other displays' bars' widgets, to change; never opened yet, they start as those bars do. */
function others(): WidgetInstance[] {
  if (!config.secondaryWidgets) {
    config.secondaryWidgets = secondaryDefaults();
    saveConfig();
  }
  return config.secondaryWidgets;
}

/** Why widget `type` cannot go on `list`'s bar; undefined when it can. */
export function notOffered(list: BarList, type: string): string | undefined {
  return list === "others" && getWidget(type)?.mainBarOnly ? t("gallery.trayOnMainBar") : undefined;
}

export function addTo(list: BarList, type: string) {
  lists.chosen = list;
  if (list === "main") return addWidget(type);
  const definition = getWidget(type);
  if (!definition || notOffered(list, type)) return;
  others().push({ id: newInstanceId(type), type, config: structuredClone(definition.defaultConfig) as Record<string, unknown> });
  saveConfig();
}

export function removeFrom(list: BarList, id: string) {
  lists.chosen = list;
  if (list === "main") return removeWidget(id);
  const widgets = others();
  const index = widgets.findIndex((w) => w.id === id);
  if (index < 0) return;
  widgets.splice(index, 1);
  saveConfig();
}

/** Moves the other displays' widget at `from` to `to`. */
function moveOthers(from: number, to: number) {
  const widgets = others();
  if (from < 0 || to < 0 || to >= widgets.length || from === to) return;
  const [item] = widgets.splice(from, 1);
  widgets.splice(to, 0, item!);
  saveConfig();
}

export function moveIn(list: BarList, id: string, delta: number) {
  lists.chosen = list;
  if (list === "main") return moveWidget(id, delta);
  const index = others().findIndex((w) => w.id === id);
  if (index >= 0) moveOthers(index, index + delta);
}

const DRAG = "gallery-widget:";

/** The widget of the other displays' list a drag from the gallery's own rows carries. */
function draggedOther(source: string): string | null {
  const id = source.startsWith(DRAG) ? source.slice(DRAG.length) : "";
  return widgetsOf("others").some((w) => w.id === id) ? id : null;
}

/** Drag-and-drop props for one row of `list`. */
export function listDragProps(list: BarList, id: string) {
  if (list === "main") return widgetDragProps(id, DRAG);
  return {
    id: DRAG + id,
    draggable: true,
    dropTarget: true,
    onDragStart: () => {
      widgetDrag.source = id;
    },
    onDragEnter: (source: string) => {
      if (draggedOther(source)) widgetDrag.over = id;
    },
    onDragLeave: () => {
      if (widgetDrag.over === id) widgetDrag.over = "";
    },
    onDrop: (event: { source: string }) => {
      const dragged = draggedOther(event.source);
      if (!dragged) return;
      lists.chosen = list;
      const widgets = others();
      moveOthers(widgets.findIndex((w) => w.id === dragged), widgets.findIndex((w) => w.id === id));
    },
    onDragEnd: () => {
      widgetDrag.source = "";
      widgetDrag.over = "";
    },
  };
}

/** Which side of row `id` of `list` the widget dragged lands on, or null when it is not the drop target. */
export function dropSideIn(list: BarList, id: string): "left" | "right" | null {
  if (list === "main") return dropSide(id);
  if (!widgetDrag.source || widgetDrag.over !== id || widgetDrag.source === id) return null;
  const widgets = widgetsOf("others");
  return widgets.findIndex((w) => w.id === widgetDrag.source) < widgets.findIndex((w) => w.id === id) ? "right" : "left";
}
