import { Window as TarveWindow, type WindowProps } from "@tarve/core";

/** A search highlight that matches nothing. */
const NO_MATCH: WindowProps["highlight"] = { ranges: [] };

/**
 * Tarve's `Window`, for every window of the app (scripts/window-root.test.ts). A box Tarve leaves out
 * of a layout can leave the window's loop spinning (docs/tarve-gaps.md), and Tarve leaves nothing out
 * under a search highlight: each window's root holds one that matches nothing, which neither paints
 * nor lays out anything.
 */
export function Window(props: WindowProps) {
  return <TarveWindow {...props} highlight={props.highlight ?? NO_MATCH} />;
}
