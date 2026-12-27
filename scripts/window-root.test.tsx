import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { View, Window as TarveWindow, createApp, store } from "@tarve/core";
import { setWindowPosOffThread, windowRect, type HWND } from "../src/native/win32";
import { Window } from "../src/window";
import { ownProcess } from "./own-process";
import { windowThreadMs } from "./window-thread";

const src = resolve(import.meta.dir, "../src");
const wrapper = join(src, "window.tsx");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : [],
  );
}

test("every window of the app is src/window.tsx's", () => {
  const wrong: string[] = [];
  for (const file of sources(src)) {
    if (file === wrapper) continue;
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    const name = relative(src, file);
    for (const [, names] of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"@tarve\/core"/g)) {
      if (/(^|[\s,])Window(\s+as\s+\w+)?\s*(,|$)/.test(names!)) wrong.push(`${name}: imports Tarve's Window`);
    }
    if (/import\s*\*\s*as\s+\w+\s+from\s*"@tarve\/core"/.test(text)) wrong.push(`${name}: imports all of @tarve/core (its Window with it)`);
    if (/<Window\b|\b(?:h|jsx|jsxs)\(\s*Window\b/.test(text)) {
      const own = [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)].some(
        ([, names, from]) => /(^|[\s,])Window\s*(,|$)/.test(names!) && from!.startsWith(".") && resolve(file, "..", from!) === wrapper.replace(/\.tsx$/, ""),
      );
      if (!own) wrong.push(`${name}: a <Window> not imported from src/window.tsx`);
    }
  }
  expect(wrong).toEqual([]);
});

/**
 * A window off every screen gets a box that clips, with a child and a size of its own, during a
 * resize by a pixel: a whole layout that leaves the new box out and lays it out at once
 * (docs/tarve-gaps.md). Tarve's own Window then spins its loop; src/window.tsx's stays idle.
 */
if (ownProcess(import.meta.path)) {
  test("a window of the app stays idle where Tarve's spins", async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const box = store({ ours: false, theirs: false });
    const content = (on: boolean) => (
      <View style={{ padding: 10 }}>
        {on ? (
          <View style={{ width: 40, height: 20, overflow: "hidden", background: "#444" }}>
            <View style={{ flex: 1, background: "#888" }} />
          </View>
        ) : null}
      </View>
    );
    const props = { width: 300, height: 200, frameless: true, chrome: "none", skipTaskbar: true, resizable: false, visible: false } as const;
    const app = createApp(() => <Window title="window root test, ours" {...props}>{content(box.ours)}</Window>, { renderAfterHandlers: false });
    const theirs = app.openWindow(() => <TarveWindow title="window root test, Tarve's" {...props}>{content(box.theirs)}</TarveWindow>, { id: "theirs", renderAfterHandlers: false });
    /** The window thread's share of a core over the second after `act` ran during a resize. */
    const after = async (handle: typeof app, act: () => void) => {
      const hwnd = Number(handle.nativeHandle()) as unknown as HWND;
      const r = windowRect(hwnd);
      void setWindowPosOffThread(hwnd, 0, 0, 0, r.right - r.left + 1, r.bottom - r.top, 0x2 | 0x4 | 0x10);
      act();
      // Tarve takes up what it left out 150 ms after.
      await sleep(600);
      const t0 = windowThreadMs();
      const w0 = performance.now();
      await sleep(1500);
      return (windowThreadMs() - t0) / (performance.now() - w0);
    };
    try {
      await Promise.all([app.ready, theirs.ready]);
      for (const [handle, x] of [[app, -6000], [theirs, -5600]] as const) {
        handle.setBounds({ x, y: -3000, width: 300, height: 200, physical: true });
        handle.show({ activate: false });
      }
      await sleep(800);
      // The resize races the new box: only when both land in one layout is the box left out.
      for (let i = 0; i < 3; i++) {
        box.ours = false;
        await sleep(300);
        expect(await after(app, () => (box.ours = true))).toBeLessThan(0.05);
      }
      // Else Tarve no longer spins here: src/window.tsx and its entry in docs/tarve-gaps.md may go.
      let spun = 0;
      for (let i = 0; i < 6 && spun <= 0.25; i++) {
        box.theirs = false;
        await sleep(300);
        spun = await after(theirs, () => (box.theirs = true));
      }
      expect(spun).toBeGreaterThan(0.25);
    } finally {
      theirs.close();
      app.close();
      await app.closed;
    }
  }, 60_000);
}
