import { store } from "@tarve/core";
import { readPower, samePlans, setActivePlan, setOverlay, watchPower, type PowerMode, type PowerPlan, type PowerState } from "../native/power-mode";

export type { PowerMode, PowerPlan };

/** Windows' power mode and plans, as Settings > Power and Control Panel's Power Options show them. */
export const power = store({
  /** Null while the active plan offers no modes (not derived from Balanced). */
  mode: null as PowerMode | null,
  plans: [] as PowerPlan[],
  /** Energy saver (battery saver before 24H2) is on: Windows does not let the mode change meanwhile. */
  saver: false,
  ready: false,
});

let hasModes = false;

function apply(state: PowerState) {
  hasModes = state.hasModes;
  if (power.mode !== state.mode) power.mode = state.mode;
  if (!samePlans(power.plans, state.plans)) power.plans = state.plans;
  if (!power.ready) power.ready = true;
}

let reading: Promise<void> | null = null;
let again = false;

/** Reads the plans and the mode; a change reported during a read reads once more after it. */
function refresh(): Promise<void> {
  if (reading) {
    again = true;
    return reading;
  }
  reading = (async () => {
    do {
      again = false;
      const state = await readPower().catch((error) => {
        console.error("[power]", error);
        return null;
      });
      if (state) apply(state);
    } while (again);
  })().finally(() => (reading = null));
  return reading;
}

let users = 0;
let unwatch: (() => void) | null = null;

/** Follows the power service's own notifications (effective power mode, active plan, energy saver) while used. */
export const powerPoller = {
  acquire(): () => void {
    if (users++ === 0) {
      unwatch = watchPower(
        () => void refresh(),
        (saver) => {
          if (power.saver !== saver) power.saver = saver;
        },
      );
      void refresh();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--users === 0) {
        unwatch?.();
        unwatch = null;
      }
    };
  },
};

/** Settings' power mode for the current power source; false where Windows offers none (plan, energy saver) or it did not take effect. */
export async function setPowerMode(mode: PowerMode): Promise<boolean> {
  await refresh();
  if (!hasModes || power.saver) return false;
  const done = await setOverlay(mode).catch((error) => {
    console.error("[power]", error);
    return false;
  });
  await refresh();
  return done;
}

/** Control Panel's plan choice; false unless the plan reads back active. */
export async function setPowerPlan(id: string): Promise<boolean> {
  const done = await setActivePlan(id).catch((error) => {
    console.error("[power]", error);
    return false;
  });
  await refresh();
  return done;
}
