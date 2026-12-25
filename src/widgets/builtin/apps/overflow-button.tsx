import { Pressable, Text, View } from "@tarve/core";
import { iconFor, withIcons } from "../../../services/icons";
import { glyph, showDockMenu, type DockMenuItem, updateDockMenu, type DockMenuSpec } from "../../../menu/dock-menu";
import { hidePreview } from "../../../menu/window-preview";
import { activateApp } from "../../../services/windows";
import { ui } from "../../../theme";
import { HitReach, axisBox, iconLook, pressLook } from "../../ui";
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
  const open = () => {
    hidePreview(true);
    const menuId = `apps-overflow:${props.instanceId}`;
    const spec = (): DockMenuSpec =>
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
    showDockMenu(spec());
  };
  const attention = props.items.some((i) => i.attention);
  const id = "overflow:" + props.instanceId;
  return (
    <Pressable
      id={id}
      focusable={false}
      onClick={open}
      style={{
        position: "relative",
        ...axisBox(ui.app.slot, ui.tile.height),
        cursor: "pointer",
        radius: 0,
        group: true,
        ...magnify.slot,
      }}
    >
      <HitReach height={ui.tile.height} onClick={open} />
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
