import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What `code` logs as JSON, run in a process of its own behind scripts/no-effects.ts (it draws widgets),
 * with a sandbox APPDATA whose config sets an English UI: the walls load the bar's config and its
 * language before `code` runs.
 */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-tray-battery-"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ language: "en-US", widgets: [] }));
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

type Battery = { glyph: number; plug: boolean; tip: string };
type Reading = { percent: number; plugged: boolean; charging: boolean };

/** The tray block's battery icon (its glyph's code, and whether the plug is drawn over it) and tip for each power state. */
function batteries(states: Reading[]): Battery[] {
  return run(`
    const { status } = await import("./src/services/status.ts");
    const widget = (await import("./src/widgets/builtin/tray-status.tsx")).default;
    const { Plug } = await import("./src/widgets/builtin/hardware/shared.tsx");
    const find = (node, test) => {
      if (!node || typeof node !== "object") return undefined;
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = find(child, test);
          if (hit) return hit;
        }
        return undefined;
      }
      return test(node) ? node : find(node.props?.children, test);
    };
    // The first glyph's text in the drawn icon.
    const text = (node) => (typeof node === "string" ? node : Array.isArray(node) ? node.map(text).find(Boolean) : node && typeof node === "object" ? text(node.props?.children) : undefined);
    // Components drawn down to plain nodes, to see which marks the icon is made of.
    const expand = (node) => {
      if (!node || typeof node !== "object") return node;
      if (Array.isArray(node)) return node.map(expand);
      if (typeof node.type === "function" && node.type !== Plug) return expand(node.type(node.props ?? {}));
      return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
    };
    const out = [];
    for (const state of ${JSON.stringify(states)}) {
      Object.assign(status, { hasBattery: true, battery: state.percent, plugged: state.plugged, charging: state.charging });
      const tip = find(widget.View({ state: {}, ctx: { instanceId: "t", config: {} }, preview: false }), (n) => n.props?.id === "tip:t:battery");
      const icon = expand(tip.props.children);
      out.push({ glyph: text(icon).charCodeAt(0), plug: !!find(icon, (n) => n.type === Plug), tip: tip.props.tip().join(" ") });
    }
    console.log(JSON.stringify(out));
    process.exit(0);`);
}

type Tile = { label: string; tip: string; mark: "bolt" | "plug" | null };

/** The hardware battery tiles' label, tip and the mark beside the charge for each power state. */
function tiles(states: Reading[]): Tile[] {
  return run(`
    const { system } = await import("./src/services/system.ts");
    const { Bolt, Plug, battery, batteryLabel, batteryTip, chargeMark } = await import("./src/widgets/builtin/hardware/shared.tsx");
    const out = [];
    for (const state of ${JSON.stringify(states)}) {
      system.battery = { hasBattery: true, ...state };
      const b = battery(false);
      const mark = chargeMark(b, 12);
      out.push({ label: batteryLabel(b), tip: batteryTip("t", false).lines()[0], mark: mark?.type === Bolt ? "bolt" : mark?.type === Plug ? "plug" : null });
    }
    console.log(JSON.stringify(out));
    process.exit(0);`);
}

// What a laptop reports: taking charge, full on mains, held at an 80 % charge limit on mains, unplugged.
const READINGS: Reading[] = [
  { percent: 60, plugged: true, charging: true },
  { percent: 100, plugged: true, charging: false },
  { percent: 80, plugged: true, charging: false },
  { percent: 80, plugged: false, charging: false },
];

test("the tray's battery draws the bolt only while charging and the plug on mains otherwise, worded to match", () => {
  const [charging, full, limited, unplugged] = batteries(READINGS);
  // Segoe Fluent Icons: BatteryCharging6 E860, Battery10 E83F, Battery8 E858.
  expect(charging).toEqual({ glyph: 0xe860, plug: false, tip: "Battery: 60% available (plugged in)" });
  expect(full).toEqual({ glyph: 0xe83f, plug: true, tip: "Battery: 100% available (plugged in, charged)" });
  expect(limited).toEqual({ glyph: 0xe858, plug: true, tip: "Battery: 80% available (plugged in, not charging)" });
  expect(unplugged).toEqual({ glyph: 0xe858, plug: false, tip: "Battery: 80% remaining" });
}, 30_000);

test("the battery tiles say charging and show the bolt only while charging, the plug on mains otherwise", () => {
  const [charging, full, limited, unplugged] = tiles(READINGS);
  expect(charging).toEqual({ label: "Charging", tip: "Battery: 60% (charging, plugged in)", mark: "bolt" });
  expect(full).toEqual({ label: "Fully charged", tip: "Battery: 100% (fully charged, plugged in)", mark: "plug" });
  expect(limited).toEqual({ label: "Plugged in", tip: "Battery: 80% (not charging, plugged in)", mark: "plug" });
  expect(unplugged).toEqual({ label: "On battery", tip: "Battery: 80% remaining", mark: null });
}, 30_000);
