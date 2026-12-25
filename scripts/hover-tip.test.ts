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

test("a tip appears where and at the size it keeps once its text is laid out, also after a tip of another size", () => {
  const tips = run<{ atShow: Bounds; settled: Bounds }[]>(`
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
    const { hideTip, hoverTip, initHoverTip } = await import("./src/menu/hover-tip.tsx");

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
    };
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
