import { devicePx, ui } from "../../../theme";
import { dockVertical } from "../../../services/taskbar-prefs";
import { attentionLook } from "./attention";

/** Length of the running indicator: short while running, longer in front, the attention one while asking. */
export function pillLength(active: boolean, attention: boolean) {
  return attention ? attentionLook().pillLength : devicePx(active ? 16 : 6, true);
}

/**
 * Where the running indicator sits, as the taskbar draws it (measured on each edge): under the
 * icon on a bar at the bottom or the top, left of it on a bar at either side. The pill lies
 * along that side.
 */
export function indicatorBox(): Record<string, unknown> {
  const at = indicatorBottom();
  if (dockVertical()) return { position: "absolute", left: at, top: 0, bottom: 0, justify: "center" };
  return { position: "absolute", bottom: at, left: 0, right: 0, align: "center" };
}

/**
 * The running indicator sits under the icon with a 3 px gap, inside the plate's bottom edge, as on
 * the Windows 11 taskbar; on a short bar it keeps at least 1 px from the edge.
 */
export function indicatorBottom() {
  // On the foot of the plate.
  if (!dockVertical()) return devicePx(1) - ui.app.plateOut;
  const below = (ui.tile.height - ui.app.icon) / 2;
  return Math.max(devicePx(1), devicePx(below - devicePx(3) - devicePx(3)));
}
