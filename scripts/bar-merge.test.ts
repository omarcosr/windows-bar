import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";

/**
 * What the main bar's process holds of the other displays' widgets after `steps` merge bars' changes
 * (mergeBarConfig, as bar-processes.ts does with each bar's message), in a process of its own with a
 * sandbox APPDATA whose config.json holds widgets a, b and c as saved in revision 5. In `steps`,
 * `held()` is that list now, what a bar holds after the main one told it; `note(name)` keeps it as `name`.
 */
async function merged(steps: string): Promise<Record<string, { id: string; config: Record<string, unknown> }[]>> {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-merge-"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    const widget = (id: string, config: Record<string, unknown>) => ({ id, type: "test-widget", config, rev: 5 });
    const secondaryWidgets = [widget("a", { look: "x", size: 1 }), widget("b", { n: 1 }), widget("c", {})];
    writeFileSync(join(appData, "windows-bar", "config.json"), JSON.stringify({ version: 3, multiMonitor: "all", widgets: [], secondaryWidgets }));
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
        const { toRaw } = await import("@tarve/core");
        const { config, mergeBarConfig } = await import("./src/config.ts");
        const held = () => structuredClone(toRaw(config.secondaryWidgets));
        const changed = (list, fn) => (fn(list), list);
        const notes = {};
        const note = (name) => (notes[name] = held().map(({ id, config }) => ({ id, config })));
        ${steps}
        console.log("NOTES" + JSON.stringify(notes));
        process.exit(0);`,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const line = out.split("\n").find((l) => l.startsWith("NOTES"));
    if (!line) throw new Error(err || out);
    return JSON.parse(line.slice(5));
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("two bars that change different widgets, or different settings of one, before either hears of the other keep both", async () => {
  const notes = await merged(`
    const one = held(), two = held();
    mergeBarConfig({ secondaryWidgets: changed(one, (l) => (l[0].config.look = "y")) });
    mergeBarConfig({ secondaryWidgets: changed(two, (l) => ((l[0].config.size = 2), (l[1].config.n = 2))) });
    note("both");
  `);
  expect(notes.both).toEqual([
    { id: "a", config: { look: "y", size: 2 } },
    { id: "b", config: { n: 2 } },
    { id: "c", config: {} },
  ]);
});

test("a widget moved, added or removed makes that bar's list the one kept, never bringing back one removed meanwhile", async () => {
  const notes = await merged(`
    const one = held(), two = held(), three = held();
    // One bar removes b; another, before it hears of it, moves c first and changes a and b.
    mergeBarConfig({ secondaryWidgets: one.filter((w) => w.id !== "b") });
    mergeBarConfig({ secondaryWidgets: changed([two[2], two[0], two[1]], () => ((two[0].config.size = 5), (two[1].config.n = 3))) });
    note("moved");
    // A third, still on the list from before both, changes c alone.
    mergeBarConfig({ secondaryWidgets: changed(three, (l) => (l[2].config.z = 1)) });
    note("stale");
    // A bar that heard of all that adds d.
    const four = held();
    mergeBarConfig({ secondaryWidgets: [...four, { id: "d", type: "test-widget", config: {} }] });
    note("added");
  `);
  expect(notes.moved).toEqual([
    { id: "c", config: {} },
    { id: "a", config: { look: "x", size: 5 } },
  ]);
  expect(notes.stale).toEqual([
    { id: "c", config: { z: 1 } },
    { id: "a", config: { look: "x", size: 5 } },
  ]);
  expect(notes.added?.map((w) => w.id)).toEqual(["c", "a", "d"]);
});
