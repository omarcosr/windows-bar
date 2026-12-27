import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own. */
function run<T>(code: string): T {
  const result = Bun.spawnSync([process.execPath, "-e", code], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env }, stdout: "pipe", stderr: "pipe", timeout: 15_000 });
  const out = new TextDecoder().decode(result.stdout).trim();
  if (!out) throw new Error(new TextDecoder().decode(result.stderr));
  return JSON.parse(out) as T;
}

test("a pointer crossing an app while a menu is open does not cover the menu with that app's thumbnails", () => {
  const shows = run<Record<string, number>>(`
    import { dlopen } from "bun:ffi";
    import { config } from "./src/config.ts";
    import { desktop } from "./src/services/windows.ts";
    import { closeDockMenu, initDockMenu, showDockMenu } from "./src/menu/dock-menu.tsx";
    import { hidePreview, hoverApp, initWindowPreview } from "./src/menu/window-preview.tsx";
    // Only windows that exist are previewed: the desktop always does.
    const hwnd = Number(dlopen("user32.dll", { GetDesktopWindow: { args: [], returns: "ptr" } }).symbols.GetDesktopWindow());
    const screens = [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    let shows = 0;
    const app = {
      openWindow: (_view, options) => ({
        ready: Promise.resolve(),
        nativeHandle: () => null,
        onEvent() {},
        onFocusChange() {},
        onScreensChange() {},
        screens: async () => ({ screens, cursor: { x: 900, y: 1060 } }),
        update() {},
        layoutAsync: async () => ({}),
        show: () => void (options.id === "preview" && shows++),
        hide() {},
        activate() {},
        setBounds() {},
        setOpacity() {},
        requestAnimationFrame() {},
      }),
    };
    Object.assign(config, { hoverPreview: true, previewDelay: 0 });
    desktop.apps = [{ key: "a", name: "A", exe: "", recent: [], windows: [{ hwnd, title: "A", minimized: false }] }];
    await initDockMenu(app);
    await initWindowPreview(app);
    const hover = async () => {
      shows = 0;
      hoverApp("a", true);
      await Bun.sleep(300);
      hoverApp("a", false);
      hidePreview(true);
      return shows;
    };
    const out = {};
    showDockMenu({ id: "m", title: "M", sections: [[{ label: "x", onSelect() {} }]] });
    out.withMenu = await hover();
    closeDockMenu();
    out.withoutMenu = await hover();
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(shows).toEqual({ withMenu: 0, withoutMenu: 1 });
}, 30_000);

test("no preview beside a clicked panel or the chart panel; one opened on hover hands over to it, also in its leave grace", () => {
  const got = run<Record<string, number | boolean>>(`
    import { dlopen } from "bun:ffi";
    import { config } from "./src/config.ts";
    import { desktop } from "./src/services/windows.ts";
    import { hidePreview, hoverApp, initWindowPreview } from "./src/menu/window-preview.tsx";
    import { registerSurface } from "./src/menu/on-screen.ts";
    const hwnd = Number(dlopen("user32.dll", { GetDesktopWindow: { args: [], returns: "ptr" } }).symbols.GetDesktopWindow());
    const screens = [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    let shows = 0;
    const app = {
      openWindow: (_view, options) => ({
        ready: Promise.resolve(),
        nativeHandle: () => null,
        onEvent() {},
        onFocusChange() {},
        onScreensChange() {},
        screens: async () => ({ screens, cursor: { x: 900, y: 1060 } }),
        update() {},
        layoutAsync: async () => ({}),
        show: () => void (options.id === "preview" && shows++),
        hide() {},
        activate() {},
        setBounds() {},
        setOpacity() {},
        requestAnimationFrame() {},
      }),
    };
    Object.assign(config, { hoverPreview: true, previewDelay: 0 });
    desktop.apps = [{ key: "a", name: "A", exe: "", recent: [], windows: [{ hwnd, title: "A", minimized: false }] }];
    await initWindowPreview(app);
    const up = { panel: null, chart: null };
    for (const name of ["panel", "chart"]) registerSurface(name, { shown: () => !!up[name], clicked: () => up[name] === "click", close: () => void (up[name] = null) });
    const hover = async () => {
      shows = 0;
      hoverApp("a", true);
      await Bun.sleep(300);
      hoverApp("a", false);
      hidePreview(true);
      return shows;
    };
    const out = {};
    up.panel = "click";
    out.clickedPanel = await hover();
    out.clickedPanelStays = up.panel === "click";
    up.panel = "hover";
    out.hoverPanel = await hover();
    out.hoverPanelGoes = up.panel === null;
    up.chart = "click";
    out.chart = await hover();
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(got).toEqual({ clickedPanel: 0, clickedPanelStays: true, hoverPanel: 1, hoverPanelGoes: true, chart: 0 });
}, 30_000);

test("as the taskbar's thumbnails: put away by a right-click on its button, the preview stays away after the menu closes until the pointer leaves the button", () => {
  const got = run<Record<string, number>>(`
    import { dlopen } from "bun:ffi";
    import { config } from "./src/config.ts";
    import { desktop } from "./src/services/windows.ts";
    import { closeDockMenu, initDockMenu, showDockMenu } from "./src/menu/dock-menu.tsx";
    import { hidePreview, hoverApp, initWindowPreview } from "./src/menu/window-preview.tsx";
    const hwnd = Number(dlopen("user32.dll", { GetDesktopWindow: { args: [], returns: "ptr" } }).symbols.GetDesktopWindow());
    const screens = [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    let shows = 0;
    const app = {
      openWindow: (_view, options) => ({
        ready: Promise.resolve(),
        nativeHandle: () => null,
        onEvent() {},
        onFocusChange() {},
        onScreensChange() {},
        screens: async () => ({ screens, cursor: { x: 900, y: 1060 } }),
        update() {},
        layoutAsync: async () => ({}),
        show: () => void (options.id === "preview" && shows++),
        hide() {},
        activate() {},
        setBounds() {},
        setOpacity() {},
        requestAnimationFrame() {},
      }),
    };
    Object.assign(config, { hoverPreview: true, previewDelay: 0 });
    desktop.apps = [{ key: "a", name: "A", exe: "", recent: [], windows: [{ hwnd, title: "A", minimized: false }] }];
    await initDockMenu(app);
    await initWindowPreview(app);
    const out = {};
    hoverApp("a", true);
    await Bun.sleep(300);
    out.rested = shows;
    // The button's right-click (AppIcon's onContextMenu), its menu, Esc; the pointer stays.
    hidePreview(true);
    showDockMenu({ id: "m", title: "M", sections: [[{ label: "x", onSelect() {} }]] });
    await Bun.sleep(100);
    closeDockMenu();
    await Bun.sleep(1000);
    out.afterMenu = shows;
    hoverApp("a", false);
    hoverApp("a", true);
    await Bun.sleep(300);
    out.back = shows;
    console.log(JSON.stringify(out));
    process.exit(0);`);
  expect(got).toEqual({ rested: 1, afterMenu: 1, back: 2 });
}, 30_000);
