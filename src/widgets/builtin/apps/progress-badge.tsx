import { Image, Text, View } from "@tarve/core";
import { badgeFor } from "../../../services/badges";
import { accentMark, devicePx, ui, veil, onWhite } from "../../../theme";
import { dockVertical } from "../../../services/taskbar-prefs";
import { progress, type ButtonProgress } from "../../../services/taskbar-host";
import { explorerStateFor } from "../../../services/explorer-buttons";
import { indicatorBottom } from "./indicator";
import type { Item } from "./item";

/**
 * Progress shown on the button of the app grouped as `key` holding `windows`, `whole` unless one
 * window's button among several (ITaskbarList3 names a window, so the button that holds it shows
 * it), from the dock's host or Explorer's.
 */
export function appProgress(key: string, windows: readonly number[], whole = true): ButtonProgress | undefined {
  const own = windows.map((hwnd) => progress[String(hwnd)]).find((p) => p);
  if (own) return own;
  // Apps started before the dock report progress to Explorer only, whose button names the app, not the window.
  const value = whole ? explorerStateFor(key)?.progress : undefined;
  return value !== undefined ? { key, state: 2, value } : undefined;
}

/**
 * Drawn like Windows 11: a bar along the bottom of the slot in place of the running pill.
 * Accent while running, yellow paused, red on error; indeterminate pulses the whole track.
 */
export function AppProgress(props: { appKey: string; windows: readonly number[]; whole?: boolean }) {
  const p = appProgress(props.appKey, props.windows, props.whole);
  if (!p) return null;
  const color = p.state & 4 ? ui.red : p.state & 8 ? onWhite() ? ui.amber : "#fce100" : accentMark();
  const indeterminate = !!(p.state & 1);
  // Along the plate's bottom edge, where the running indicator sits, on whole device pixels.
  const inset = devicePx(5);
  const vertical = dockVertical();
  // In a side-edge column the plate is as wide as the tile: the bar runs under the icon across it.
  const track = (vertical ? ui.tile.height : ui.app.plate) - inset * 2;
  const height = devicePx(3);
  return (
    <View
      style={{
        position: "absolute",
        ...(vertical
          ? { bottom: (ui.app.slot - ui.app.plate) / 2 + devicePx(2), left: inset }
          : { bottom: indicatorBottom(), left: (ui.app.slot - ui.app.plate) / 2 + inset }),
        width: track,
        height,
        radius: height / 2,
        background: veil(0.18),
      }}
    >
      <View
        style={{
          width: indeterminate ? track : Math.max(height, devicePx(track * p.value)),
          height,
          radius: height / 2,
          background: color,
          transition: { width: { duration: 250, easing: "easeOut" } },
          ...(indeterminate
            ? { animation: { from: { opacity: 0.25 }, duration: 800, iterations: Infinity, direction: "alternate", easing: "easeInOut" } }
            : {}),
        }}
      />
    </View>
  );
}

/** Unread count (or the app's own overlay picture) on the icon's top-right corner; `whole` unless one window's button among several. */
export function AppBadge(props: { item: Item; whole?: boolean }) {
  const badge = badgeFor(props.item.exe, props.item.key, props.item.hwnds, props.whole ?? true);
  if (!badge) return null;
  if (badge.image && !badge.text) {
    return <Image src={badge.image} width={16} height={16} fit="contain" style={{ position: "absolute", top: 4, right: 2, radius: 0 }} />;
  }
  return (
    <View
      style={{
        position: "absolute",
        top: 3,
        right: badge.text.length > 1 ? 0 : 3,
        minWidth: badge.text ? 16 : 9,
        height: badge.text ? 16 : 9,
        padding: badge.text ? { left: 4, right: 4 } : 0,
        radius: 8,
        background: ui.red,
        borderWidth: 1.5,
        borderColor: onWhite() ? "#ffffff" : ui.dock.background,
        align: "center",
        justify: "center",
      }}
    >
      {badge.text ? (
        <Text size={10} weight={700} color="#fff" style={{ lineHeight: 1 }}>
          {badge.text}
        </Text>
      ) : null}
    </View>
  );
}
