import { expect, test } from "bun:test";
import { Scroll, View, Window, createApp } from "@tarve/core";
import { wheelAtPointer } from "../src/native/pointer-return";
import { postMouseMove, postWheel, windowRect, type HWND } from "../src/native/win32";
import { ownProcess } from "./own-process";

/**
 * A real window with a scroll view, off every screen and driven by posted messages alone: the
 * pointer and the wheel are left alone. The pointer being elsewhere, the window hears each move as
 * the pointer's entry and at once its leave; `wheelAtPointer` is told the pointer rests at POINT.
 */
const POINT = { x: 40, y: 30 };

if (ownProcess(import.meta.path)) {
  test("a wheel turn with no pointer known scrolls once the pointer is told", async () => {
    const app = createApp(
      () => (
        <Window title="wheel at pointer test" width={200} height={160} frameless skipTaskbar resizable={false} visible={false} chrome="none">
          <Scroll id="list" style={{ flex: 1, minHeight: 0 }}>
            <View>{Array.from({ length: 100 }, () => <View style={{ height: 40, background: "#888" }} />)}</View>
          </Scroll>
        </Window>
      ),
      { renderAfterHandlers: false, pointerEvents: true },
    );
    const scroll = () => app.layout(["list"])?.list?.scrollY ?? NaN;
    /** The scroll once it stops easing. */
    const settled = async () => {
      let last = scroll();
      for (const start = performance.now(); performance.now() - start < 3000; ) {
        await Bun.sleep(150);
        const now = scroll();
        if (now === last) return now;
        last = now;
      }
      return last;
    };
    try {
      await app.ready;
      app.setBounds({ x: -4000, y: -4000, width: 200, height: 160, physical: true });
      app.show({ activate: false });
      const hwnd = Number(app.nativeHandle()) as unknown as HWND;
      const r = windowRect(hwnd);
      const screen = { x: r.left + POINT.x, y: r.top + POINT.y };
      await Bun.sleep(300);

      // Tarve's gap: no move since the window opened, so the turn finds no pointer.
      postWheel(hwnd, screen.x, screen.y, -120);
      expect(await settled()).toBe(0);

      // A move first: the turn scrolls a notch.
      postMouseMove(hwnd, POINT.x, POINT.y);
      postWheel(hwnd, screen.x, screen.y, -120);
      const notch = await settled();
      expect(notch).toBeGreaterThan(0);

      // The move's leave (the pointer is elsewhere) forgot the pointer: lost again, until told.
      postWheel(hwnd, screen.x, screen.y, -120);
      expect(await settled()).toBe(notch);
      wheelAtPointer(app, () => ({ screen, client: POINT }));
      postWheel(hwnd, screen.x, screen.y, -120);
      expect(await settled()).toBeCloseTo(2 * notch, 0);
      // And back up by the same notch.
      postWheel(hwnd, screen.x, screen.y, 120);
      expect(await settled()).toBeCloseTo(notch, 0);
    } finally {
      app.close();
      await app.closed;
    }
  }, 30_000);
}
