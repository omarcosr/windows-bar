import { config } from "../config";
import { glyph, showDockMenu, updateDockMenu, type DockMenuItem, type DockMenuSpec } from "../menu/dock-menu";
import { withIcons } from "../services/icons";
import { mountWidget, type MountedWidget } from "../widgets/host";
import { DockWindow } from "../native/dock-window";
import { hidePeek } from "../menu/widget-peek";
import { WIDGET_DRAG } from "./state";
import { editWidgetSettings } from "../widgets/settings";

import { t } from "../i18n";
let openGallery: () => void = () => {};

/** main.tsx hands over how to open the widget gallery. */
export function setGalleryOpener(open: () => void) {
  openGallery = open;
}

/** Opens the gallery with this widget's settings popup. */
export function openWidgetSettings(id: string) {
  editWidgetSettings(id);
  openGallery();
}

/**
 * Right-click on a widget: its own actions and a link to its options when it has any. Options,
 * ordering and removing stay in the settings app and in dragging, as Windows keeps a context menu
 * to actions; a widget with neither opens no menu.
 */
export function openWidgetMenu(widget: MountedWidget) {
  const { definition, instance } = widget;
  const id = `widget:${instance.id}`;
  // A widget's own items may show shell icons (recent files, its apps): built again as they arrive.
  const spec = (): DockMenuSpec =>
    withIcons(() => {
      const own = definition.menu?.({ state: widget.state, ctx: widget.ctx }) ?? [];
      const configure: DockMenuItem[][] = definition.settings?.length
        ? [[{ label: t("dock.widgetMenu.widgetSettings"), icon: glyph.settings, onSelect: () => openWidgetSettings(instance.id) }]]
        : [];
      return { id, title: definition.name, sections: [...own, ...configure] };
    }, () => updateDockMenu(id, spec));
  const first = spec();
  if (!first.sections.some((section) => section.length)) return;
  showDockMenu(first);
}

/**
 * Right-click on a widget's own button (a clickable Tile and its HitReach, a RoundButton): Tarve
 * gives a right-click only to the innermost pressable under the pointer, never to the widget's slot
 * around it (Dock.tsx). The widget is the dock's one under the pointer, across the whole bar.
 */
export function openWidgetMenuAtPointer() {
  const instance = config.widgets.find((w) => DockWindow.pointerOn(WIDGET_DRAG + w.id));
  const widget = instance && mountWidget(instance);
  if (!widget) return;
  hidePeek();
  openWidgetMenu(widget);
}
