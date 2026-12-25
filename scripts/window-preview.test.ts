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
