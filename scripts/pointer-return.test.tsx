import { expect, test } from "bun:test";
import { Pressable, View, Window, createApp } from "@tarve/core";
import { forgetPointerOnLeave } from "../src/native/pointer-return";
import { postMouseMove, type HWND } from "../src/native/win32";
import { ownProcess } from "./own-process";

/**
 * A real window, off every screen and driven by posted moves alone: the pointer is left alone. The
 * window hears each move as the pointer's entry and at once its leave, the pointer being elsewhere.
 */
if (ownProcess(import.meta.path)) {
  test("a pointer back at the pixel it left from moves on the window again", async () => {
    const moves: string[] = [];
    let leaves = 0;
    const app = createApp(
      () => (
        <Window title="pointer return test" width={200} height={120} frameless skipTaskbar resizable={false} visible={false} chrome="none">
          <View style={{ flex: 1 }}>
            <Pressable
              focusable={false}
              onPointerMove={(p) => moves.push(`${p.x},${p.y}`)}
              onPointerLeave={() => leaves++}
              style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
            />
          </View>
        </Window>
      ),
      { renderAfterHandlers: false },
    );
    const until = async (done: () => boolean) => {
      for (const start = performance.now(); !done() && performance.now() - start < 3000; ) await Bun.sleep(10);
    };
    try {
      await app.ready;
      forgetPointerOnLeave(app);
      app.setBounds({ x: -4000, y: -4000, width: 200, height: 120, physical: true });
      app.show({ activate: false });
      const hwnd = Number(app.nativeHandle()) as unknown as HWND;
      await Bun.sleep(300);
      postMouseMove(hwnd, 40, 30);
      await until(() => leaves === 1);
      expect(moves).toHaveLength(1);
      postMouseMove(hwnd, 40, 30);
      await until(() => leaves === 2);
      expect(moves).toEqual([moves[0]!, moves[0]!]);
    } finally {
      app.close();
      await app.closed;
    }
  }, 30_000);
}
