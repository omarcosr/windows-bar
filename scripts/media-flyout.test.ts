import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-flyout-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("the media flyout stays closed when the pointer leaves the tile while it is opening", () => {
  const after = run<{ shows: number; open: boolean }>(`
    import { MediaHover, initMediaFlyout, mediaFlyoutOpen } from "./src/menu/media-flyout.tsx";
    let answer;
    let shows = 0;
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent() {},
      onFocusChange() {},
      screens: () => new Promise((resolve) => (answer = resolve)),
      update() {},
      layoutAsync: () => new Promise((resolve) => setTimeout(() => resolve({}), 2)),
      show: () => shows++,
      hide() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame() {},
    };
    await initMediaFlyout({ openWindow: () => window });
    const tile = MediaHover({ id: "media:test", delay: 0, children: null });
    tile.props.onPointerMove();
    while (!answer) await new Promise((r) => setTimeout(r, 1));
    answer({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    tile.props.onPointerLeave();
    await new Promise((r) => setTimeout(r, 400));
    console.log(JSON.stringify({ shows, open: mediaFlyoutOpen() }));
    process.exit(0);`);
  expect(after).toEqual({ shows: 0, open: false });
}, 30_000);

test("the media flyout a menu, a drag or a held button kept away opens after a fresh rest once it ends on the tile, never after a click there", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    let buttonDown = false;
    let menuIsOpen = false;
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => buttonDown }));
    const { MediaHover, hideMediaFlyout, initMediaFlyout, mediaFlyoutOpen } = await import("./src/menu/media-flyout.tsx");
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
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent() {},
      onFocusChange() {},
      screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } }),
      update() {},
      layoutAsync: () => new Promise((resolve) => setTimeout(() => resolve({}), 2)),
      show() {},
      hide() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame() {},
    };
    await initMediaFlyout({ openWindow: () => window });
    const tile = MediaHover({ id: "media:test", delay: 200, children: null });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const away = async () => {
      tile.props.onPointerLeave();
      hideMediaFlyout();
      await wait(50);
    };
    const seen = {};
    // A widget dragged over the tile through its rest, dropped with the pointer still on it.
    press("down");
    dockEvent({ type: "dragStart", id: "other", x: 0, y: 0 });
    widgetDrag.source = "other";
    tile.props.onPointerMove();
    await wait(300);
    seen.duringDrag = mediaFlyoutOpen();
    widgetDrag.source = "";
    dockEvent({ type: "drop", id: "other", target: null, x: 0, y: 0 });
    press("up");
    await wait(100);
    seen.dragEndedSoon = mediaFlyoutOpen();
    await wait(250);
    seen.dragEndedRest = mediaFlyoutOpen();
    // A menu opened over it (a right click) through its rest, closed with the pointer still on it.
    await away();
    tile.props.onPointerMove();
    press("down", 2);
    menuIsOpen = true;
    press("up", 2);
    await wait(300);
    seen.duringMenu = mediaFlyoutOpen();
    menuIsOpen = false;
    surfaceChanged();
    await wait(100);
    seen.menuClosedSoon = mediaFlyoutOpen();
    await wait(250);
    seen.menuClosedRest = mediaFlyoutOpen();
    // Held through the rest, released on it: a click, after which it never opens until the pointer leaves.
    await away();
    tile.props.onPointerMove();
    press("down");
    await wait(300);
    seen.held = mediaFlyoutOpen();
    press("up");
    tile.props.onPointerMove();
    await wait(400);
    seen.afterClick = mediaFlyoutOpen();
    // A quick click within the rest spends it too.
    await away();
    tile.props.onPointerMove();
    press("down");
    press("up");
    await wait(400);
    seen.afterQuickClick = mediaFlyoutOpen();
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
    afterQuickClick: false,
  });
}, 30_000);

test("the media flyout its tile's menu put away opens after a fresh rest once the menu closes without a choice; never after a choice, nor after a click on the tile that dismissed the menu", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    let buttonDown = false;
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => buttonDown }));
    const { MediaHover, initMediaFlyout, mediaFlyoutOpen } = await import("./src/menu/media-flyout.tsx");
    const { watchHoverBlocks } = await import("./src/menu/hover-blocks.ts");
    const { initDockMenu, showDockMenu } = await import("./src/menu/dock-menu.tsx");
    let dockEvent;
    watchHoverBlocks({ onEvent: (fn) => ((dockEvent = fn), () => {}), onFocusChange: () => () => {} });
    const press = (phase, button = 0) => {
      buttonDown = phase === "down";
      dockEvent({ type: "pointer", phase, button, id: "media:test", x: 0, y: 0 });
    };
    const box = { x: 0, y: 0, width: 200, height: 60, borderWidth: 200, borderHeight: 60 };
    const fake = () => ({
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent: () => () => {},
      onFocusChange: () => () => {},
      onScreensChange() {},
      screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } }),
      update() {},
      flush() {},
      layoutAsync: async (ids) => Object.fromEntries((ids ?? []).map((id) => [id, box])),
      show() {},
      hide() {},
      activate() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame() {},
    });
    await initMediaFlyout({ openWindow: fake });
    const menuEvents = [];
    let menuBlur;
    let menuView;
    await initDockMenu({
      openWindow: (view) => ((menuView = view), { ...fake(), onEvent: (fn) => (menuEvents.push(fn), () => {}), onFocusChange: (fn) => ((menuBlur = fn), () => {}) }),
    });
    const tile = MediaHover({ id: "media:test", delay: 200, children: null });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const spec = { id: "widget", sections: [[{ label: "Entry", onSelect() {} }]] };
    // Its press, then the tile's onContextMenu, then its release.
    const rightClick = async () => {
      press("down", 2);
      showDockMenu(spec);
      press("up", 2);
      await wait(400);
    };
    /** The menu's entry, as its row's click. */
    const choose = () => {
      const nodes = (node) => {
        if (!node || typeof node !== "object") return [];
        if (Array.isArray(node)) return node.flatMap(nodes);
        if (typeof node.type === "function" && node.type.name === "MenuRow") return nodes(node.type(node.props));
        return [node, ...nodes(node.props?.children)];
      };
      nodes(menuView()).find((n) => n.props?.onClick).props.onClick();
    };
    const seen = {};
    tile.props.onPointerMove();
    await wait(400);
    seen.rested = mediaFlyoutOpen();
    await rightClick();
    seen.withMenu = mediaFlyoutOpen();
    for (const fn of menuEvents) fn({ type: "keyboard", phase: "down", key: "Escape", code: "Escape", id: null });
    await wait(100);
    seen.escapeSoon = mediaFlyoutOpen();
    await wait(300);
    seen.escapeRest = mediaFlyoutOpen();
    // An entry chosen.
    await rightClick();
    choose();
    await wait(500);
    seen.chosen = mediaFlyoutOpen();
    // Away and back, then a left click on the tile: as with the taskbar's jump lists, the click that
    // dismisses the menu goes on to the tile, which spends its rests.
    tile.props.onPointerLeave();
    tile.props.onPointerMove();
    await wait(400);
    seen.back = mediaFlyoutOpen();
    await rightClick();
    menuBlur(false, { to: "main", pointerTarget: "media:test" });
    press("down");
    press("up");
    await wait(500);
    seen.afterDismissingClick = mediaFlyoutOpen();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(got).toEqual({
    rested: true,
    withMenu: false,
    escapeSoon: false,
    escapeRest: true,
    chosen: false,
    back: true,
    afterDismissingClick: false,
  });
}, 30_000);

test("the media flyout opens beside no clicked panel or chart panel, and takes over from one opened on hover", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => false }));
    const { MediaHover, hideMediaFlyout, initMediaFlyout, mediaFlyoutOpen } = await import("./src/menu/media-flyout.tsx");
    const { registerSurface } = await import("./src/menu/on-screen.ts");
    const up = { panel: null, chart: null };
    for (const name of ["panel", "chart"]) registerSurface(name, { shown: () => !!up[name], clicked: () => up[name] === "click", close: () => void (up[name] = null) });
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent() {},
      onFocusChange() {},
      screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } }),
      update() {},
      layoutAsync: () => new Promise((resolve) => setTimeout(() => resolve({}), 2)),
      show() {},
      hide() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame() {},
    };
    await initMediaFlyout({ openWindow: () => window });
    const tile = MediaHover({ id: "media:test", delay: 50, children: null });
    const rest = async () => {
      tile.props.onPointerMove();
      await new Promise((r) => setTimeout(r, 250));
      const open = mediaFlyoutOpen();
      tile.props.onPointerLeave();
      hideMediaFlyout();
      return open;
    };
    const seen = {};
    up.panel = "click";
    seen.clickedPanel = await rest();
    seen.clickedPanelStays = up.panel === "click";
    up.panel = "hover";
    seen.hoverPanel = await rest();
    seen.hoverPanelGoes = up.panel === null;
    up.chart = "click";
    seen.chart = await rest();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(got).toEqual({ clickedPanel: false, clickedPanelStays: true, hoverPanel: true, hoverPanelGoes: true, chart: false });
}, 30_000);

test("the media flyout opened by a click stays when the pointer leaves, and goes on a second click or a click elsewhere", () => {
  const got = run<Record<string, boolean>>(`
    import { mock } from "bun:test";
    const win32 = { ...(await import("./src/native/win32.ts")) };
    mock.module("./src/native/win32.ts", () => ({ ...win32, mouseButtonDown: () => false }));
    const { MediaHover, initMediaFlyout, mediaFlyoutOpen, toggleMediaFlyout } = await import("./src/menu/media-flyout.tsx");
    let blur;
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent() {},
      onFocusChange: (fn) => ((blur = fn), () => {}),
      screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } }),
      update() {},
      layoutAsync: () => new Promise((resolve) => setTimeout(() => resolve({}), 2)),
      show() {},
      hide() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame() {},
    };
    await initMediaFlyout({ openWindow: () => window });
    const seen = {};
    await toggleMediaFlyout("tip:test");
    seen.opened = mediaFlyoutOpen();
    // The pointer resting on another media tile, then leaving it, as on its way elsewhere.
    const tile = MediaHover({ id: "media:other", delay: 0, children: null });
    tile.props.onPointerMove();
    await new Promise((r) => setTimeout(r, 100));
    tile.props.onPointerLeave();
    await new Promise((r) => setTimeout(r, 450));
    seen.staysWhenLeft = mediaFlyoutOpen();
    await toggleMediaFlyout("tip:test");
    seen.secondClickCloses = !mediaFlyoutOpen();
    await toggleMediaFlyout("tip:test");
    blur(false, { to: "main", pointerTarget: "elsewhere" });
    seen.clickElsewhereCloses = !mediaFlyoutOpen();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(got).toEqual({ opened: true, staysWhenLeft: true, secondClickCloses: true, clickElsewhereCloses: true });
}, 30_000);
