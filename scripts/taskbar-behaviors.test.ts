import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-behaviors-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    const out = new TextDecoder().decode(result.stdout);
    if (!out) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("badges, flashing and last-active click follow Explorer\\Advanced as it changes, a missing value meaning Windows' default", () => {
  const seen = run<object[]>(`
    import { mock } from "bun:test";
    import * as item from "./src/native/shell-item.ts";
    import * as events from "./src/native/shell-events.ts";
    const real = { item: { ...item }, events: { ...events } };
    // Turned away from Windows' defaults first, then deleted, as a .reg file restoring the defaults does.
    const values = { TaskbarBadges: 0, TaskbarFlashing: 0, LastActiveClick: 1 };
    mock.module("./src/native/shell-item.ts", () => ({ ...real.item, readUserValue: (sub, name, type) => (name in values ? values[name] : real.item.readUserValue(sub, name, type)) }));
    let advancedChanged = () => {};
    mock.module("./src/native/shell-events.ts", () => ({
      ...real.events,
      onWatchChange: (ids, fn) => {
        if (ids.includes("advanced")) advancedChanged = fn;
        return () => {};
      },
    }));
    const { taskbarPrefs, watchTaskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const seen = [];
    const note = () => seen.push({ badges: taskbarPrefs.badges, flashing: taskbarPrefs.flashing, lastActiveClick: taskbarPrefs.lastActiveClick });
    await watchTaskbarPrefs();
    note();
    for (const name of Object.keys(values)) values[name] = null;
    advancedChanged();
    note();
    console.log(JSON.stringify(seen));
    process.exit(0);`);
  expect(seen).toEqual([
    { badges: false, flashing: false, lastActiveClick: true },
    // Microsoft: badges and flashing are on by default; LastActiveClick is off unless set to 1.
    { badges: true, flashing: true, lastActiveClick: false },
  ]);
}, 30_000);

test("a window asking for attention is marked only while Windows shows flashing on taskbar apps", () => {
  const marked = run<boolean[]>(`
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { desktop, flashing } = await import("./src/services/windows.ts");
    desktop.flashing = [0x10];
    const marked = [];
    for (const on of [true, false]) {
      taskbarPrefs.flashing = on;
      marked.push(flashing(0x10), flashing(0x20));
    }
    console.log(JSON.stringify(marked));
    process.exit(0);`);
  expect(marked).toEqual([true, false, false, false]);
}, 30_000);

const CHAT = { exe: "C:\\Program Files\\Chat\\chat.exe", key: "shell:AppsFolder\\Contoso.Chat", appId: "Contoso.Chat" };
const STORE_APP = { exe: "shell:AppsFolder\\5319275A.WhatsAppDesktop_cv1t1ezwj8rmp!App", family: "5319275A.WhatsAppDesktop_cv1t1ezwj8rmp" };

/** The badge text (or picture) on each button, by the button's name. */
function badges(prefs: { badges: boolean }): Record<string, string | null> {
  return run(`
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { overlays } = await import("./src/services/taskbar-host.ts");
    const { explorerButtons } = await import("./src/services/explorer-buttons.ts");
    const { badgeFor, packageBadges } = await import("./src/services/badges.ts");
    taskbarPrefs.badges = ${prefs.badges};
    const chat = ${JSON.stringify(CHAT)};
    const store = ${JSON.stringify(STORE_APP)};
    const shown = (badge) => (badge ? badge.text || badge.image : null);
    const out = {};
    // Window 1 of a two-window app set an overlay (ITaskbarList3::SetOverlayIcon names the window).
    overlays["1"] = { key: chat.exe.toLowerCase(), image: "overlay-of-1.png" };
    out.overlayCombined = shown(badgeFor(chat.exe, chat.key, [1, 2], true));
    out.overlayOwnWindow = shown(badgeFor(chat.exe, chat.key, [1], false));
    out.overlayOtherWindow = shown(badgeFor(chat.exe, chat.key, [2], false));
    delete overlays["1"];
    // Started before the dock: only Explorer's button, which names the app, carries the count.
    explorerButtons.list = [{ appId: chat.appId, name: "Chat", help: "3 Unread Notifications" }];
    out.explorerCombined = shown(badgeFor(chat.exe, chat.key, [1, 2], true));
    out.explorerOnlyWindow = shown(badgeFor(chat.exe, chat.key, [1], true));
    out.explorerOneOfSeveral = shown(badgeFor(chat.exe, chat.key, [2], false));
    explorerButtons.list = [];
    // A packaged app's badge notification is the app's, not a window's.
    packageBadges[store.family] = "4";
    out.packageCombined = shown(badgeFor(store.exe, store.exe, [5, 6], true));
    out.packageOneOfSeveral = shown(badgeFor(store.exe, store.exe, [6], false));
    console.log(JSON.stringify(out));
    process.exit(0);`);
}

test("each button shows the badge Windows shows on it: a window's overlay on that window's, an app's badge on all of the app's", () => {
  expect(badges({ badges: true })).toEqual({
    overlayCombined: "overlay-of-1.png",
    overlayOwnWindow: "overlay-of-1.png",
    overlayOtherWindow: null,
    explorerCombined: "3",
    explorerOnlyWindow: "3",
    // Which of the windows set it cannot be told: no badge rather than one on the wrong window.
    explorerOneOfSeveral: null,
    packageCombined: "4",
    packageOneOfSeveral: "4",
  });
}, 30_000);

test("no button shows a badge while Windows shows no badges on taskbar apps", () => {
  expect(Object.values(badges({ badges: false }))).toEqual(Array(8).fill(null));
}, 30_000);

test("a click on an app with several windows follows LastActiveClick, unless the dock is set to its last window", () => {
  const clicks = run<object[]>(`
    import { mock } from "bun:test";
    import * as windows from "./src/services/windows.ts";
    import * as host from "./src/native/tray-host.ts";
    const real = { windows: { ...windows }, host: { ...host } };
    const cycled = [];
    mock.module("./src/services/windows.ts", () => ({ ...real.windows, cycleApp: (key) => cycled.push(key) }));
    mock.module("./src/native/tray-host.ts", () => ({ ...real.host, windowAlive: () => true }));
    const { config } = await import("./src/config.ts");
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { clickApp, hidePreview } = await import("./src/menu/window-preview.tsx");
    real.windows.desktop.apps = [{ key: "chat", windows: [{ hwnd: 1, minimized: false }, { hwnd: 2, minimized: false }], recent: [2, 1] }];
    const clicks = [];
    for (const [multiWindowClick, lastActiveClick] of [["list", false], ["list", true], ["recent", false], ["recent", true]]) {
      config.multiWindowClick = multiWindowClick;
      taskbarPrefs.lastActiveClick = lastActiveClick;
      cycled.length = 0;
      const handled = clickApp("chat");
      hidePreview(true);
      clicks.push({ multiWindowClick, lastActiveClick, handled, cycled: [...cycled] });
    }
    console.log(JSON.stringify(clicks));
    process.exit(0);`);
  expect(clicks).toEqual([
    // Windows' default: the list of the windows opens (handled, no window brought forward).
    { multiWindowClick: "list", lastActiveClick: false, handled: true, cycled: [] },
    // LastActiveClick=1: its last active window, then the next ones, as Ctrl+click does.
    { multiWindowClick: "list", lastActiveClick: true, handled: true, cycled: ["chat"] },
    // The dock's "recent": the click goes on to the app's own handling, whatever LastActiveClick says.
    { multiWindowClick: "recent", lastActiveClick: false, handled: false, cycled: [] },
    { multiWindowClick: "recent", lastActiveClick: true, handled: false, cycled: [] },
  ]);
}, 30_000);
