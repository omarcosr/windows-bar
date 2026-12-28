import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";

interface Seen {
  rings: number;
  flashing: boolean;
  running: boolean;
  placedBefore: boolean;
}

/**
 * One countdown that runs out on several bars at once: each of `bars` ("main" or another display's
 * origin) a process of its own with one sandbox APPDATA, placing the instance `id` of the config's
 * `widgets` (the main bar's) or `secondaryWidgets` (the other displays') with Windows' sound counted.
 * Their inputs stay open, as the main bar holds another bar's (runtime/bar-channel.ts): closed, one ends.
 */
async function runOut(type: "productivity-timer" | "productivity-pomodoro", list: "widgets" | "secondaryWidgets", bars: string[]): Promise<Seen[]> {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-ring-once-"));
  try {
    const endsAt = Date.now() + 5_000;
    const run = type === "productivity-timer" ? { active: true, running: true, endsAt, left: 0, total: 60_000 } : { phase: "focus", running: true, endsAt, left: 0, total: 60_000, round: 0 };
    const instance = { id: "shared", type, config: { preset: "1", focus: "1", short: "1", long: "1", rounds: "4", autoStart: false, sound: true, run } };
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, multiMonitor: "all", widgets: [], secondaryWidgets: [], [list]: [instance] }));
    const module = type === "productivity-timer" ? "timer" : "pomodoro";
    const children = bars.map((bar) =>
      Bun.spawn(
        [
          process.execPath,
          "-e",
          `
          import { mock } from "bun:test";
          ${bar === "main" ? "" : `process.argv.push("--bar", ${JSON.stringify(bar)});`}
          const sound = await import("./src/native/productivity-sound.ts");
          let rings = 0;
          mock.module("./src/native/productivity-sound.ts", () => ({ ...sound, systemSound: () => void rings++ }));
          const { default: widget } = await import("./src/widgets/builtin/productivity/${module}.tsx");
          const { config } = await import("./src/config.ts");
          const placed = config.${list}.find((w) => w.id === "shared");
          const state = widget.setup({ config: placed.config, instanceId: "shared", save() {}, onDispose() {} });
          const placedBefore = Date.now() < ${endsAt};
          await Bun.sleep(${endsAt} + 1_500 - Date.now());
          console.log("SEEN" + JSON.stringify({ rings, flashing: state.flashUntil > Date.now(), running: state.running, placedBefore }));
          process.exit(0);`,
        ],
        { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 20_000 },
      ),
    );
    return await Promise.all(
      children.map(async (child) => {
        const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        child.stdin.end();
        const line = out.split("\n").find((l) => l.startsWith("SEEN"));
        if (!line) throw new Error(err || out);
        return JSON.parse(line.slice(4)) as Seen;
      }),
    );
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

for (const type of ["productivity-timer", "productivity-pomodoro"] as const)
  test(`a ${type.slice(13)} the other displays' bars share rings once, from one of them, and ends on each`, async () => {
    const seen = await runOut(type, "secondaryWidgets", ["1920,0", "3840,0", "-1920,0"]);
    expect(seen.every((s) => s.placedBefore)).toBe(true);
    expect(seen.reduce((sum, s) => sum + s.rings, 0)).toBe(1);
    expect(seen.every((s) => s.flashing && !s.running)).toBe(true);
  }, 30_000);

test("a timer the main bar shows rings there only, though another bar has it too", async () => {
  const seen = await runOut("productivity-timer", "widgets", ["main", "1920,0"]);
  expect(seen.every((s) => s.placedBefore)).toBe(true);
  expect(seen.map((s) => s.rings)).toEqual([1, 0]);
  expect(seen.every((s) => s.flashing && !s.running)).toBe(true);
}, 30_000);
