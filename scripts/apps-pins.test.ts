import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";
import { pinnedInWindows, placeInOrder } from "../src/widgets/builtin/apps/shared";

type Pin = { path: string; key: string; program: string; name: string };
type Shared = { dockPins: Pin[]; order: string[] };
const pin = (key: string): Pin => ({ path: `C:\\${key}.exe`, key, program: `c:\\${key}.exe`, name: key });

/**
 * The main bar's process with the apps widget registered, on a sandbox APPDATA whose config.json holds
 * `config`, running `steps`: `held()` is the other displays' list now (what a bar holds after the
 * main one told it), `mergeBarConfig` what a bar's change goes through. Resolves with the dock pins
 * (by key) and the order of the main bar's apps widget and of the other displays' one, live and as
 * config.json holds them.
 */
async function mainBar(config: object, steps: string) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-apps-pins-"));
  try {
    const file = join(appData, "windows-bar", "config.json");
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(file, JSON.stringify(config));
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
        const { toRaw } = await import("@tarve/core");
        const { registerWidget } = await import("./src/widgets/registry.ts");
        registerWidget((await import("./src/widgets/builtin/apps/index.tsx")).default);
        const { config, mergeBarConfig, saveConfig } = await import("./src/config.ts");
        const held = () => structuredClone(toRaw(config.secondaryWidgets));
        ${steps}
        const apps = (w) => ({ dockPins: w.config.dockPins.map((p) => p.key), order: w.config.order });
        console.log("LIVE" + JSON.stringify([apps(config.widgets[0]), apps(config.secondaryWidgets[0])]));
        // Written 250 ms after the last save.
        await Bun.sleep(600);
        process.exit(0);`,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 20_000 },
    );
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const line = out.split("\n").find((l) => l.startsWith("LIVE"));
    if (!line) throw new Error(err || out);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    const keys = (w: { config: Shared }) => ({ dockPins: w.config.dockPins.map((p) => p.key), order: w.config.order });
    return { live: JSON.parse(line.slice(4)) as { dockPins: string[]; order: string[] }[], saved: [keys(saved.widgets[0]), keys(saved.secondaryWidgets[0])] };
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

const apps = (id: string, shared: Shared, rev?: number) => ({ id, type: "apps", config: { showUnpinned: true, ...shared }, ...(rev ? { rev } : {}) });

test("an app pinned both in Windows and on the dock has one button while no window of it is on the bar", () => {
  const code = "c:\\code.exe";
  const windows = (key: string, args?: string) => ({ path: "C:\\Code.lnk", key, program: code, exe: "C:\\Code.exe", name: "Code", ...(args ? { args } : {}) });
  const dock = (key: string) => ({ path: "C:\\Code.exe", key, program: code, name: "Code" });
  expect(pinnedInWindows(dock(code), [windows("shell:appsfolder\\code")])).toBe(true);
  expect(pinnedInWindows(dock(code), [windows("shell:appsfolder\\code.profile", "--profile=1")])).toBe(false);
  expect(pinnedInWindows(dock("shell:appsfolder\\code.other"), [windows("shell:appsfolder\\code")])).toBe(false);
  expect(pinnedInWindows(dock(code), [])).toBe(false);
});

test("a drag on one bar reorders its buttons and leaves those only the other bars show where they were", () => {
  expect(placeInOrder(["a", "x", "b", "c"], ["a", "c", "b"])).toEqual(["a", "x", "c", "b"]);
  expect(placeInOrder(["x"], ["a", "b"])).toEqual(["x", "a", "b"]);
  expect(placeInOrder(["a", "x", "c"], ["c", "n", "a"])).toEqual(["c", "x", "n", "a"]);
  // One bar showing every button: the order it shows.
  expect(placeInOrder(["a", "b", "c"], ["c", "a", "b"])).toEqual(["c", "a", "b"]);
});

test("the pins and order an earlier version changed on the main bar's apps widget are the ones every bar shows after an upgrade", async () => {
  const { live, saved } = await mainBar(
    {
      version: 3,
      multiMonitor: "all",
      widgets: [apps("apps-main", { dockPins: [pin("changed-in-0.11.1")], order: ["b", "a"] })],
      secondaryWidgets: [apps("apps-other", { dockPins: [pin("before-the-downgrade")], order: ["a", "b"] }, 5)],
    },
    "",
  );
  const expected = { dockPins: ["changed-in-0.11.1"], order: ["b", "a"] };
  expect(live).toEqual([expected, expected]);
  expect(saved).toEqual([expected, expected]);
}, 30_000);

test("pins and drags made on two bars and the main one at once are all kept, in config.json's main apps widget too", async () => {
  const { live, saved } = await mainBar(
    {
      version: 3,
      multiMonitor: "all",
      widgets: [apps("apps-main", { dockPins: [pin("p")], order: ["a", "b", "c", "d"] })],
      secondaryWidgets: [apps("apps-other", { dockPins: [pin("p")], order: ["a", "b", "c", "d"] }, 5)],
    },
    `
    const one = held(), two = held();
    // The main bar pins z; one bar pins x and drags c before a (it shows a and c); another, before it
    // hears of either, pins y, unpins p and drags d before b (it shows b and d).
    config.widgets[0].config.dockPins = [...config.widgets[0].config.dockPins, ${JSON.stringify(pin("z"))}];
    saveConfig();
    one[0].config.dockPins.push(${JSON.stringify(pin("x"))});
    one[0].config.order = ["c", "b", "a", "d"];
    mergeBarConfig({ secondaryWidgets: one });
    two[0].config.dockPins = [${JSON.stringify(pin("y"))}];
    two[0].config.order = ["a", "d", "c", "b"];
    mergeBarConfig({ secondaryWidgets: two });
    `,
  );
  const expected = { dockPins: ["z", "x", "y"], order: ["c", "d", "a", "b"] };
  expect(live).toEqual([expected, expected]);
  expect(saved).toEqual([expected, expected]);
}, 30_000);
