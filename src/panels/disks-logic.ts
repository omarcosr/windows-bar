import type { DiskEntry } from "../services/hardware-perf";
import type { PanelOptions } from "./options";

/**
 * The drives the disks panel shows: of the kinds it shows, not switched off, in the user's order;
 * one without a letter A:–Z: of its own is always shown, last.
 */
export function drivesShown(list: readonly DiskEntry[], options: PanelOptions<"disks">): DiskEntry[] {
  const { order, hidden } = options.lists.drives as { order: readonly string[]; hidden: readonly string[] };
  const blocks = options.lists.blocks as { hidden: readonly string[] };
  const at = (d: DiskEntry) => {
    const i = order.indexOf(d.letter.toUpperCase());
    return i < 0 ? order.length : i;
  };
  return list.filter((d) => !blocks.hidden.includes(d.kind) && !hidden.includes(d.letter.toUpperCase())).sort((a, b) => at(a) - at(b));
}

/** Free of total over the internal drives among `shown` that were read; null without one. */
export function drivesSummary(shown: readonly DiskEntry[]): { free: number; total: number } | null {
  const ready = shown.filter((d) => d.state === "ready" && d.kind === "fixed");
  const total = ready.reduce((sum, d) => sum + d.total, 0);
  return total ? { free: ready.reduce((sum, d) => sum + d.free, 0), total } : null;
}
