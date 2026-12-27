/**
 * `bun --preload ./scripts/no-effects-preload.ts <file>` (or `bun test --preload …`): the walls of
 * scripts/no-effects.ts up, and checked, before the file loads anything of the bar.
 * WINDOWSBAR_NO_EFFECTS=renderer keeps Tarve's headless test renderer, for a test that lays out;
 * =window also a screenshot script's own windows on screen. WINDOWSBAR_NO_EFFECTS_FIRST: a module
 * loaded as soon as the walls are up, before they load modules of the bar.
 */
import { assertInForce, installNoEffects } from "./no-effects.ts";

const mode = process.env.WINDOWSBAR_NO_EFFECTS;
await installNoEffects({ renderer: mode === "renderer", windows: mode === "window", first: process.env.WINDOWSBAR_NO_EFFECTS_FIRST });
await assertInForce();
