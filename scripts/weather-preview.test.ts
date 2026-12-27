import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA, behind scripts/no-effects.ts (it mounts widgets). */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-weather-preview-"));
  try {
    const result = Bun.spawnSync([process.execPath, "--preload", "./scripts/no-effects-preload.ts", "-e", code], {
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

test("a gallery preview of a weather widget asks the network nothing and still shows a temperature", () => {
  const seen = run<{ previews: string[]; placed: string[]; shown: Record<string, boolean> }>(`
    import { mock } from "bun:test";
    import * as weather from "./src/services/weather.ts";
    const real = { ...weather };
    // The weather service only notes that it was reached: no request leaves.
    let reached = [];
    mock.module("./src/services/weather.ts", () => ({
      ...real,
      weatherPoller: { acquire: () => (reached.push("weather"), () => {}) },
      acquireForecast: () => (reached.push("forecast"), () => {}),
    }));
    const { registerWidget } = await import("./src/widgets/registry.ts");
    const { mountWidget } = await import("./src/widgets/host.ts");
    const widgets = [(await import("./src/widgets/builtin/clock-weather.tsx")).default, ...(await import("./src/widgets/builtin/clocks/index.ts")).default, ...(await import("./src/widgets/builtin/weather-media/weather.tsx")).default];
    widgets.forEach(registerWidget);
    const texts = (node, out = []) => {
      if (typeof node === "string" || typeof node === "number") out.push(String(node));
      else if (Array.isArray(node)) node.forEach((n) => texts(n, out));
      else if (node && typeof node === "object" && node.props) texts(node.props.children, out);
      return out;
    };
    const shown = {};
    for (const w of widgets) {
      const m = mountWidget({ id: "preview:" + w.type, type: w.type, config: {} });
      if (["clock-weather", "clocks-today", "clocks-week", "weather-media-weather"].includes(w.type)) shown[w.type] = texts(w.View({ state: m.state, ctx: m.ctx, preview: true })).some((t) => /\\d+°/.test(t));
    }
    const previews = reached;
    reached = [];
    mountWidget({ id: "clock-1", type: "clock-weather", config: {} });
    mountWidget({ id: "forecast-1", type: "weather-media-forecast", config: {} });
    console.log(JSON.stringify({ previews, placed: reached, shown }));
    process.exit(0);`);
  expect(seen.previews).toEqual([]);
  // The same widgets placed on the bar do fetch the weather.
  expect(seen.placed).toEqual(["weather", "forecast"]);
  expect(seen.shown).toEqual({ "clock-weather": true, "clocks-today": true, "clocks-week": true, "weather-media-weather": true });
}, 30_000);
