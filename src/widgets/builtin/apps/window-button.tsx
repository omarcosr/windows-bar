import { Image, Pressable, Row, Text, View } from "@tarve/core";
import { iconFor } from "../../../services/icons";
import { hidePreview, hoverApp } from "../../../menu/window-preview";
import { activateWindowButton, desktop, flashing, type AppWindow } from "../../../services/windows";
import { config, glassBar } from "../../../config";
import { accentMark, devicePx, ui, veil } from "../../../theme";
import { appLight, markLook } from "../../lights";
import { HitReach, Plate, dockButton, iconLook, windowsHighlight, windowsHoverPlate } from "../../ui";
import { cursorPos } from "../../../native/win32";
import { popupSystemMenu } from "../../../native/system-menu";
import { attentionLook, attentionMotion } from "./attention";
import { dragHoverApp, dropOnApp } from "./file-drop";
import { indicatorBox, pillLength } from "./indicator";
import { iconPath, type Item } from "./item";
import { iconPress, lookBox, shiftStyle } from "./look";
import { activePlate } from "./plate";
import { modifiedClick, pressWith } from "./presses";
import { AppBadge, AppProgress, appProgress } from "./progress-badge";
import { appDrag, type appDragProps } from "./reorder";

/**
 * A window's own button (the taskbar set not to combine): its app's icon and the window title,
 * on a plate as wide as `slots` app slots. A click brings the window forward, or minimizes it when
 * it is already in front, as Explorer's ungrouped button does; right-click opens the app's menu.
 */
export function WindowButton(props: {
  item: Item;
  win: AppWindow;
  slots: number;
  onContextMenu: () => void;
  drag: ReturnType<typeof appDragProps>;
      shift: number;
}) {
  const { item, win } = props;
  const icon = iconFor(item.pin?.path ?? item.exe, ui.app.icon);
  const hwnd = Number(win.hwnd);
  // This window's button is the app's only one: what Explorer shows for the app is this window's.
  const whole = item.windows === 1;
  const active = desktop.activeHwnd === hwnd && !win.minimized;
  const attention = flashing(hwnd);
  const attentionPlate = attention ? attentionLook().rowPlate : null;
  const width = props.slots * ui.app.slot;
  const inset = (ui.app.slot - ui.app.plate) / 2;
  const onClick = () => {
    if (modifiedClick(item)) return;
    hidePreview(true);
    activateWindowButton(win.hwnd);
  };
  const onContextMenu = () => {
    hidePreview(true);
    // Shift+right-click on an uncombined button: that window's own system menu, as on the taskbar.
    if (pressWith(2)?.shift) {
      const at = cursorPos();
      if (popupSystemMenu(win.hwnd, at.x, at.y)) return;
    }
    props.onContextMenu();
  };
  const id = "win:" + hwnd;
  // It previews its window alone; none while a button is being dragged to a new place.
  const onHover = (hovered: boolean) => hoverApp(item.key, hovered && !appDrag.source, hwnd);
  const look = iconPress(item);
  const light = active && !attention ? appLight(iconPath(item)) : null;
  const box = { position: "absolute", top: -ui.app.plateOut, left: inset, width: width - inset * 2, height: ui.tile.height + 2 * ui.app.plateOut, radius: devicePx(8) } as const;
  const plate = attentionPlate || active ? <Plate box={box} look={attentionPlate ? { style: attentionPlate } : activePlate(iconPath(item))} /> : null;
  return (
    <Pressable
      id={id}
      aria-label={win.title || item.name}
      {...dockButton}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onHover={onHover}
      {...props.drag}
      onFileDragEnter={() => dragHoverApp(item.key, true, win.hwnd)}
      onFileDragLeave={() => dragHoverApp(item.key, false)}
      onFileDrop={(event) => dropOnApp(item, event.paths)}
        style={{ position: "relative", width, height: ui.tile.height, cursor: "pointer", radius: 0, group: true, opacity: appDrag.source === item.orderKey ? 0.4 : 1 }}
      >
      <HitReach height={ui.tile.height} onClick={onClick} onContextMenu={onContextMenu} onHover={onHover} drag={props.drag} />
      <View style={shiftStyle(props.shift)}>
      {glassBar() ? plate : null}
      <View style={lookBox(iconLook({ magnified: true, plate: glassBar() }))}>
      {glassBar() && windowsHighlight() ? <View style={{ ...box, ...windowsHoverPlate() }} /> : null}
      {glassBar() ? null : plate}
      <Row style={{ position: "absolute", top: 0, bottom: 0, left: (ui.app.slot - ui.app.icon) / 2, right: inset + devicePx(6), align: "center", gap: devicePx(8) }}>
        <View style={{ shrink: 0, ...attentionMotion(attention) }}>
          {icon ? (
            <Image src={icon} width={ui.app.icon} height={ui.app.icon} fit="contain" style={{ radius: 0, shrink: 0, ...look }} />
          ) : (
            <View style={{ width: ui.app.icon, height: ui.app.icon, radius: 8, background: "#3a3a40", shrink: 0, ...look }} />
          )}
        </View>
        <Text size={12} color={ui.text} style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
          {win.title || item.name}
        </Text>
      </Row>
      {/* On the icon's corner, as on an app's icon slot; an overlay names a window, so only this one's. */}
      <View style={{ position: "absolute", top: 0, left: 0, width: ui.app.slot, height: ui.tile.height }}>
        <AppBadge item={{ ...item, hwnds: [hwnd] }} whole={whole} />
      </View>
      <AppProgress appKey={item.key} windows={[hwnd]} whole={whole} />
      <View style={{ ...indicatorBox(), opacity: config.runningIndicator && !appProgress(item.key, [hwnd], whole) ? 1 : 0 }}>
        <View
          style={{
            width: pillLength(active, attention),
            height: devicePx(3),
            // Full round ends leave a 3 px mark no whole pixel at its corners.
            radius: devicePx(1),
            background: attention ? attentionLook().pill : active ? accentMark() : veil(0.55),
            ...(light ? markLook(light) : {}),
            transition: { width: { duration: 180, easing: "easeOut" } },
          }}
        />
        </View>
      </View>
      </View>
      </Pressable>
  );
}
