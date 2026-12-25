import { store, type Style } from "@tarve/core";
import { activateApp } from "../../../services/windows";
import { devicePx } from "../../../theme";
import { elastic } from "../../../motion";
import type { Item } from "./item";

/** Apps started from the bar whose window has not come yet: with elastic movement their icon hops until it does. */
export const starting = store<Record<string, boolean>>({});
/** An app that opens no window (or one already in the tray) stops hopping. */
const STARTING_MS = 6000;

export function start(item: Item) {
  if (elastic() && !item.running && !starting[item.key]) {
    starting[item.key] = true;
    setTimeout(() => delete starting[item.key], STARTING_MS);
  }
  activateApp(item.key, item.launch);
}

export function hop(item: Item): Style {
  if (item.running || !starting[item.key]) return {};
  return { animation: { from: { transform: { y: 0 } }, to: { transform: { y: -devicePx(6) } }, duration: 270, iterations: "infinite", direction: "alternate", easing: "easeOut" } };
}
