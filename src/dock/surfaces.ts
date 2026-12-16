/**
 * The renderer of the dock's popups. Each GPU window gets its own D3D11 device, and past a few
 * devices the NVIDIA driver runs hundreds of idle-priority threads; with the CPU busy they starve
 * holding the loader or heap lock and stall the whole dock for seconds to minutes
 * (docs/performance.md). Small and mostly still, the popups cost little to draw on the CPU.
 */
export const POPUP_RENDERER = "cpu";

const listeners = new Set<() => void>();

/**
 * Runs `fn` when one of the dock's own windows (a menu, preview, flyout, peek, the chart panel or
 * the widgets window) opens or closes; returns the unsubscribe function.
 */
export function onSurfaceChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** One of the dock's own windows opened or closed. */
export function surfaceChanged() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (error) {
      console.error("[surfaces]", error);
    }
  }
}
