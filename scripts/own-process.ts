import { test } from "bun:test";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** What reaches the machine is walled there (scripts/no-effects.ts); "renderer" keeps Tarve's headless test renderer. */
export type Walls = "walls" | "renderer";

/**
 * For a test file that starts a native renderer: Tarve starts one native app per process, and
 * `bun test scripts` runs every file in one. Whether `file` (its import.meta.path) runs its own
 * tests here: only in the process it is run in alone. Elsewhere it adds one test that runs it so,
 * `bun test <file>`, and passes when all its tests do. With `walls`, that process has
 * scripts/no-effects.ts up before the file loads, and the file's tests run nowhere else; `first`
 * (a module, from the repository's root) loads there as soon as the walls are up, before they load
 * modules of the bar, for what has to watch those modules load. With `variants`, one such process
 * per variant, which reads it as WINDOWSBAR_OWN_VARIANT. With `real` (what it reaches of this
 * machine), it runs only when asked: WINDOWSBAR_REAL_TESTS=1.
 *
 * What the file watches may depend on settings of the machine it runs on, which it then sets in its
 * own process. `moves`: Windows' animation effects count as on (TARVE_REDUCED_MOTION=0), as Tarve
 * reads them when its window opens; with them off (GitHub's runners) Tarve skips every style
 * transition and the bar holds still. `language`: the interface's, as chosen in Settings
 * (scripts/test-appdata.ts writes it to the process's config.json), not Windows' display language;
 * one for each variant when given as a function of it (none: Windows' display language).
 */
export type Language = "pt-BR" | "en-US" | "ja-JP" | "zh-CN";
export function ownProcess(file: string, options: { walls?: Walls; first?: string; variants?: string[]; timeout?: number; real?: string; moves?: boolean; language?: Language | ((variant: string) => Language | undefined) } = {}): boolean {
  const { walls, first, variants = [""], timeout = 180_000, real, moves, language } = options;
  if (process.env.WINDOWSBAR_OWN_PROCESS === file) {
    if (walls && !(globalThis as Record<symbol, unknown>)[Symbol.for("windows-bar.no-effects")]) throw new Error(`${basename(file)} runs only behind scripts/no-effects.ts`);
    if (moves) process.env.TARVE_REDUCED_MOTION = "0";
    return true;
  }
  if (real && process.env.WINDOWSBAR_REAL_TESTS !== "1") {
    test.skip(`${basename(file)}: reaches this machine (${real}); runs only with WINDOWSBAR_REAL_TESTS=1`, () => {});
    return false;
  }
  for (const variant of variants)
    test(`${basename(file)}${variant ? ` (${variant})` : ""}, in a process of its own`, () => {
      const preload = walls ? ["--preload", "./scripts/no-effects-preload.ts"] : [];
      const chosen = typeof language === "function" ? language(variant) : language;
      const result = Bun.spawnSync([process.execPath, "test", ...preload, `./${relative(root, file).replace(/\\/g, "/")}`], {
        cwd: root,
        env: { ...process.env, WINDOWSBAR_OWN_PROCESS: file, WINDOWSBAR_OWN_VARIANT: variant, ...(walls ? { WINDOWSBAR_NO_EFFECTS: walls } : {}), ...(walls && first ? { WINDOWSBAR_NO_EFFECTS_FIRST: join(root, first) } : {}), ...(chosen ? { WINDOWSBAR_TEST_LANGUAGE: chosen } : {}) },
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr) + new TextDecoder().decode(result.stdout));
    }, timeout);
  return false;
}
