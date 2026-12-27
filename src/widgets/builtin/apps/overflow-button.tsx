import { Pressable, Text, View } from "@tarve/core";
import { iconFor, withIcons } from "../../../services/icons";
import { glyph, type DockMenuItem, updateDockMenu, type DockMenuSpec } from "../../../menu/dock-menu";
import { hoverTip } from "../../../menu/hover-tip";
import { hidePreview } from "../../../menu/window-preview";
import { activateApp } from "../../../services/windows";
import { ui } from "../../../theme";
import { HitReach, axisBox, dockButton, iconLook, menuClick, pressLook } from "../../ui";
import { dockMetrics, magnifyStyles } from "../../magnify";
import { t as tr } from "../../../i18n";
import { attentionLook } from "./attention";
import type { Item } from "./item";
import { lookBox } from "./look";

/**
 * The taskbar's overflow button: apps without room on the bar sit behind "•••", in a flyout
 * grid, as Windows 11 does when the taskbar fills up.
 */
export function OverflowButton(props: { instanceId: string; items: Item[]; dockIndex: number; onContextMenu: (item: Item) => void }) {
  const magnify = magnifyStyles("dock", props.dockIndex, dockMetrics());
  const id = "overflow:" + props.instanceId;
  const menuId = `apps-overflow:${props.instanceId}`;
  const spec = (): DockMenuSpec & { id: string } =>
    withIcons(
      () => ({
        id: menuId,
        title: tr("widgets.apps.moreApps"),
        grid: true,
        sections: [
          props.items.map((item): DockMenuItem => {
            const icon = iconFor(item.pin?.path ?? item.exe, 32);
            return {
              label: item.name,
              icon: icon ? { image: icon } : glyph.window,
              onSelect: () => activateApp(item.key, item.launch),
              onContextMenu: () => props.onContextMenu(item),
            };
          }),
        ],
      }),
      () => updateDockMenu(menuId, spec),
    );
  // A second click puts the flyout away, as the taskbar's.
  const toggle = menuClick(id, spec);
  const open = () => {
    hidePreview(true);
    toggle();
  };
  const name = tr("widgets.apps.moreApps");
  const onHover = (hovered: boolean) => hoverTip(id, () => [name], hovered);
  const attention = props.items.some((i) => i.attention);
  return (
    <Pressable
      id={id}
      aria-label={name}
      {...dockButton}
      onClick={open}
      onHover={onHover}
      style={{
        position: "relative",
        ...axisBox(ui.app.slot, ui.tile.height),
        cursor: "pointer",
        radius: 0,
        group: true,
        ...magnify.slot,
      }}
    >
      <HitReach height={ui.tile.height} onClick={open} onHover={onHover} />
      <View style={{ ...lookBox(iconLook({ magnified: true })), align: "center", justify: "center" }}>
        <View style={pressLook()}>
          <Text size={16} color={attention ? attentionLook().glyph : ui.text} style={{ fontFamily: "Segoe Fluent Icons, Segoe MDL2 Assets", lineHeight: 1 }}>
            {String.fromCharCode(0xe712)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}
