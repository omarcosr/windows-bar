import { WAVE_KEYS, config, defaultConfig } from "./config";
import { isDropCustomised, resetDrop } from "./panels/options";

/** The bar's effects, set on the settings' Effects page: the wave on its edge (config.ts WAVE_KEYS) and the drop all it opens comes out of (panels/options.ts DROP_KEYS). */

const defaults = defaultConfig();

/** Whether any of them differs from its default. */
export const effectsCustomised = () => WAVE_KEYS.some((key) => config[key] !== defaults[key]) || isDropCustomised();

/** Puts them back as they are by default, the rest of the settings as they are; saves. */
export function resetEffects() {
  for (const key of WAVE_KEYS) Object.assign(config, { [key]: defaults[key] });
  // Writes the look, and saves the config with the wave's keys in it.
  resetDrop();
}