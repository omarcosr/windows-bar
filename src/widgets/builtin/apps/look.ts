import type { Style } from "@tarve/core";
import { dockVertical } from "../../../services/taskbar-prefs";
import { pressLook } from "../../ui";
import type { Item } from "./item";
import { appDrag } from "./reorder";

/**
 * A button's look, slid by `shift` px along the bar; it eases only while a drag is going on, so the
 * drop lands without a jump. The pointer passes through it to the button's HitReach.
 */
export function shiftStyle(shift: number) {
  return {
    position: "absolute" as const,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none" as const,
    transform: dockVertical() ? `translateY(${shift}px)` : `translateX(${shift}px)`,
    ...(appDrag.source ? { transition: { transform: { duration: 200, easing: "easeOut" as const } } } : {}),
  };
}

/** pressLook for a button's icon: a press that became a drag of the button no longer shows. */
export function iconPress(item: Item): Style {
  return appDrag.source === item.orderKey ? {} : pressLook();
}

/** The box over a button's whole slot that draws its hover effect (`look`, from iconLook). */
export function lookBox(look: Style): Style {
  return { position: "absolute", left: 0, top: 0, right: 0, bottom: 0, radius: 10, ...look };
}
