import type { Style } from "@tarve/core";
import { config, glassBar } from "../../../config";
import { devicePx, litPlate, ui, veil } from "../../../theme";
import { dockVertical } from "../../../services/taskbar-prefs";
import { stirPearl } from "../../../glass/pearl";
import { AppLights, appLight, litAppPlate } from "../../lights";
import { iconPath, type Item } from "./item";
import { appProgress } from "./progress-badge";
import { starting } from "./starting";

/** The app last in front, per Apps widget. */
const fronts = new Map<string, { key: string; at: number }>();
/** Another app in front sends the pearl's colours its way. */
export function noteFront(id: string, key: string, at: number) {
  const was = fronts.get(id);
  fronts.set(id, { key, at });
  if (was && was.key !== key) stirPearl(at > was.at ? 0.35 : -0.35);
}

/** The lights on the plate of the app in front; `plate`: the sliding one's id. */
export function frontLights(item: Item, plate?: string) {
  const colour = appLight(iconPath(item));
  if (!colour) return null;
  return <AppLights colour={colour} mark={config.runningIndicator && !appProgress(item.key, item.hwnds)} opened={!!starting[item.key]} plate={plate} />;
}

/**
 * The plate behind the icon: as tall as the slot (room for the icon and, under it, the indicator,
 * like the Windows 11 button), 4 px narrower so neighbouring plates keep a gap. Whole device px.
 */
export function plateBox() {
  const plate = ui.app.plate;
  const inset = (ui.app.slot - plate) / 2;
  // Narrower along the dock: across a row, down a side-edge column.
  return dockVertical()
    ? { position: "absolute" as const, left: 0, top: inset, width: ui.tile.height, height: plate, radius: devicePx(8) }
    : { position: "absolute" as const, top: -ui.app.plateOut, left: inset, width: plate, height: ui.tile.height + 2 * ui.app.plateOut, radius: devicePx(8) };
}

/** The plate of the app in front (whose icon is at `icon`), as the taskbar's. */
export function activePlate(icon = ""): Style {
  const colour = icon ? appLight(icon) : null;
  if (colour) return litAppPlate(colour);
  return glassBar() ? litPlate(0.85) : { background: veil(0.1), borderWidth: 1, borderColor: veil(0.07) };
}
