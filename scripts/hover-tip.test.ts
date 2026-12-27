import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-tip-"));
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

type Bounds = { x: number; y: number; width: number; height: number } | null;

/** The tip on a fake window drawn as Tarve draws it; `shown(n)` waits for the n-th show. */
const setup = `
    import { mock } from "bun:test";
    import * as win32 from "./src/native/win32.ts";
    import * as tarve from "@tarve/core";
    const real = { ...win32 };
    const core = { ...tarve };
    // A button held while the suite runs would put the tip away.
    mock.module("./src/native/win32.ts", () => ({ ...real, mouseButtonDown: () => false }));
    // As in Tarve, a store write is drawn two microtasks later: the store's change listener, then the queued render.
    const written = () => queueMicrotask(update);
    mock.module("@tarve/core", () => ({
      ...core,
      store: (value) =>
        new Proxy(core.store(value), {
          set(target, key, next) {
            target[key] = next;
            written();
            return true;
          },
        }),
    }));
    const { hideTip, holdTip, hoverTip, hoverTipAt, initHoverTip } = await import("./src/menu/hover-tip.tsx");

    let view;
    let visible = false;
    let bounds = null;
    let shows = 0;
    let atShow = null;
    /** The tip's size as last drawn: what a layout answers, whatever the store holds since. */
    let drawn = { width: 0, height: 0 };
    let queued = false;
    const handlerIn = (node) => {
      if (Array.isArray(node)) return node.map(handlerIn).find(Boolean);
      if (!node || typeof node !== "object") return undefined;
      return node.props?.onSize ?? handlerIn(node.props?.children);
    };
    const textIn = (node) =>
      Array.isArray(node) ? node.flatMap(textIn) : typeof node === "string" ? [node] : node && typeof node === "object" ? textIn(node.props?.children) : [];
    const sized = () => setTimeout(() => handlerIn(view())?.({ ...drawn, borderBox: { ...drawn } }), 5);
    function render() {
      queued = false;
      const lines = textIn(view());
      const next = { width: 22 + 7 * Math.max(0, ...lines.map((l) => l.length)), height: 15 + 17 * lines.length };
      const resized = next.width !== drawn.width || next.height !== drawn.height;
      drawn = next;
      // A hidden window is not laid out until it shows (docs/tarve-gaps.md).
      if (visible && resized) sized();
    }
    function update() {
      if (queued) return;
      queued = true;
      queueMicrotask(() => queued && render());
    }
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent: () => () => {},
      screens: async () => ({
        screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1.5, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1020 } }],
        cursor: { x: 900, y: 1060 },
      }),
      update,
      flush: () => queued && render(),
      // Renders a queued update, then answers with what is drawn.
      layoutAsync(ids) {
        if (queued) render();
        const box = { x: 8, y: 8, ...drawn, borderWidth: drawn.width, borderHeight: drawn.height };
        return new Promise((resolve) => setTimeout(() => resolve(Object.fromEntries(ids.map((id) => [id, box]))), 2));
      },
      show() {
        shows++;
        atShow = bounds && { ...bounds };
        if (!visible) sized();
        visible = true;
      },
      hide() {
        visible = false;
      },
      setBounds({ x, y, width, height }) {
        bounds = { x, y, width, height };
      },
      setOpacity() {},
      requestAnimationFrame() {},
    };
    await initHoverTip({ openWindow: (component) => ((view = component), render(), window) });

    const shown = async (count) => {
      const end = Date.now() + 3000;
      while (shows < count) {
        if (Date.now() > end) throw new Error("the tip never showed");
        await new Promise((r) => setTimeout(r, 5));
      }
      await new Promise((r) => setTimeout(r, 60));
      return { atShow, settled: bounds && { ...bounds } };
    };`;

test("a tip appears where and at the size it keeps once its text is laid out, also after a tip of another size", () => {
  const tips = run<{ atShow: Bounds; settled: Bounds }[]>(`${setup}
    const tips = [];
    hoverTip("clock", () => ["12:00"], true);
    tips.push(await shown(1));
    hideTip();
    hoverTip("volume", () => ["Speakers: 40%", "Realtek(R) Audio"], true);
    tips.push(await shown(2));
    console.log(JSON.stringify(tips));
    process.exit(0);`);
  expect(tips[1]!.settled!.width).toBeGreaterThan(tips[0]!.settled!.width);
  for (const tip of tips) expect(tip.atShow).toEqual(tip.settled);
}, 30_000);

test("no tip over the tile's open panel, also when the pointer comes back from the panel; again once it closed and the pointer came back", () => {
  const got = run<{ whileOpen: number; afterClose: number; later: number }>(`${setup}
    const lines = () => ["12:00"];
    const rest = () => new Promise((r) => setTimeout(r, 800));
    hoverTip("clock", lines, true);
    await shown(1);
    // Its panel opens (menu/panel.tsx: the tip goes, and the tile is held).
    hideTip();
    holdTip("clock");
    // Onto the panel, and back onto the tile.
    hoverTip("clock", lines, false);
    hoverTip("clock", lines, true);
    await rest();
    const whileOpen = shows;
    // The panel closes with the pointer on the tile: as after a click, no tip until it leaves.
    holdTip("");
    hoverTip("clock", lines, true);
    await rest();
    const afterClose = shows;
    hoverTip("clock", lines, false);
    hoverTip("clock", lines, true);
    await shown(2);
    console.log(JSON.stringify({ whileOpen, afterClose, later: shows }));
    process.exit(0);`);
  expect(got).toEqual({ whileOpen: 1, afterClose: 1, later: 2 });
}, 30_000);

test("no tip over an open panel for an icon in its tile; other widgets' tips still show", () => {
  const got = run<{ onOpen: boolean; whileOpen: number; other: number }>(`${setup}
    const lines = () => ["40%"];
    const rest = () => new Promise((r) => setTimeout(r, 800));
    hoverTip("tip:status-1:net", lines, true);
    await shown(1);
    holdTip("panel:status-1");
    const onOpen = visible;
    hoverTip("tip:status-1:net", lines, false);
    hoverTip("tip:status-1:volume", lines, true);
    await rest();
    const whileOpen = shows;
    hoverTip("tip:status-1:volume", lines, false);
    hoverTip("tip:status-10:net", lines, true);
    await shown(2);
    console.log(JSON.stringify({ onOpen, whileOpen, other: shows }));
    process.exit(0);`);
  expect(got).toEqual({ onOpen: false, whileOpen: 1, other: 2 });
}, 30_000);

test("as the taskbar's tooltips: a press puts the tip away at once, and after its menu closes none shows until the pointer leaves the node", () => {
  const got = run<{ afterPress: boolean; afterMenu: number; back: number }>(`${setup}
    const { watchHoverBlocks } = await import("./src/menu/hover-blocks.ts");
    const { surfaceChanged } = await import("./src/dock/surfaces.ts");
    let dockEvent;
    watchHoverBlocks({ onEvent: (fn) => ((dockEvent = fn), () => {}), onFocusChange: () => () => {} });
    const press = (phase) => dockEvent({ type: "pointer", phase, button: 2, id: null, x: 0, y: 0 });
    const lines = () => ["12:00"];
    const rest = () => new Promise((r) => setTimeout(r, 800));
    hoverTip("clock", lines, true);
    await shown(1);
    // A right click opens a menu over the clock; it closes with the pointer still there, and the pointer moves on the clock.
    press("down");
    await new Promise((r) => setTimeout(r, 50));
    const afterPress = visible;
    press("up");
    surfaceChanged();
    hoverTip("clock", lines, true);
    await rest();
    const afterMenu = shows;
    hoverTip("clock", lines, false);
    hoverTip("clock", lines, true);
    await shown(2);
    console.log(JSON.stringify({ afterPress, afterMenu, back: shows }));
    process.exit(0);`);
  expect(got).toEqual({ afterPress: false, afterMenu: 1, back: 2 });
}, 30_000);

test("a press in a popup of the dock (a panel, the hidden-icons flyout) puts the tip drawn in it away at once", () => {
  const got = run<{ shown: boolean; afterPress: boolean }>(`${setup}
    const { createPopup } = await import("./src/menu/popup.ts");
    let popupEvent;
    createPopup().attach({ nativeHandle: () => null, onEvent: (fn) => ((popupEvent = fn), () => {}) });
    hoverTipAt("kit-icon:back", () => ["Back"], true, () => ({ x: 100, y: 500, width: 32, height: 32 }));
    await shown(1);
    const wasShown = visible;
    popupEvent({ type: "pointer", phase: "down", button: 0, id: null, x: 0, y: 0 });
    await new Promise((r) => setTimeout(r, 50));
    console.log(JSON.stringify({ shown: wasShown, afterPress: visible }));
    process.exit(0);`);
  expect(got).toEqual({ shown: true, afterPress: false });
}, 30_000);
