import { beforeAll, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

/**
 * Every registered widget pressed as the user would (hover, click, second click, right click, wheel),
 * through scripts/widget-presses.ts in a process of its own, where scripts/no-effects.ts walls off
 * everything that reaches the system and records what each press asks for.
 */
interface Row {
  type: string;
  buttons: number;
  focusable: number;
  untipped: number;
  unnamed: number;
  menus: number;
  reopened: number;
  rightClick: boolean;
  calls: string[];
  wheel: string[];
  flyoutEntry: string[] | null;
  refused: string[];
  error: string;
}

const root = fileURLToPath(new URL("..", import.meta.url));

function presses(...types: string[]): Row[] {
  const result = Bun.spawnSync([process.execPath, "scripts/widget-presses.ts", ...types], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const out = new TextDecoder().decode(result.stdout).trim().split("\n").at(-1) ?? "";
  if (result.exitCode !== 0 || !out.startsWith("[")) throw new Error(new TextDecoder().decode(result.stderr).slice(-2000) + out);
  return JSON.parse(out) as Row[];
}

let rows: Row[] = [];
const row = (type: string) => {
  const found = rows.find((r) => r.type === type);
  if (!found) throw new Error(`no row for ${type}`);
  return found;
};

beforeAll(() => {
  rows = presses();
}, 300_000);

test("the walls hold on a harmless widget: its click is recorded, nothing refused", () => {
  const [day] = presses("productivity-day");
  expect(day).toMatchObject({ type: "productivity-day", buttons: 1, calls: ["services/windows.launch"], refused: [], error: "" });
}, 120_000);

test("the table covers the taskbar's own buttons too", () => {
  for (const type of ["start", "apps", "tray", "tray-status", "launcher-search", "actions-show-desktop"]) expect(row(type).buttons).toBeGreaterThan(0);
  expect(row("apps").buttons).toBe(2);
  expect(row("tray").buttons).toBe(2);
});

test("every widget: no keyboard focus, a tip and a name on each button, a second click closes its menu, a right-click menu", () => {
  const bad = rows
    .filter((r) => r.error || r.refused.length || r.focusable || r.untipped || r.unnamed || r.reopened || !r.rightClick)
    .map((r) => ({ type: r.type, error: r.error, refused: r.refused, focusable: r.focusable, untipped: r.untipped, unnamed: r.unnamed, reopened: r.reopened, rightClick: r.rightClick }));
  expect(bad).toEqual([]);
  // The menus a left click opens were reached, so their second click was checked.
  for (const type of ["tray", "productivity-todos", "actions-wallpaper", "launcher-recent"]) expect(row(type).menus).toBeGreaterThan(0);
});

test("processor tiles open the processor panel; a stored Task Manager choice stays", () => {
  for (const type of ["system", "hardware-cpu-ring", "hardware-ram-ring", "hardware-top-cpu", "hardware-top-ram", "hardware-temperature", "hardware-gpu-temperature"]) {
    expect({ type, calls: row(type).calls }).toEqual({ type, calls: ["panels/processor.toggleProcessor"] });
  }
  expect(row("hardware-cpu-ring:taskManager").calls).toEqual(["services/windows.launch"]);
});

test("the wheel steps the volume over the tray speaker and the audio output widget", () => {
  expect(row("tray-status").wheel).toEqual(["native/status.stepVolume"]);
  expect(row("actions-audio-output").wheel).toEqual(["native/status.stepVolume"]);
});

test("the audio output widget's released \"flyout\" choice, labelled Windows' volume, opens Windows' quick settings", () => {
  expect(row("actions-audio-output:flyout").calls).toEqual(["native/desktop.openQuickSettings"]);
});

test("the media flyout: on hover by default; with hover off, the song's click (when it does nothing else) and the menu open it", () => {
  expect(row("now-playing").flyoutEntry).toBeNull();
  expect(row("now-playing:click").calls).toContain("menu/media-flyout.toggleMediaFlyout");
  for (const type of ["now-playing:click", "weather-media-now-compact", "weather-media-now-mini", "weather-media-now-bar"]) {
    expect({ type, entry: row(type).flyoutEntry }).toEqual({ type, entry: ["menu/media-flyout.toggleMediaFlyout"] });
  }
});
