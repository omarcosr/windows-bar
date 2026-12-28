import type { GalleryPage } from "../gallery/Gallery";
import { glyph, showDockMenu, updateDockMenu, type DockMenuItem, type DockMenuSpec } from "../menu/dock-menu";
import { withIcons } from "../services/icons";
import type { MountedWidget } from "../widgets/host";
import { editWidgetSettings } from "../widgets/settings";

import { t } from "../i18n";
let openGallery: (widget?: string) => void = () => {};
let openSettings: (page?: GalleryPage) => void = () => {};

/**
 * main.tsx hands over how to open the widget gallery (at a placed widget's options) and the bar's
 * settings (on a page). In a bar that is not the main one they open the main one's window (runtime/bar.ts).
 */
export function setGalleryOpener(gallery: (widget?: string) => void, settings: (page?: GalleryPage) => void) {
  openGallery = gallery;
  openSettings = settings;
}

/** Opens the bar's own settings, on `page` (Appearance by default), from any bar. */
export const openBarSettings = (page?: GalleryPage) => openSettings(page);

/** Opens the gallery with this widget's settings popup. */
export function openWidgetSettings(id: string) {
  editWidgetSettings(id);
  openGallery(id);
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
