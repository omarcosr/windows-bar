import { config } from "../config";
import { glyph, showDockMenu, updateDockMenu, type DockMenuItem, type DockMenuSpec } from "../menu/dock-menu";
import { withIcons } from "../services/icons";
import { mountWidget, type MountedWidget } from "../widgets/host";
import { DockWindow } from "../native/dock-window";
import { hidePeek } from "../menu/widget-peek";
import { WIDGET_DRAG, moveWidget, removeWidget } from "./state";
import { editWidgetSettings, settingsMenu } from "../widgets/settings";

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

/** Right-click on a widget: its own actions first, then moving and removing it. */
export function openWidgetMenu(widget: MountedWidget) {
  const { definition, instance } = widget;
  const id = `widget:${instance.id}`;
  // A widget's own items may show shell icons (recent files, its apps): built again as they arrive.
  const spec = (): DockMenuSpec =>
    withIcons(() => {
      const own = definition.menu?.({ state: widget.state, ctx: widget.ctx }) ?? [];
      const options = settingsMenu(widget);
      const index = config.widgets.findIndex((w) => w.id === instance.id);
      const placement: DockMenuItem[] = [];
      if (index > 0) placement.push({ label: t("dock.widgetMenu.moveLeft"), icon: "chevron-left", onSelect: () => moveWidget(instance.id, -1) });
      if (index >= 0 && index < config.widgets.length - 1)
        placement.push({ label: t("dock.widgetMenu.moveRight"), icon: "chevron-right", onSelect: () => moveWidget(instance.id, 1) });
      const configure: DockMenuItem = definition.settings?.length
        ? {
            label: options.more ? t("dock.widgetMenu.widgetSettings") : t("dock.widgetMenu.allWidgetSettings"),
            icon: glyph.settings,
            onSelect: () => openWidgetSettings(instance.id),
          }
        : { label: t("dock.widgetMenu.widgetsAndPersonalization"), icon: glyph.grid, onSelect: openGallery };
      return {
        id,
        title: definition.name,
        subtitle: definition.description,
        sections: [
          ...own,
          ...options.sections,
          placement,
          [configure],
          [{ label: t("dock.widgetMenu.removeFromDock"), icon: "x", danger: true, onSelect: () => removeWidget(instance.id) }],
        ],
      };
    }, () => updateDockMenu(id, spec));
  showDockMenu(spec());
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
