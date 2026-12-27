import { Image, Pressable, Text, View } from "@tarve/core";
import { iconFor } from "../../../services/icons";
import { clickApp, hidePreview, hoverApp } from "../../../menu/window-preview";
import { hoverTip } from "../../../menu/hover-tip";
import { config, glassBar } from "../../../config";
import { accentMark, devicePx, ui, veil } from "../../../theme";
import { dockVertical } from "../../../services/taskbar-prefs";
import { elastic, move } from "../../../motion";
import { appLight, markLook, pointerOnApp } from "../../lights";
import { HitReach, axisBox, dockButton, iconLook, windowsHighlight, windowsHoverPlate } from "../../ui";
import { MAGNIFIED, dockMetrics, magnifyBitmap, magnifying, magnifyStyles, spreading } from "../../magnify";
import { attentionLook, attentionMotion } from "./attention";
import { dragHoverApp, dropOnApp } from "./file-drop";
import { indicatorBox, pillLength } from "./indicator";
import { iconPath, type Item } from "./item";
import { iconPress, lookBox, shiftStyle } from "./look";
import { activePlate, frontLights, plateBox } from "./plate";
import { modifiedClick } from "./presses";
import { AppBadge, AppProgress, appProgress } from "./progress-badge";
import { appDrag, type appDragProps } from "./reorder";
import { hop } from "./starting";

export function AppIcon(props: {
  item: Item;
  /** Place in the dock's Start + Apps group, for the macOS magnification. */
  dockIndex: number;
  onClick: () => void;
  onContextMenu: () => void;
  /** Drag sideways to reorder (appDragProps), and where a dragged button lands on this one. */
  drag: ReturnType<typeof appDragProps>;
      /** How far this button's look slides along the bar while another is dragged (appShifts). */
    shift: number;
  /** The row's own plate marks the app in front (SlidingPlate). */
  slides: boolean;
}) {
  const { item } = props;
  // 1:1 at rest; while magnified, the bitmap of the largest size the icon reaches, only scaled down.
  // A pin shows its shortcut's icon, as the taskbar does (it can differ from the program's).
  const magnified = magnifying();
  const icon = iconFor(iconPath(item), magnifyBitmap("dock", props.dockIndex, dockMetrics()), magnified);
  const magnify = magnifyStyles("dock", props.dockIndex, dockMetrics());
  // Several windows: the list of them opens, as on the Windows taskbar.
  const onClick = () => {
    if (modifiedClick(item)) return;
    if (!clickApp(item.key)) props.onClick();
  };
  const onContextMenu = () => {
    hidePreview(true);
    props.onContextMenu();
  };
  const id = "app:" + item.key;
  // No preview while a button is being dragged to a new place. Where no preview shows (not running,
  // or previews off) the taskbar shows the app's name instead.
  const onHover = (hovered: boolean) => {
    pointerOnApp(item.key, hovered);
    hoverApp(item.key, hovered && !appDrag.source);
    hoverTip(id, () => (item.windows && config.hoverPreview ? [] : [item.name]), hovered && !appDrag.source);
  };
  const attentionPlate = item.attention ? attentionLook().plate : null;
  const inFront = item.active && item.running;
  const light = inFront && !item.attention ? appLight(iconPath(item)) : null;
  // Down a column the mark lies beside the icon, not on the plate.
  const markOnPlate = !!light && !dockVertical() && !spreading();
  // Out of the flow, so the icon stays centred like the Start button.
  // Running: a short grey pill; in front: a longer one in the accent colour.
  const indicator = (
    <View style={{ ...indicatorBox(), opacity: config.runningIndicator && !markOnPlate && !appProgress(item.key, item.hwnds) ? 1 : 0 }}>
      <View
        style={{
          ...(dockVertical()
            ? { height: pillLength(item.active, item.attention), width: devicePx(3) }
            : { width: pillLength(item.active && !markOnPlate, item.attention), height: devicePx(3) }),
          radius: devicePx(3) / 2,
          background: !item.running
            ? "transparent"
            : item.attention
              ? attentionLook().pill
              : item.active
                ? accentMark()
                : veil(0.55),
          ...(light ? markLook(light) : {}),
          transition: { width: move(180, 380), height: move(180, 380) },
        }}
      />
      </View>
  );
  const plate = spreading() ? null : item.attention && attentionPlate ? (
    <View style={{ ...plateBox(), ...attentionPlate }} />
  ) : inFront && !props.slides ? (
    <View
      style={{
        ...plateBox(),
        ...activePlate(iconPath(item)),
      }}
    >
      {frontLights(item)}
    </View>
  ) : null;
  return (
    <Pressable
      // The window preview anchors above the icon by this id.
      id={id}
      aria-label={item.name}
      {...dockButton}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onHover={onHover}
      {...props.drag}
      onFileDragEnter={() => dragHoverApp(item.key, true)}
      onFileDragLeave={() => dragHoverApp(item.key, false)}
      onFileDrop={(event) => dropOnApp(item, event.paths)}
      style={{
        position: "relative",
        ...axisBox(ui.app.slot, ui.tile.height),
        align: "center",
        justify: "center",
        cursor: "pointer",
        // Square: a Pressable's radius also rounds the area it takes the pointer in.
        radius: 0,
        group: true,
        ...magnify.slot,
        opacity: appDrag.source === item.orderKey ? 0.4 : 1,
      }}
    >
      <HitReach height={ui.tile.height} onClick={onClick} onContextMenu={onContextMenu} onHover={onHover} drag={props.drag} />
      {/* The look slides while a button is dragged and takes the hover effect; the slot (and its hit area) stays put. */}
      <View style={shiftStyle(props.shift)}>
      {/* On glass the plate stays put, with the icon in its middle. */}
      {glassBar() ? plate : null}
      <View style={lookBox(iconLook({ magnified: true, plate: true }))}>
      {/* The app in front sits on a light plate, as on the taskbar;
          an app asking for attention gets the attention plate (attentionLook) until its window is activated. */}
      {/* The macOS effect draws no plate, as on the Dock: the grown icon would spill over it. The
          indicator below still marks the app in front (accent) and one asking for attention. */}
      {/* "Realce do Windows": the taskbar's hover plate, under the front/attention plate's tint. */}
      {windowsHighlight() ? <View style={{ ...plateBox(), ...windowsHoverPlate() }} /> : null}
      {glassBar() ? null : plate}
      {/* The icon grows up from its bottom edge (macOS magnification), with its stacked copy, and
          the badge follows its corner; the plate and the indicators keep the slot's size. */}
      <View style={magnify.box}>
        <View
          // A new icon springs up in its place.
          motionFrom={elastic() ? { transform: "scale(0.3)", opacity: 0 } : undefined}
          style={{ ...(elastic() ? { transform: "scale(1)", opacity: 1, transition: { transform: move(0, 420), opacity: { duration: 120, easing: "easeOut" } } } : {}), ...attentionMotion(item.attention), ...hop(item) }}
        >
        <View style={magnify.icon}>
        <View style={{ position: "relative", ...MAGNIFIED, ...iconPress(item) }}>
          {/* Two or more windows: a faded copy of the icon sits just behind it, as Windows does. */}
          {item.windows > 1 && icon && config.stackedIcons ? (
            <Image
              src={icon}
              width={ui.app.icon}
              height={ui.app.icon}
              fit="contain"
              // 3 px up and right of the icon, whatever the bar height.
              style={{ position: "absolute", top: -3, left: 3, opacity: 0.4, ...MAGNIFIED }}
            />
          ) : null}
          {icon ? (
            <Image src={icon} width={ui.app.icon} height={ui.app.icon} fit="contain" style={MAGNIFIED} />
          ) : (
            <View style={{ ...MAGNIFIED, radius: 8, background: "#3a3a40", align: "center", justify: "center" }}>
              <Text size={14} weight={700} color="#fff">
                {item.name.charAt(0)}
              </Text>
            </View>
          )}
        </View>
        </View>
        </View>
      </View>
      <View style={magnify.corner}>
        <AppBadge item={item} />
      </View>
      <AppProgress appKey={item.key} windows={item.hwnds} />
      {glassBar() ? null : indicator}
      </View>
      {glassBar() ? indicator : null}
      </View>
      </Pressable>
  );
}
