import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { SURFACES, mayOpenOnHover, onScreen, registerSurface, shares, surfaceOpened, type Surface } from "../src/menu/on-screen";

/** Each way a surface comes on screen: opened by a click or on hover; a tip on the dock or drawn inside a surface. */
type Mode = { name: Surface; clicked: boolean; inside?: boolean; label: string };
const MODES: Mode[] = [
  { name: "panel", clicked: true, label: "clicked panel" },
  { name: "panel", clicked: false, label: "panel on hover" },
  { name: "chart", clicked: true, label: "chart panel" },
  { name: "peek", clicked: false, label: "peek" },
  { name: "flyout", clicked: false, label: "media flyout" },
  { name: "preview", clicked: false, label: "window preview" },
  { name: "preview", clicked: true, label: "window list (clicked)" },
  { name: "menu", clicked: true, label: "menu" },
  { name: "hidden", clicked: true, label: "hidden-icons flyout" },
  { name: "tip", clicked: false, label: "dock tip" },
  { name: "tip", clicked: false, inside: true, label: "tip inside a flyout" },
];

/** What Windows' taskbar does, pair by pair: what `next` opening finds with `up` on screen. */
function expected(up: Mode, next: Mode): { opens: boolean; stays: boolean } {
  const tipBeside = (s: Surface) => ["panel", "chart", "peek", "flyout"].includes(s);
  if (next.name === "tip") {
    const opens = !!next.inside || tipBeside(up.name);
    return { opens, stays: true };
  }
  if (up.name === "tip") return { opens: true, stays: tipBeside(next.name) };
  // A flyout opened by a click keeps the screen from what opens on hover, and takes it from anything.
  if (next.clicked) return { opens: true, stays: false };
  if (up.clicked) return { opens: false, stays: true };
  // What opens on hover hands over to the next.
  return { opens: true, stays: false };
}

test("every pair of the dock's surfaces: never both on screen unless they share it, as the taskbar's flyouts", () => {
  const states = new Map<Surface, { shown: boolean; clicked: boolean }>();
  for (const name of SURFACES) {
    const state = { shown: false, clicked: false };
    states.set(name, state);
    registerSurface(name, { shown: () => state.shown, clicked: () => state.clicked, close: () => void (state.shown = false) });
  }
  const failures: string[] = [];
  const pairs = new Set<string>();
  for (const up of MODES)
    for (const next of MODES) {
      if (up.name === next.name) continue;
      pairs.add(`${up.name}/${next.name}`);
      for (const s of states.values()) s.shown = false;
      Object.assign(states.get(up.name)!, { shown: true, clicked: up.clicked });
      const want = expected(up, next);
      // On hover the opener asks first; a click opens whatever is up.
      const opens = next.clicked || mayOpenOnHover(next.name, next.inside);
      if (opens) {
        Object.assign(states.get(next.name)!, { shown: true, clicked: next.clicked });
        surfaceOpened(next.name, next.inside);
      }
      const nowNext = states.get(next.name)!.shown;
      const nowUp = states.get(up.name)!.shown;
      if (nowNext !== want.opens || nowUp !== want.stays) failures.push(`${next.label} with ${up.label}: ${nowNext ? "opens" : "stays shut"}, ${up.label} ${nowUp ? "stays" : "goes"}`);
      const on = onScreen();
      if (on.length === 2 && !shares(up.name, next.name, next.inside)) failures.push(`${next.label} and ${up.label} both on screen`);
    }
  // No pair forgotten.
  expect(pairs.size).toBe(SURFACES.length * (SURFACES.length - 1));
  expect(failures).toEqual([]);
});

test("each of the dock's surfaces answers for itself", () => {
  const result = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `
      import { mock } from "bun:test";
      const real = { ...(await import("./src/menu/on-screen.ts")) };
      const names = [];
      mock.module("./src/menu/on-screen.ts", () => ({ ...real, registerSurface: (name, state) => (names.push(name), real.registerSurface(name, state)) }));
      for (const m of ["panel.tsx", "chart-panel.tsx", "widget-peek.tsx", "media-flyout.tsx", "window-preview.tsx", "dock-menu.tsx", "hover-tip.tsx"]) await import("./src/menu/" + m);
      console.log(JSON.stringify([...new Set(names)].sort()));
      process.exit(0);`,
    ],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "pipe", stderr: "pipe", timeout: 30_000 },
  );
  const out = new TextDecoder().decode(result.stdout).trim();
  if (!out) throw new Error(new TextDecoder().decode(result.stderr));
  expect(JSON.parse(out)).toEqual([...SURFACES].sort());
}, 40_000);
