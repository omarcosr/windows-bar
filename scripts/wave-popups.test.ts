import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the bar's popups rest with its wavy edge (menu/dock-popup.ts wavePast): max(8, the crest's
 * height + 4) logical px from the bar's straight edge, on every edge and at any scale, their room
 * following it; with the straight edge where they always were. On a fake window, in a process of its own.
 */

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-wave-popups-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    const out = new TextDecoder().decode(result.stdout);
    if (!out.trim()) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out.trim().split("\n").at(-1)!) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

/**
 * A dock popup of 200 x 300 logical px on a 1920 x 1080 screen at `scale`, the bar full on its edge
 * (no dock window: placePopup's fallback, 56 px thick), its body as nodeScreenRect tells; `measure`
 * opens one and tells where its surface lies against the bar's body and the crest's top, physical px.
 */
const setup = `
    import { mock } from "bun:test";
    import * as win32 from "./src/native/win32.ts";
    const real = { ...win32 };
    mock.module("./src/native/win32.ts", () => ({
      ...real,
      askPaint: () => {},
      setClickThrough: () => {},
      foregroundWindow: () => null,
      activateWindow: () => {},
      setWindowShape: () => {},
      setNoActivate: () => {},
      windowRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
    }));
    const { config, waveBar, waveHeight } = await import("./src/config.ts");
    const { taskbarPrefs } = await import("./src/services/taskbar-prefs.ts");
    const { DockWindow } = await import("./src/native/dock-window.ts");
    const { GLASS_BAR } = await import("./src/glass/state.ts");
    const { windowOverlapPx } = await import("./src/theme.ts");
    const { createDockPopup, wavePast } = await import("./src/menu/dock-popup.ts");
    const { barBeside, dropScreen } = await import("./src/menu/drop.tsx");
    dropScreen.read = async () => null;
    const SCREEN = { width: 1920, height: 1080 };
    const THICK = 56;
    let scale = 1;
    DockWindow.scale = () => scale;
    Object.assign(config, { mode: "full", material: "light", reserveSpace: true, fullFollowsApp: true, autoHide: false });
    config.panels = { "@look": { opening: "drop", animation: "elastic" } };
    /** The dock's window (placePopup's fallback: THICK px at the edge, unscaled) and the bar's body in it, physical px. */
    const dock = () => {
      const edge = taskbarPrefs.edge;
      const w = edge === "bottom" ? { x: 0, y: SCREEN.height * scale - THICK, width: SCREEN.width * scale, height: THICK }
        : edge === "top" ? { x: 0, y: 0, width: SCREEN.width * scale, height: THICK }
        : edge === "left" ? { x: 0, y: 0, width: THICK, height: SCREEN.height * scale }
        : { x: SCREEN.width * scale - THICK, y: 0, width: THICK, height: SCREEN.height * scale };
      const over = Math.round(windowOverlapPx() * scale);
      return { window: w, body: edge === "bottom" ? { ...w, y: w.y + over, height: w.height - over } : w };
    };
    DockWindow.nodeScreenRect = (id) => (id === GLASS_BAR ? dock().body : null);
    const fake = (size) => ({
      ready: Promise.resolve(),
      nativeHandle: () => 4242,
      onEvent: () => () => {},
      screens: async () => {
        const s = { x: 0, y: 0, width: SCREEN.width * scale, height: SCREEN.height * scale };
        return { screens: [{ ...s, scale, primary: true, workArea: s }], cursor: { x: 900 * scale, y: 900 * scale } };
      },
      update() {},
      layoutAsync: async (ids) => Object.fromEntries(ids.map((id) => [id, { x: 8, y: 8, width: size.width, height: size.height, borderWidth: size.width, borderHeight: size.height }])),
      canvas: () => ({ getContext: () => { throw new Error("no canvas"); } }),
      show() {},
      hide() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame: () => {},
    });
    /** A popup opened and placed: its surface's gap to the bar's body (physical px), and the gap the wave asks for, its room, whether it drops. */
    const measure = async (size = { width: 200, height: 300 }) => {
      const p = createDockPopup("wave-test", { center: () => 900 * scale });
      p.attach(fake(size));
      await p.locate(() => true);
      await p.measure(() => true);
      p.show();
      const b = p.bounds;
      const { body } = dock();
      const edge = taskbarPrefs.edge;
      const near = edge === "bottom" ? body.y - (b.y + b.height) : edge === "top" ? b.y - (body.y + body.height) : edge === "left" ? b.x - (body.x + body.width) : body.x - (b.x + b.width);
      const wanted = waveBar() ? Math.ceil(Math.max(8, waveHeight() + 4) * scale) : null;
      const result = { bounds: b, near, wanted, over: edge === "bottom" ? Math.round(windowOverlapPx() * scale) : 0, room: p.room(), drops: p.drops(), past: wavePast() };
      p.hide();
      return result;
    };`;

type Placed = { bounds: { x: number; y: number; width: number; height: number }; near: number; wanted: number | null; over: number; room: number; drops: boolean; past: number };

test("with the wave, what the bar opens rests max(8, height + 4) px from its straight edge, on every edge, at each of its heights (8, 12 and 18 px), at 100, 125 and 150 %", () => {
  const got = run<Record<string, Placed>>(`${setup}
    const all = {};
    for (const edge of ["bottom", "top", "left", "right"])
      for (const s of [1, 1.25, 1.5])
        for (const height of [8, 12, 18]) {
          taskbarPrefs.edge = edge;
          scale = s;
          config.barEdge = "wave";
          config.waveHeight = height;
          all[edge + "-" + s + "-" + height] = await measure();
        }
    console.log(JSON.stringify(all));`);
  for (const [name, placed] of Object.entries(got)) {
    const [, s, height] = name.split("-").map(Number) as [number, number, number];
    expect(placed.wanted, name).toBe(Math.ceil(Math.max(8, height + 4) * s));
    // Physical px, rounded up: never closer. Without a dock window placePopup lays a popup out as beside a bottom bar: on the other edges the gap it is given tells.
    if (name.startsWith("bottom")) {
      expect(placed.near, name).toBe(Math.max(placed.wanted!, Math.round(8 * s) + placed.over));
      // Still beside the bar: it drops out of it.
      expect(placed.drops, name).toBe(true);
    } else expect(placed.past, name).toBe(Math.max(0, placed.wanted! - Math.round(8 * s)));
  }
  // Not far from the bar at rest: 16 px at 12 px high.
  expect(got["bottom-1-12"]!.near).toBe(16);
});

test("the crest, its overshoot and the app's colour it stands on included, stays 4 px clear of what the bar opens: every edge, 100–225 %, each of its heights, full and floating; at 12 px it rests 16–19 px from where the crest stands", () => {
  type Clear = { name: string; s: number; near: number; crest: number };
  const got = run<{ clear: Clear[]; rest: Record<string, number> }>(`${setup}
    const { Wave } = await import("./src/dock/wave.ts");
    const { waveCrest } = await import("./src/widgets/magnify.ts");
    const { barOverlapPx } = await import("./src/theme.ts");
    const { followsAppColor, glassBar } = await import("./src/config.ts");
    const { setDockScale } = await import("./src/native/shell-icon.ts");
    /** The most the bar's crest rises, stepped at 240 Hz as its window steps it, overshoot included (logical px). */
    const crestTop = () => {
      const wave = new Wave({ height: waveHeight(), ...waveCrest(), still: false });
      const span = { start: 0, length: 4000, corner: 0 };
      wave.pointer(2000);
      let top = 0;
      for (let i = 0; i < 720; i++) {
        wave.step(1 / 240);
        top = Math.max(top, wave.heightAt(2000, span));
      }
      return top;
    };
    /** Physical px from the bar's body to the popup's surface, and to the crest's top: the full bar painted in the app's colour paints over the app above it, and the crest stands on that. */
    const clearOf = async (s) => {
      const edge = taskbarPrefs.edge;
      // As main.tsx tells the dock's scale: the strip's overlap is whole px at it.
      scale = s;
      setDockScale(s);
      const near = edge === "bottom" ? (await measure()).near : Math.round(8 * s) + wavePast();
      const over = edge === "bottom" && config.mode === "full" && followsAppColor() && !glassBar() ? Math.round(barOverlapPx() * s) : 0;
      return { near, over, crest: over + crestTop() * s };
    };
    const looks = { painted: { mode: "full", material: "default" }, glass: { mode: "full", material: "light" }, floating: { mode: "floating", material: "default" } };
    const clear = [];
    // The most elastic crest overshoots the most.
    Object.assign(config, { motion: "elastic", elasticity: 100, barEdge: "wave" });
    for (const [look, set] of Object.entries(looks))
      for (const edge of ["bottom", "top", "left", "right"])
        for (const s of [1, 1.25, 1.5, 1.75, 2, 2.25])
          for (const height of [8, 12, 18]) {
            Object.assign(config, set, { waveHeight: height });
            taskbarPrefs.edge = edge;
            const { near, crest } = await clearOf(s);
            clear.push({ name: [look, edge, s, height].join("-"), s, near, crest });
          }
    const rest = {};
    taskbarPrefs.edge = "bottom";
    for (const motion of ["smooth", "elastic"])
      for (const [look, set] of Object.entries(looks)) {
        Object.assign(config, set, { motion, elasticity: 60, waveHeight: 12 });
        const { near, over } = await clearOf(1);
        rest[look + "-" + motion] = near - over;
      }
    console.log(JSON.stringify({ clear, rest }));`);
  expect(got.clear.length).toBe(3 * 4 * 6 * 3);
  for (const { name, s, near, crest } of got.clear) expect(near - crest, name).toBeGreaterThanOrEqual(4 * s - 1e-6);
  for (const [name, near] of Object.entries(got.rest)) {
    expect(near, name).toBeGreaterThanOrEqual(16);
    expect(near, name).toBeLessThanOrEqual(19);
  }
});

test("with the straight edge a popup lies where it always did", () => {
  const got = run<Record<string, Placed & { expected: { x: number; y: number } }>>(`${setup}
    const all = {};
    for (const mode of ["full", "floating"])
      for (const s of [1, 1.25, 1.5]) {
        taskbarPrefs.edge = "bottom";
        scale = s;
        config.mode = mode;
        config.barEdge = "straight";
        config.waveHeight = 18;
        const placed = await measure();
        // placePopup as it was: GAP from the dock's window, centred on the tile.
        const gap = Math.round(8 * s);
        const { window: w } = dock();
        const width = Math.ceil(200 * s);
        const height = Math.ceil(300 * s);
        const x = Math.max(gap, Math.min(Math.round(900 * s - width / 2), SCREEN.width * s - width - gap));
        all[mode + "-" + s] = { ...placed, expected: { x, y: w.y - gap - height } };
      }
    console.log(JSON.stringify(all));`);
  for (const [name, placed] of Object.entries(got)) {
    expect(placed.past, name).toBe(0);
    expect({ x: placed.bounds.x, y: placed.bounds.y }, name).toEqual(placed.expected);
  }
});

test("a floating bar with the wave keeps its popups clear of the crest too", () => {
  const got = run<Placed>(`${setup}
    taskbarPrefs.edge = "bottom";
    scale = 1;
    config.mode = "floating";
    config.reserveSpace = false;
    config.barEdge = "wave";
    config.waveHeight = 12;
    console.log(JSON.stringify(await measure()));`);
  expect(got.past).toBe(8);
  expect(got.near).toBe(16);
});

test("the room for a tall panel ends 8 px under the screen's top as ever, the wave's crest taken off at the bar", () => {
  const got = run<Record<string, Placed>>(`${setup}
    const all = {};
    for (const edge of ["bottom", "top", "left"])
      for (const wave of ["straight", "wave"]) {
        taskbarPrefs.edge = edge;
        scale = 1.5;
        config.barEdge = wave;
        config.waveHeight = 18;
        all[edge + "-" + wave] = await measure();
      }
    console.log(JSON.stringify(all));`);
  for (const edge of ["bottom", "top"]) {
    const straight = got[`${edge}-straight`]!;
    const wave = got[`${edge}-wave`]!;
    expect(wave.past).toBeGreaterThan(0);
    // Logical px, each rounded down.
    expect(straight.room - wave.room).toBeGreaterThanOrEqual(Math.floor(wave.past / 1.5));
    expect(straight.room - wave.room).toBeLessThanOrEqual(Math.ceil(wave.past / 1.5));
  }
  // Beside a side bar a panel has the screen's height, wave or not.
  expect(got["left-wave"]!.room).toBe(got["left-straight"]!.room);
});

test("turning the wave on or off, or changing its height, places the next opening right, also while one is open", () => {
  const got = run<Record<string, Placed>>(`${setup}
    taskbarPrefs.edge = "bottom";
    scale = 1;
    const all = {};
    config.barEdge = "straight";
    const open = createDockPopup("wave-open", { center: () => 400 });
    open.attach(fake({ width: 200, height: 300 }));
    await open.locate(() => true);
    await open.measure(() => true);
    open.show();
    const before = { ...open.bounds };
    all.straight = await measure();
    config.barEdge = "wave";
    config.waveHeight = 12;
    all.on = await measure();
    config.waveHeight = 18;
    all.higher = await measure();
    config.barEdge = "straight";
    all.off = await measure();
    // The one open meanwhile stays where it opened; opened again, it goes where the wave is now.
    config.barEdge = "wave";
    all.stayed = { bounds: { ...open.bounds } };
    open.hide();
    await open.locate(() => true);
    await open.measure(() => true);
    open.show();
    all.reopened = { bounds: { ...open.bounds } };
    all.before = { bounds: before };
    console.log(JSON.stringify(all));`);
  expect(got.on!.near).toBe(16);
  expect(got.higher!.near).toBe(22);
  expect(got.higher!.near).toBeGreaterThan(got.on!.near);
  expect(got.off!.bounds).toEqual(got.straight!.bounds);
  expect(got.stayed!.bounds).toEqual(got.before!.bounds);
  expect(got.reopened!.bounds.y).toBe(got.before!.bounds.y - got.higher!.past);
});

test("a hover popup's moment after the pointer left comes once more while the pointer is still on its way to it", async () => {
  const { leaveAfter } = await import("../src/menu/dock-popup");
  const run = (stays: () => boolean, onWay: () => boolean) =>
    new Promise<{ ended: number; checks: number }>((done) => {
      const start = performance.now();
      let checks = 0;
      leaveAfter(
        30,
        () => (checks++, stays()),
        onWay,
        () => done({ ended: performance.now() - start, checks }),
        () => {},
      );
      setTimeout(() => done({ ended: -1, checks }), 200);
    });
  // Off its way: after one moment.
  const away = await run(() => false, () => false);
  expect(away.ended).toBeGreaterThanOrEqual(29);
  expect(away.ended).toBeLessThan(60);
  // On its way: after two, never more.
  const way = await run(() => false, () => true);
  expect(way.ended).toBeGreaterThanOrEqual(59);
  expect(way.ended).toBeLessThan(120);
  expect(way.checks).toBe(2);
  // On the tile or the popup again: it stays.
  expect((await run(() => true, () => true)).ended).toBe(-1);
});
