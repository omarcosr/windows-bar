import type { AppHandle } from "@tarve/core";
import { clientPoint, cursorPos, mouseButtonDown, postMouseMove, postWheel, topWindowAt, wheelScrollLines, type HWND } from "./win32";

/**
 * A window of Tarve's hears no move from a pointer that comes back at the very pixel it left from
 * (docs/tarve-gaps.md): nothing under it hovers, so no tip, peek or panel opens on a rest there. When
 * a leave finds the pointer off `handle`'s window, a move outside its client area takes the place of
 * that pixel, so the return moves.
 */
export function forgetPointerOnLeave(handle: AppHandle): () => void {
  return handle.onEvent((event) => {
    if (event.type !== "pointerLeave" && (event.type !== "hover" || event.entered)) return;
    const native = handle.nativeHandle();
    // A held button keeps the pointer captured by its window: the made-up move would be a drag's.
    if (!native || mouseButtonDown()) return;
    const hwnd = Number(native) as unknown as HWND;
    const at = cursorPos();
    if (topWindowAt(at.x, at.y) !== hwnd) postMouseMove(hwnd, -1, -1);
  });
}

/** Where the cursor is over `hwnd` (screen and client physical px), or null when it is not over it. */
export type PointerOver = (hwnd: HWND) => { screen: { x: number; y: number }; client: { x: number; y: number } } | null;

const cursorOver: PointerOver = (hwnd) => {
  const screen = cursorPos();
  return topWindowAt(screen.x, screen.y) === hwnd ? { screen, client: clientPoint(hwnd, screen.x, screen.y) } : null;
};

/**
 * Tarve scrolls a wheel turn where the pointer last moved and, unlike a press, never asks Windows
 * where it is (docs/tarve-gaps.md): over a window just opened under a still pointer, or after a
 * leave with no move since (as above), the turn finds no pointer and is lost until a click. Then a
 * move tells Tarve where the pointer is, and the turn comes again. `handle`'s window needs
 * `pointerEvents`, which report its wheel turns; `over` is for a test.
 */
export function wheelAtPointer(handle: AppHandle, over: PointerOver = cursorOver): () => void {
  return handle.onEvent((event) => {
    // A pointer Tarve knows (x from 0): the turn scrolled what is under it.
    if (event.type !== "pointer" || event.phase !== "wheel" || event.x >= 0) return;
    const native = handle.nativeHandle();
    if (!native || mouseButtonDown()) return;
    const hwnd = Number(native) as unknown as HWND;
    const at = over(hwnd);
    if (!at) return;
    // Off the window first: winit drops a move to the pixel it heard last.
    postMouseMove(hwnd, -1, -1);
    postMouseMove(hwnd, at.client.x, at.client.y);
    // Back from Tarve's px (a notch scrolls the system's lines at 100/3 px each) to the wheel's 120 a notch.
    const notch = (wheelScrollLines() * 100) / 3;
    const dx = event.deltaX ?? 0;
    const dy = event.deltaY ?? 0;
    // Shift turned a vertical turn sideways (into deltaX); winit reads Shift again for the repeat.
    if (dy || event.shiftKey) postWheel(hwnd, at.screen.x, at.screen.y, Math.round((-(dy || dx) * 120) / notch));
    else if (dx) postWheel(hwnd, at.screen.x, at.screen.y, Math.round((dx * 120) / notch), true);
  });
}
