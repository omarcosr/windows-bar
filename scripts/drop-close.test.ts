import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * How a popup window goes in the look's "drop" (menu/popup.ts leave, menu/drop.tsx): one that dropped
 * goes back into the bar, letting go of the pointer and the keyboard at once, and hides at the end;
 * one opened again meanwhile goes on from where it shows, one placed elsewhere is gone at once and
 * opens there anew; in "rise" it hides at once, as ever. On a fake window, in a process of its own.
 */

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-drop-"));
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
    return JSON.parse(out.trim().split("\n").at(-1)!) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

/** A popup on a fake window above a bottom bar, its frames stepped by hand at 60 fps; `opening` the look's. */
const setup = (opening: "drop" | "rise") => `
    import { mock } from "bun:test";
    import * as win32 from "./src/native/win32.ts";
    const real = { ...win32 };
    const HWND = 4242;
    const APP = 777;
    let front = APP;
    const calls = [];
    mock.module("./src/native/win32.ts", () => ({
      ...real,
      askPaint: () => {},
      setClickThrough: (hwnd, on, keep) => calls.push(on ? "through" : keep ? "solid-layered" : "solid"),
      foregroundWindow: () => front,
      activateWindow: (hwnd) => calls.push("activate " + hwnd),
      isWindowVisible: () => true,
      isMinimized: () => false,
      setWindowShape: () => {},
      setNoActivate: () => {},
      windowRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
    }));
    const { config } = await import("./src/config.ts");
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { DockWindow } = await import("./src/native/dock-window.ts");
    const { GLASS_BAR } = await import("./src/glass/state.ts");
    const { dropScreen } = await import("./src/menu/drop.tsx");
    const { createPopup } = await import("./src/menu/popup.ts");
    const { createDockPopup } = await import("./src/menu/dock-popup.ts");
    taskbarPrefs.edge = "bottom";
    config.panels = { "@look": { opening: "${opening}", animation: "smooth" } };
    DockWindow.nodeScreenRect = (id) => (id === GLASS_BAR ? { x: 0, y: 1000, width: 1920, height: 48 } : null);
    dropScreen.read = async (rect) => ({ width: rect.right - rect.left, height: 1, data: new Uint8ClampedArray((rect.right - rect.left) * 4).fill(40) });

    let frames = [];
    let clock = 0;
    let hides = 0;
    let visible = false;
    const tick = (n) => {
      for (let i = 0; i < n; i++) {
        clock += 1000 / 60;
        for (const run of frames.splice(0)) run(clock);
      }
    };
    const context = new Proxy({ width: 1, height: 1 }, {
      get: (target, key) => key in target ? target[key] : key === "createLinearGradient" ? () => ({ addColorStop() {} }) : key === "resize" ? (w, h) => ((target.width = w), (target.height = h)) : () => {},
    });
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => HWND,
      onEvent: () => () => {},
      screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1048, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1000 } }], cursor: { x: 500, y: 1020 } }),
      update() {},
      layoutAsync: async (ids) => Object.fromEntries(ids.map((id) => [id, { x: 8, y: 8, width: 200, height: 300, borderWidth: 200, borderHeight: 300 }])),
      canvas: () => ({ getContext: () => context }),
      show() { visible = true; },
      hide() { visible = false; hides++; },
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame: (run) => frames.push(run),
    };
    const popup = createPopup({ cloak: () => {} });
    popup.attach(window);
    /** Opened above the bar at tile \`x\`, and drawn there whole. */
    const open = (x = 500) => {
      popup.anchor(x);
      popup.place({ x: x - 100, y: 1000 - 8 - 200, width: 200, height: 200 }, 1);
      popup.show();
      tick(40);
    };
    const now = () => ({ visible, hides, shown: popup.visible, dropped: popup.dropped });`;

test("in the drop, a popup let go goes back into the bar: the pointer and the keyboard go at once, the window at the end", () => {
  const got = run<Record<string, { visible: boolean; hides: number; shown: boolean; dropped: boolean; calls?: string[]; done?: boolean }>>(`${setup("drop")}
    open();
    const opened = now();
    // It took the keyboard (a menu does): it goes back to the app in front before.
    front = HWND;
    let done = false;
    popup.leave(() => (done = true));
    const leaving = { ...now(), calls: [...calls], done };
    tick(2);
    const going = { ...now(), done };
    tick(40);
    console.log(JSON.stringify({ opened, leaving, going, gone: { ...now(), done } }));`);
  expect(got.opened).toEqual({ visible: true, hides: 0, shown: true, dropped: true });
  expect(got.leaving).toMatchObject({ visible: true, hides: 0, done: false });
  expect(got.leaving!.calls).toEqual(["solid", "through", "activate 777"]);
  expect(got.going).toMatchObject({ visible: true, hides: 0, done: false });
  expect(got.gone).toMatchObject({ visible: false, hides: 1, shown: false, done: true });
});

test("in the drop, one opened again as it goes back goes on from there; one placed elsewhere goes at once and opens there anew", () => {
  const got = run<Record<string, { visible: boolean; hides: number; shown: boolean; calls?: string[] }>>(`${setup("drop")}
    open();
    popup.leave();
    tick(3);
    calls.length = 0;
    open();
    const again = { ...now(), calls: [...calls] };
    popup.leave();
    tick(3);
    calls.length = 0;
    // Another tile: the window goes there, and the drop is born there.
    popup.anchor(1200);
    const cut = now();
    popup.place({ x: 1100, y: 1000 - 8 - 200, width: 200, height: 200 }, 1);
    popup.show();
    tick(40);
    console.log(JSON.stringify({ again, cut, elsewhere: { ...now(), calls: [...calls] } }));`);
  expect(got.again).toMatchObject({ visible: true, hides: 0, shown: true });
  // The pointer comes back to it at once; it stays layered until it hides.
  expect(got.again!.calls).toEqual(["solid-layered"]);
  expect(got.cut).toMatchObject({ visible: false, hides: 1, shown: false });
  expect(got.elsewhere).toMatchObject({ visible: true, hides: 1, shown: true });
  expect(got.elsewhere!.calls).toEqual(["solid"]);
});

test("in the rise, a popup let go hides at once, as ever", () => {
  const got = run<Record<string, { visible: boolean; hides: number; shown: boolean; dropped: boolean; calls?: string[]; done?: boolean }>>(`${setup("rise")}
    open();
    front = HWND;
    let done = false;
    calls.length = 0;
    popup.leave(() => (done = true));
    console.log(JSON.stringify({ left: { ...now(), calls: [...calls], done } }));`);
  expect(got.left).toEqual({ visible: false, hides: 1, shown: false, dropped: false, calls: [], done: true });
});

test("while its content fades in and out, the surface shows as the silhouette's body: one outline, smooth and elastic", () => {
  const got = run<Record<string, { frames: number; worst: number }>>(`${setup("drop")}
    const { MARGIN } = await import("./src/menu/popup.ts");
    // The silhouette's outline as last stroked: its subpaths' points, window px.
    let path = [];
    let stroked = null;
    const record = new Proxy({ width: 1, height: 1 }, {
      get: (target, key) => {
        if (key in target) return target[key];
        if (key === "createLinearGradient") return () => ({ addColorStop() {} });
        if (key === "resize") return (w, h) => ((target.width = w), (target.height = h));
        if (key === "beginPath") return () => (path = []);
        if (key === "moveTo") return (x, y) => path.push([[x, y]]);
        if (key === "lineTo") return (x, y) => path.at(-1).push([x, y]);
        // Points along the curve, not its handles.
        if (key === "bezierCurveTo")
          return (...v) => {
            const sub = path.at(-1);
            const [x0, y0] = sub.at(-1);
            for (let i = 1; i <= 8; i++) {
              const t = i / 8;
              const u = 1 - t;
              sub.push([u * u * u * x0 + 3 * u * u * t * v[0] + 3 * u * t * t * v[2] + t * t * t * v[4], u * u * u * y0 + 3 * u * u * t * v[1] + 3 * u * t * t * v[3] + t * t * t * v[5]]);
            }
          };
        if (key === "stroke") return () => (stroked = path);
        return () => {};
      },
    });
    window.canvas = () => ({ getContext: () => record });
    const SIZE = 200;
    const got = {};
    /** How far the surface as shown (its box at rest, transformed about its middle) is from the body's box, px; null unless both show. */
    const apart = () => {
      const s = popup.surface();
      const content = s.opacity.value;
      if (!(content > 0 && content < 1) || !stroked) return null;
      const t = s.transform?.value ?? {};
      const sx = t.scaleX ?? t.scale ?? 1;
      const sy = t.scaleY ?? t.scale ?? 1;
      // The surface lies past the margin and the room its window reaches past it (the body's lift, away from the bar).
      const reach = popup.reach();
      const cx = MARGIN + reach.left + SIZE / 2 + (t.x ?? 0);
      const cy = MARGIN + reach.top + SIZE / 2 + (t.y ?? 0);
      // The body: the outline off the bar (8 px past the surface's near edge); its sides in its far half,
      // its near edge away from its neck (at its tile, its middle), there or past it, where the neck's
      // flanks hang from it.
      const off = stroked.flat().filter((p) => p[1] < MARGIN + reach.top + SIZE + 8 - 0.5);
      const sides = off.filter((p) => p[1] < cy).map((p) => p[0]);
      const near = off.filter((p) => Math.abs(p[0] - cx) > SIZE / 4).map((p) => p[1]);
      return Math.max(
        Math.abs(cx - (SIZE / 2) * sx - Math.min(...sides)),
        Math.abs(cx + (SIZE / 2) * sx - Math.max(...sides)),
        Math.abs(cy - (SIZE / 2) * sy - Math.min(...off.map((p) => p[1]))),
        Math.max(0, cy + (SIZE / 2) * sy - Math.max(...near)),
      );
    };
    const watch = (name) => {
      const seen = { frames: 0, worst: 0 };
      for (let i = 0; i < 60; i++) {
        tick(1);
        const d = apart();
        if (d === null) continue;
        seen.frames++;
        seen.worst = Math.max(seen.worst, d);
      }
      got[name] = seen;
    };
    for (const animation of ["smooth", "elastic"]) {
      config.panels = { "@look": { opening: "drop", animation } };
      stroked = null;
      popup.anchor(500);
      popup.place({ x: 400, y: 1000 - 8 - SIZE, width: SIZE, height: SIZE }, 1);
      popup.show();
      watch(animation + " opening");
      popup.leave();
      watch(animation + " closing");
    }
    console.log(JSON.stringify(got));`);
  for (const [name, seen] of Object.entries(got)) {
    expect({ name, fades: seen.frames >= 2 }).toEqual({ name, fades: true });
    expect({ name, apart: Math.max(0.5, Math.round(seen.worst * 10) / 10) }).toEqual({ name, apart: 0.5 });
  }
});

test("an opening that does not drop tells its content is whole, after a drop went back into the bar", () => {
  const got = run<Record<string, number | undefined>>(`${setup("drop")}
    const contents = [];
    const p = createPopup({ cloak: () => {}, content: (v) => contents.push(v) });
    p.attach(window);
    const cycle = (y = 1000 - 8 - 200) => {
      contents.length = 0;
      p.anchor(500);
      p.place({ x: 400, y, width: 200, height: 200 }, 1);
      p.show();
      tick(40);
      const opened = contents.at(-1);
      p.leave();
      tick(40);
      return { opened, closed: contents.at(-1) };
    };
    const dropped = cycle();
    config.panels = { "@look": { opening: "rise", animation: "smooth" } };
    const rise = cycle();
    config.panels = { "@look": { opening: "drop", animation: "smooth" } };
    cycle();
    const away = cycle(300);
    config.panels = { "@look": { opening: "drop", animation: "none" } };
    cycle();
    const still = cycle();
    console.log(JSON.stringify({ dropped: dropped.closed, rise: rise.opened, away: away.opened, still: still.opened }));`);
  expect(got).toEqual({ dropped: 0, rise: 1, away: 1, still: 1 });
});

test("where a drop's content shows is told as the surface shows, and that it lies at rest once it does", () => {
  const got = run<{ worst: number; most: number; frames: number; rest: boolean }>(`${setup("drop")}
    let told = null;
    const p = createPopup({ cloak: () => {}, content: (v, moved) => (told = { v, moved }) });
    p.attach(window);
    p.anchor(500);
    p.place({ x: 400, y: 1000 - 8 - 200, width: 200, height: 200 }, 1);
    p.show();
    const got = { worst: 0, most: 0, frames: 0, rest: false };
    for (let i = 0; i < 60; i++) {
      tick(1);
      if (!told?.moved) continue;
      const { from, to } = told.moved;
      const t = p.surface().transform.value;
      got.frames++;
      got.most = Math.max(got.most, Math.abs(t.y));
      got.worst = Math.max(got.worst, Math.abs(to.x + to.width / 2 - from.x - from.width / 2 - t.x), Math.abs(to.y + to.height / 2 - from.y - from.height / 2 - t.y), Math.abs(to.width - from.width * t.scaleX), Math.abs(to.height - from.height * t.scaleY));
    }
    got.rest = told.v === 1 && told.moved === null;
    console.log(JSON.stringify(got));`);
  expect(got.frames).toBeGreaterThan(5);
  expect(got.most).toBeGreaterThan(10);
  expect(got.worst).toBeLessThan(0.01);
  expect(got.rest).toBe(true);
});

test("a popup moved while open reads the bar for its close where it is", () => {
  const got = run<{ left: number; right: number }[]>(`${setup("drop")}
    const reads = [];
    const read = dropScreen.read;
    dropScreen.read = (rect) => (reads.push(rect), read(rect));
    open(500);
    // Across the icons to another tile, as a tip or a preview changing app goes.
    popup.anchor(900);
    popup.place({ x: 800, y: 1000 - 8 - 200, width: 200, height: 200 }, 1);
    tick(2);
    reads.length = 0;
    popup.leave();
    console.log(JSON.stringify(reads.map((r) => ({ left: r.left, right: r.right }))));
    popup.hide();`);
  expect(got).toEqual([{ left: 800 - 8, right: 1000 + 8 }]);
});

test("a dock menu going back into the bar goes at once for another tile's menu: it never shows the next one's items", () => {
  const got = run<Record<string, { visible: boolean; hides: number }>>(`${setup("drop")}
    const { showDockMenu, closeDockMenu, initDockMenu } = await import("./src/menu/dock-menu.tsx");
    Object.assign(window, { onFocusChange() {}, activate() {}, flush() {} });
    DockWindow.placePopup = (w, h, gap, area, centre) => ({ x: Math.round(centre - w / 2), y: 1000 - 8 - h });
    await initDockMenu({ openWindow: () => window });
    const spec = (id) => ({ id, title: id, sections: [[{ label: id + " item", onSelect() {} }]] });
    const settle = async () => {
      for (let i = 0; i < 6; i++) (await Bun.sleep(1), tick(1));
      tick(40);
    };
    const out = {};
    showDockMenu(spec("a"), { at: { x: 500, y: 1020 } });
    await settle();
    out.opened = now();
    // A right click on another tile: the open one loses the focus first, then the other one opens.
    closeDockMenu();
    tick(2);
    out.goingBack = now();
    showDockMenu(spec("b"), { at: { x: 1200, y: 1020 } });
    out.next = now();
    await settle();
    out.nextOpen = now();
    // Its own tile again while it goes back: it comes back from where it shows.
    closeDockMenu();
    tick(2);
    const before = now().hides;
    showDockMenu(spec("b"), { at: { x: 1200, y: 1020 } });
    out.same = { ...now(), hides: now().hides - before };
    console.log(JSON.stringify(out));`);
  expect(got.opened).toMatchObject({ visible: true, hides: 0 });
  expect(got.goingBack).toMatchObject({ visible: true, hides: 0 });
  expect(got.next).toMatchObject({ visible: false, hides: 1 });
  expect(got.nextOpen).toMatchObject({ visible: true, hides: 1 });
  expect(got.same).toMatchObject({ visible: true, hides: 0 });
});

test("a window preview's live thumbnails lie on their cards on every edge, dropped or not, and opened again on another app", () => {
  const got = run<Record<string, { dx: number; dy: number } | null>>(`
    import { mock } from "bun:test";
    import { dlopen } from "bun:ffi";
    import * as win32 from "./src/native/win32.ts";
    import * as dockWindow from "./src/native/dock-window.ts";
    import * as core from "@tarve/core";
    const realWin32 = { ...win32 };
    mock.module("./src/native/win32.ts", () => ({
      ...realWin32,
      askPaint: () => {},
      setClickThrough: () => {},
      setWindowShape: () => {},
      setNoActivate: () => {},
      foregroundWindow: () => null,
      cursorPos: () => cursor,
      windowRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
      visibleFrame: () => ({ left: 0, top: 0, right: 800, bottom: 600 }),
      clientRectInWindow: () => null,
    }));
    mock.module("./src/native/dock-window.ts", () => ({ ...dockWindow, cloak: () => {} }));
    // The thumbnails DWM would draw: where each was last put in the preview's window.
    const rects = new Map();
    mock.module("@tarve/core", () => ({
      ...core,
      setWindowPeek: () => {},
      peekWindow: () => {},
      windowThumbnail: (dest, source) => ({ sourceSize: { width: 800, height: 600 }, update: (o) => o.rect && rects.set(Number(source), o.rect), dispose() {} }),
    }));
    const { config } = await import("./src/config.ts");
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { desktop } = await import("./src/services/windows.ts");
    const { GLASS_BAR } = await import("./src/glass/state.ts");
    const { dropScreen } = await import("./src/menu/drop.tsx");
    const { hoverApp, hidePreview, initWindowPreview } = await import("./src/menu/window-preview.tsx");
    const { DockWindow } = dockWindow;
    const user32 = dlopen("user32.dll", { GetDesktopWindow: { args: [], returns: "ptr" }, GetShellWindow: { args: [], returns: "ptr" } }).symbols;
    // Two apps of a window each that exists: the desktop's and the shell's.
    const A = Number(user32.GetDesktopWindow());
    const B = Number(user32.GetShellWindow());
    desktop.apps = [
      { key: "a", name: "A", exe: "", recent: [], windows: [{ hwnd: A, title: "A", minimized: false }] },
      { key: "b", name: "B", exe: "", recent: [], windows: [{ hwnd: B, title: "B", minimized: false }] },
    ];
    Object.assign(config, { hoverPreview: true, previewDelay: 0 });
    dropScreen.read = async (rect) => ({ width: rect.right - rect.left, height: rect.bottom - rect.top, data: new Uint8ClampedArray((rect.right - rect.left) * (rect.bottom - rect.top) * 4).fill(40) });
    const BARS = { bottom: { x: 0, y: 1032, width: 1920, height: 48 }, top: { x: 0, y: 0, width: 1920, height: 48 }, left: { x: 0, y: 0, width: 48, height: 1080 }, right: { x: 1872, y: 0, width: 48, height: 1080 } };
    const TILES = { "app:a": 500, "app:b": 900 };
    let edge = "bottom";
    let cursor = { x: 500, y: 1050 };
    /** The preview's surface, as placed: where its window's content lies on the screen. */
    let box = null;
    DockWindow.nodeScreenRect = (id) => (id === GLASS_BAR ? BARS[edge] : null);
    DockWindow.nodeCenterAsync = async (id) => TILES[id] ?? null;
    DockWindow.placePopup = (w, h, gap, area, at) => {
      const bar = BARS[edge];
      const c = Math.round(at - (edge === "left" || edge === "right" ? h : w) / 2);
      box =
        edge === "bottom" ? { x: c, y: bar.y - 8 - h }
        : edge === "top" ? { x: c, y: bar.y + bar.height + 8 }
        : edge === "left" ? { x: bar.x + bar.width + 8, y: c }
        : { x: bar.x - 8 - w, y: c };
      return box;
    };
    let frames = [];
    let bounds = null;
    const tick = (n) => {
      for (let i = 0; i < n; i++) for (const run of frames.splice(0)) run(i * 16);
    };
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => 4242,
      onEvent() {},
      onFocusChange() {},
      onScreensChange() {},
      screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }], cursor }),
      update() {},
      flush() {},
      layoutAsync: async () => ({}),
      canvas: () => ({ getContext: () => new Proxy({ width: 1, height: 1 }, { get: (t, k) => (k in t ? t[k] : k === "createLinearGradient" ? () => ({ addColorStop() {} }) : k === "resize" ? (w, h) => ((t.width = w), (t.height = h)) : () => {}) }) }),
      show() {},
      hide() {},
      activate() {},
      setBounds: (b) => (bounds = b),
      setOpacity() {},
      requestAnimationFrame: (run) => frames.push(run),
    };
    await initWindowPreview({ openWindow: () => window });
    const settle = async () => {
      for (let i = 0; i < 8; i++) (await Bun.sleep(5), tick(1));
      tick(40);
    };
    /** Where the thumbnail of window \`hwnd\` lies on the screen, from its surface's corner. */
    const offset = (hwnd) => {
      const r = rects.get(hwnd);
      return r && bounds && box ? { dx: bounds.x + r.x - box.x, dy: bounds.y + r.y - box.y } : null;
    };
    const out = {};
    for (const opening of ["rise", "drop"])
      for (const e of ["bottom", "top", "left", "right"]) {
        edge = e;
        taskbarPrefs.edge = e;
        config.panels = { "@look": { opening, animation: "smooth" } };
        hoverApp("a", true);
        await settle();
        out[opening + " " + e + " a"] = offset(A);
        // Over to the other app while it shows.
        hoverApp("a", false);
        hoverApp("b", true);
        await settle();
        out[opening + " " + e + " a to b"] = offset(B);
        hoverApp("b", false);
        hidePreview(true);
        tick(40);
        // Opened again, on the other app.
        hoverApp("a", true);
        await settle();
        out[opening + " " + e + " again"] = offset(A);
        hoverApp("a", false);
        hidePreview(true);
        tick(40);
      }
    // As it drops open, its cards lifted off their place: the thumbnail goes with them.
    edge = taskbarPrefs.edge = "bottom";
    config.panels = { "@look": { opening: "drop", animation: "smooth" } };
    hoverApp("a", true);
    let lifted = Infinity;
    for (let i = 0; i < 80; i++) {
      await Bun.sleep(1);
      for (const run of frames.splice(0)) run(i * 16);
      const at = offset(A);
      if (at) lifted = Math.min(lifted, at.dy);
    }
    out.lifted = { dx: offset(A).dx, dy: lifted };
    console.log(JSON.stringify(out));
    process.exit(0);`);
  const first = got["rise bottom a"] ?? null;
  expect(first).not.toBeNull();
  const { lifted, ...resting } = got;
  expect(lifted!.dy).toBeLessThan(first!.dy - 10);
  for (const [name, at] of Object.entries(resting)) expect({ name, at }).toEqual({ name, at: first });
}, 30_000);

test("a dock popup tells whether it will drop where it would be placed: beside the bar, not away from it", () => {
  const got = run<Record<string, boolean>>(`${setup("drop")}
    const at = { y: 1000 - 8 - 300 };
    const make = () => {
      const p = createDockPopup("drop-test", { extent: () => 300, at: () => ({ x: 400, y: at.y }) });
      p.attach(window);
      return p;
    };
    const p = make();
    await p.locate(() => true);
    p.expect(200);
    const beside = p.drops();
    at.y = 200;
    const away = p.drops();
    config.panels = { "@look": { opening: "rise", animation: "smooth" } };
    at.y = 1000 - 8 - 300;
    const rise = p.drops();
    console.log(JSON.stringify({ beside, away, rise }));`);
  expect(got).toEqual({ beside: true, away: false, rise: false });
});
