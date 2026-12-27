import { guidBytes, openPluginLibrary, threadsafeCallback } from "@tarve/core";
import { dlopen, toArrayBuffer } from "./ffi";
import { worker } from "./win32";

/**
 * Power plans and the power mode, through powrprof as Settings and Control Panel use them. The mode
 * is the overlay on a Balanced-derived plan (Windows offers modes only on those); setting it changes
 * the mode of the current power source, as Settings does. Every call goes to the power service (a set
 * takes 50–100 ms): reads and sets run on an async FFI worker.
 */

export type PowerMode = "efficiency" | "balanced" | "performance";
export interface PowerPlan {
  id: string;
  name: string;
  active: boolean;
}
export interface PowerState {
  mode: PowerMode | null;
  /** The active plan derives from Balanced: Windows offers power modes on it. */
  hasModes: boolean;
  plans: PowerPlan[];
}

const BALANCED_PLAN = "381b4222-f694-41f0-9685-ff5bb260df2e";
const GUID_POWERSCHEME_PERSONALITY = "245d8541-3943-4422-b025-13a784f679b7";
const GUID_ACTIVE_POWERSCHEME = "31f9f286-5084-42fe-b720-2b0264993763";
const GUID_ENERGY_SAVER_STATUS = "550e8400-e29b-41d4-a716-446655440000";
const GUID_POWER_SAVING_STATUS = "e00958c0-c213-4ace-ac77-fecced2eeea5";

export const OVERLAYS: Record<PowerMode, string> = {
  efficiency: "961cc777-2547-4f9d-8174-7d86181b8a7a",
  balanced: "00000000-0000-0000-0000-000000000000",
  performance: "ded574b5-45a0-4f42-8737-46345c09c238",
};
/** The Balanced position as the provisioning docs name it (DefaultOverlayAcPowerScheme "Better Performance"). */
const BETTER_PERFORMANCE = "3af9b8d9-7c97-431d-ad78-34a8bfea439f";

/** A Windows GUID struct as lower-case text. */
export function guidText(bytes: Uint8Array, offset = 0): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 16);
  const hex = (value: number, digits: number) => value.toString(16).padStart(digits, "0");
  const tail = [...bytes.subarray(offset + 8, offset + 16)].map((byte) => hex(byte, 2)).join("");
  return `${hex(view.getUint32(0, true), 8)}-${hex(view.getUint16(4, true), 4)}-${hex(view.getUint16(6, true), 4)}-${tail.slice(0, 4)}-${tail.slice(4)}`;
}

/** The mode an effective overlay means on a plan of `personality`; null where Windows offers no modes or the overlay is not one of its three. */
export function modeOf(overlay: string, personality: string | null): PowerMode | null {
  if (personality !== BALANCED_PLAN) return null;
  if (overlay === BETTER_PERFORMANCE) return "balanced";
  return (Object.keys(OVERLAYS) as PowerMode[]).find((mode) => OVERLAYS[mode] === overlay) ?? null;
}

/** Energy saver (24H2+) once it reported, else the legacy battery saver flag. */
export const saverOf = (energySaver: number | null, batterySaver: boolean) => (energySaver === null ? batterySaver : energySaver > 0);

export const samePlans = (a: readonly PowerPlan[], b: readonly PowerPlan[]) =>
  a.length === b.length && a.every((plan, i) => plan.id === b[i]!.id && plan.name === b[i]!.name && plan.active === b[i]!.active);

const powrprof = worker(
  () =>
    openPluginLibrary(
      "powrprof.dll",
      {
        PowerGetActiveScheme: { args: ["ptr", "buffer"], returns: "u32", async: true },
        PowerSetActiveScheme: { args: ["ptr", "buffer"], returns: "u32", async: true },
        PowerEnumerate: { args: ["ptr", "ptr", "ptr", "u32", "u32", "buffer", "buffer"], returns: "u32", async: true },
        PowerReadFriendlyName: { args: ["ptr", "buffer", "ptr", "ptr", "buffer", "buffer"], returns: "u32", async: true },
        PowerReadACValue: { args: ["ptr", "buffer", "ptr", "buffer", "ptr", "buffer", "buffer"], returns: "u32", async: true },
        PowerGetEffectiveOverlayScheme: { args: ["buffer"], returns: "u32", async: true },
        PowerSetActiveOverlayScheme: { args: ["buffer"], returns: "u32", async: true },
      },
      "windows-bar-power",
    ).symbols,
);
const kernel32 = dlopen("kernel32.dll", {
  LocalFree: { args: ["ptr"], returns: "ptr" },
  GetSystemPowerStatus: { args: ["ptr"], returns: "i32" },
});
/** Registration answers at once (about 1 ms), as RegisterPowerSettingNotification in shell-events. */
const notify = dlopen("powrprof.dll", {
  PowerSettingRegisterNotification: { args: ["ptr", "u32", "ptr", "ptr"], returns: "u32" },
  PowerSettingUnregisterNotification: { args: ["ptr"], returns: "u32" },
  PowerRegisterForEffectivePowerModeNotifications: { args: ["u32", "ptr", "ptr", "ptr"], returns: "i32" },
  PowerUnregisterFromEffectivePowerModeNotifications: { args: ["ptr"], returns: "i32" },
});

async function activeScheme(): Promise<string | null> {
  const out = new BigUint64Array(1);
  if ((await powrprof().PowerGetActiveScheme(null, out)) !== 0 || !out[0]) return null;
  try {
    return guidText(new Uint8Array(toArrayBuffer(Number(out[0]), 0, 16).slice(0)));
  } finally {
    kernel32.symbols.LocalFree(Number(out[0]));
  }
}

async function effectiveOverlay(): Promise<string | null> {
  const id = new Uint8Array(16);
  return (await powrprof().PowerGetEffectiveOverlayScheme(id)) === 0 ? guidText(id) : null;
}

async function friendlyName(scheme: Uint8Array): Promise<string> {
  const size = new Uint32Array(1);
  if ((await powrprof().PowerReadFriendlyName(null, scheme, null, null, null, size)) !== 0 || !size[0]) return "";
  const text = new Uint8Array(size[0]);
  if ((await powrprof().PowerReadFriendlyName(null, scheme, null, null, text, size)) !== 0) return "";
  return Buffer.from(text.buffer, 0, size[0]).toString("utf16le").replace(/\0.*$/s, "");
}

/** The plan a scheme derives from (Balanced, High performance, Power saver). */
async function personality(scheme: string): Promise<string | null> {
  const value = new Uint8Array(16);
  const size = new Uint32Array([16]);
  if ((await powrprof().PowerReadACValue(null, guidBytes(scheme), null, guidBytes(GUID_POWERSCHEME_PERSONALITY), null, value, size)) !== 0 || size[0] !== 16) return null;
  return guidText(value);
}

/** The plans Control Panel lists, the active one and the power mode; null when the power service does not answer. */
export async function readPower(): Promise<PowerState | null> {
  const active = await activeScheme();
  if (!active) return null;
  const plans: PowerPlan[] = [];
  for (let index = 0; ; index++) {
    const scheme = new Uint8Array(16);
    const size = new Uint32Array([16]);
    if ((await powrprof().PowerEnumerate(null, null, null, 16 /* ACCESS_SCHEME */, index, scheme, size)) !== 0) break;
    const id = guidText(scheme);
    plans.push({ id, name: await friendlyName(scheme), active: id === active });
  }
  const base = await personality(active);
  const overlay = await effectiveOverlay();
  return { mode: overlay ? modeOf(overlay, base) : null, hasModes: base === BALANCED_PLAN, plans };
}

/** Sets the power mode of the current power source; true once the effective overlay reads back as it. */
export async function setOverlay(mode: PowerMode): Promise<boolean> {
  if ((await powrprof().PowerSetActiveOverlayScheme(guidBytes(OVERLAYS[mode]))) !== 0) return false;
  return (await effectiveOverlay()) === OVERLAYS[mode];
}

/** Makes `id` the active plan; true once it reads back active. */
export async function setActivePlan(id: string): Promise<boolean> {
  if ((await powrprof().PowerSetActiveScheme(null, guidBytes(id))) !== 0) return false;
  return (await activeScheme()) === id;
}

/** SYSTEM_POWER_STATUS.SystemStatusFlag, read on demand: 1 while the saver Windows reports there is on. */
function saverFlag(): boolean {
  const status = new Uint8Array(12);
  return kernel32.symbols.GetSystemPowerStatus(status) !== 0 && status[3] === 1;
}

/**
 * Follows the power service's notifications: the effective power mode (the overlay, game mode)
 * and the active plan call `changed`; energy saver and the legacy battery saver call `saver`. Each
 * registration reports the current value at once, except energy saver, which reports changes only:
 * the saver starts from SystemStatusFlag, at once.
 */
export function watchPower(changed: () => void, saver: (on: boolean) => void): () => void {
  let energySaver: number | null = null;
  let batterySaver = saverFlag();
  saver(saverOf(energySaver, batterySaver));
  const onMode = threadsafeCallback(changed, { args: ["i32", "ptr"] });
  // POWERBROADCAST_SETTING: PowerSetting (GUID), DataLength, Data (a DWORD for the saver settings).
  const onSetting = threadsafeCallback(
    (_context: bigint, _type: number, setting: Uint8Array | null) => {
      if (!setting || setting.length < 24) return;
      const id = guidText(setting);
      const value = new DataView(setting.buffer, setting.byteOffset, setting.byteLength).getUint32(20, true);
      if (id === GUID_ENERGY_SAVER_STATUS) energySaver = value;
      else if (id === GUID_POWER_SAVING_STATUS) batterySaver = value !== 0;
      else return changed();
      saver(saverOf(energySaver, batterySaver));
    },
    { args: ["ptr", "u32", "ptr"], copy: { arg: 2, bytes: 24 } },
  );
  // DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS: Callback, Context.
  const subscribe = new BigUint64Array([onSetting.pointer, 0n]);
  const closers: (() => void)[] = [];
  const handle = new BigUint64Array(1);
  if (notify.symbols.PowerRegisterForEffectivePowerModeNotifications(2 /* EFFECTIVE_POWER_MODE_V2 */, onMode.pointer, null, handle) >= 0 && handle[0]) {
    const registration = Number(handle[0]);
    closers.push(() => notify.symbols.PowerUnregisterFromEffectivePowerModeNotifications(registration));
  }
  for (const id of [GUID_ACTIVE_POWERSCHEME, GUID_ENERGY_SAVER_STATUS, GUID_POWER_SAVING_STATUS]) {
    handle[0] = 0n;
    if (notify.symbols.PowerSettingRegisterNotification(guidBytes(id), 2 /* DEVICE_NOTIFY_CALLBACK */, subscribe, handle) === 0 && handle[0]) {
      const registration = Number(handle[0]);
      closers.push(() => notify.symbols.PowerSettingUnregisterNotification(registration));
    }
  }
  return () => {
    for (const close of closers) close();
    onMode.close();
    onSetting.close();
  };
}
