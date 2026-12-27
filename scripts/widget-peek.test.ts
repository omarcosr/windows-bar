import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-peek-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    const out = new TextDecoder().decode(result.stdout);
    if (!out.trim()) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("a side dock's peek: none for a tile whose panel opens on hover, none over an open panel, back once neither holds", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    // A button held while the suite runs would keep the peek away.
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => false }));
    const { holdPeek, initWidgetPeek, peekOpen, peekWidget } = await import("./src/menu/widget-peek.tsx");
    const box = { x: 0, y: 0, width: 200, height: 60, borderWidth: 200, borderHeight: 60 };
    await initWidgetPeek({
      openWindow: () => ({
        ready: Promise.resolve(),
        nativeHandle: () => null,
        onEvent: () => () => {},
        screens: async () => ({
          screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
          cursor: { x: 40, y: 500 },
        }),
        update() {},
        flush() {},
        layoutAsync: async (ids) => Object.fromEntries(ids.map((id) => [id, box])),
        show() {},
        hide() {},
        setBounds() {},
        setOpacity() {},
        requestAnimationFrame() {},
      }),
    });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const seen = {};
    // A widget whose tile opens no panel on hover peeks after its rest.
    peekWidget("plain", true);
    await wait(500);
    seen.plain = peekOpen();
    peekWidget("plain", false);
    await wait(400);
    // A tile whose panel opens on hover: only the panel shows.
    holdPeek("tile", true);
    peekWidget("clock", true);
    await wait(500);
    seen.hoverTile = peekOpen();
    // Its panel opened, and the pointer left the tile but rests on the widget: no peek over the panel.
    holdPeek("panel", true);
    holdPeek("tile", false);
    await wait(500);
    seen.overPanel = peekOpen();
    // The panel closed: the widget the pointer rests on peeks.
    holdPeek("panel", false);
    await wait(500);
    seen.afterPanel = peekOpen();
    // A panel opening (a click) puts the peek away at once.
    holdPeek("panel", true);
    seen.panelOpens = peekOpen();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(got).toEqual({ plain: true, hoverTile: false, overPanel: false, afterPanel: true, panelOpens: false });
}, 30_000);

test("a peek a menu, a drag or a held button kept away comes after a fresh rest once it ends on the widget, never after a click there", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    let buttonDown = false;
    let menuIsOpen = false;
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => buttonDown }));
    const { hidePeek, initWidgetPeek, peekOpen, peekWidget } = await import("./src/menu/widget-peek.tsx");
    const { watchHoverBlocks } = await import("./src/menu/hover-blocks.ts");
    const { surfaceChanged } = await import("./src/dock/surfaces.ts");
    const { widgetDrag } = await import("./src/dock/state.ts");
    const { registerSurface } = await import("./src/menu/on-screen.ts");
    registerSurface("menu", { shown: () => menuIsOpen, clicked: () => true, close: () => void (menuIsOpen = false) });
    let dockEvent;
    watchHoverBlocks({ onEvent: (fn) => ((dockEvent = fn), () => {}), onFocusChange: () => () => {} });
    const press = (phase, button = 0) => {
      buttonDown = phase === "down";
      dockEvent({ type: "pointer", phase, button, id: null, x: 0, y: 0 });
    };
    const box = { x: 0, y: 0, width: 200, height: 60, borderWidth: 200, borderHeight: 60 };
    await initWidgetPeek({
      openWindow: () => ({
        ready: Promise.resolve(),
        nativeHandle: () => null,
        onEvent: () => () => {},
        screens: async () => ({
          screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
          cursor: { x: 40, y: 500 },
        }),
        update() {},
        flush() {},
        layoutAsync: async (ids) => Object.fromEntries(ids.map((id) => [id, box])),
        show() {},
        hide() {},
        setBounds() {},
        setOpacity() {},
        requestAnimationFrame() {},
      }),
    });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const away = async () => {
      peekWidget("w", false);
      await wait(300);
    };
    const seen = {};
    const drag = (id) => {
      dockEvent({ type: "dragStart", id, x: 0, y: 0 });
      widgetDrag.source = id;
    };
    const drop = (id) => {
      widgetDrag.source = "";
      dockEvent({ type: "drop", id, target: null, x: 0, y: 0 });
      press("up");
    };
    // Another widget dragged over it through the rest, dropped with the pointer still on it.
    press("down");
    drag("other");
    peekWidget("w", true);
    await wait(450);
    seen.duringDrag = peekOpen();
    drop("other");
    await wait(150);
    seen.dragEndedSoon = peekOpen();
    await wait(300);
    seen.dragEndedRest = peekOpen();
    // A right click: the menu puts the peek away, and its rest waits for the menu to close.
    press("down", 2);
    hidePeek();
    menuIsOpen = true;
    press("up", 2);
    await wait(450);
    seen.duringMenu = peekOpen();
    menuIsOpen = false;
    surfaceChanged();
    await wait(150);
    seen.menuClosedSoon = peekOpen();
    await wait(300);
    seen.menuClosedRest = peekOpen();
    // Held through the rest, released on it: a click, after which it never peeks until it leaves.
    await away();
    peekWidget("w", true);
    press("down");
    await wait(450);
    seen.held = peekOpen();
    press("up");
    hidePeek();
    peekWidget("w", true);
    await wait(500);
    seen.afterClick = peekOpen();
    // Its own drag, dropped back with the pointer on it: no click.
    await away();
    peekWidget("w", true);
    press("down");
    drag("w");
    await wait(450);
    drop("w");
    await wait(450);
    seen.afterOwnDrag = peekOpen();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(got).toEqual({
    duringDrag: false,
    dragEndedSoon: false,
    dragEndedRest: true,
    duringMenu: false,
    menuClosedSoon: false,
    menuClosedRest: true,
    held: false,
    afterClick: false,
    afterOwnDrag: true,
  });
}, 30_000);

test("no peek beside the chart panel; once it closes with the pointer on the widget, after a fresh rest", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => false }));
    const { initWidgetPeek, peekOpen, peekWidget } = await import("./src/menu/widget-peek.tsx");
    const { watchHoverBlocks } = await import("./src/menu/hover-blocks.ts");
    const { surfaceChanged } = await import("./src/dock/surfaces.ts");
    const { registerSurface } = await import("./src/menu/on-screen.ts");
    watchHoverBlocks({ onEvent: () => () => {}, onFocusChange: () => () => {} });
    let chart = true;
    registerSurface("chart", { shown: () => chart, clicked: () => true, close: () => void (chart = false) });
    const box = { x: 0, y: 0, width: 200, height: 60, borderWidth: 200, borderHeight: 60 };
    await initWidgetPeek({
      openWindow: () => ({
        ready: Promise.resolve(),
        nativeHandle: () => null,
        onEvent: () => () => {},
        screens: async () => ({
          screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
          cursor: { x: 40, y: 500 },
        }),
        update() {},
        flush() {},
        layoutAsync: async (ids) => Object.fromEntries(ids.map((id) => [id, box])),
        show() {},
        hide() {},
        setBounds() {},
        setOpacity() {},
        requestAnimationFrame() {},
      }),
    });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const seen = {};
    peekWidget("w", true);
    await wait(500);
    seen.withChart = peekOpen();
    chart = false;
    surfaceChanged();
    await wait(500);
    seen.afterChart = peekOpen();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(got).toEqual({ withChart: false, afterChart: true });
}, 30_000);
