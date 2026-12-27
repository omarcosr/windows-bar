import { guidBytes, openPluginLibrary } from "@tarve/core";
import { dlopen, read, toArrayBuffer } from "./ffi";
import { worker } from "./win32";

/**
 * Do not disturb, read where Windows keeps it: the profile the shell has in force (WNF, what the bell
 * shows); set through the notification service's QuietHoursSettings, as the bell does.
 */

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

// ---------- Do not disturb ----------

const ntdll = dlopen("ntdll.dll", {
  NtQueryWnfStateData: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
});
/** WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED: the quiet hours profile in force, set by hand or by an automatic rule. */
const WNF_QUIET_HOURS_PROFILE = new BigUint64Array([0x0d83063ea3bf1c75n]);

/** The profile index the shell publishes: 0 Unrestricted (off), 1 PriorityOnly, 2 AlarmsOnly. */
export function dndOf(data: Uint8Array): boolean | null {
  if (data.length !== 4) return null;
  const profile = new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true);
  return profile === 0 ? false : profile === 1 || profile === 2 ? true : null;
}

/** Do not disturb as the bell shows it; null when the shell publishes nothing readable. */
export function readDnd(): boolean | null {
  const stamp = new Uint32Array(1);
  const data = new Uint8Array(16);
  const size = new Uint32Array([data.length]);
  if (ntdll.symbols.NtQueryWnfStateData(WNF_QUIET_HOURS_PROFILE, null, null, stamp, data, size) !== 0) return null;
  return dndOf(data.subarray(0, size[0]));
}

export const QUIET_PROFILES = {
  off: "Microsoft.QuietHoursProfile.Unrestricted",
  /** Windows 11's Do not disturb: only priority notifications come through. */
  priority: "Microsoft.QuietHoursProfile.PriorityOnly",
  alarms: "Microsoft.QuietHoursProfile.AlarmsOnly",
} as const;

/** COM calls go out of process (the notification service): one worker thread, in the multithreaded apartment. */
const combase = worker(() =>
  openPluginLibrary(
    "combase.dll",
    {
      CoInitializeEx: { args: ["ptr", "u32"], returns: "i32", async: true },
      CoCreateInstance: { args: ["buffer", "ptr", "u32", "buffer", "buffer"], returns: "i32", async: true },
    },
    "windows-bar-quiet",
  ),
);
const memory = dlopen("combase.dll", {
  CoTaskMemFree: { args: ["ptr"], returns: "void" },
});

let apartment: Promise<number> | undefined;
const joinApartment = () => (apartment ??= combase().symbols.CoInitializeEx(null, 0 /* COINIT_MULTITHREADED */));

const methods = new Map<string, (...values: unknown[]) => Promise<number>>();
/** Slot `slot` of a COM object's vtable, called on the worker; `args` are the types after `this`. */
function method(object: number, slot: number, args: ("buffer" | "ptr" | "u32")[]) {
  const address = read.ptr(read.ptr(object)!, slot * 8)!;
  const key = `${address}:${args.join()}`;
  let call = methods.get(key);
  if (!call) {
    call = combase().pointerFunction(address, { args: ["ptr", ...args], returns: "i32", async: true }) as unknown as (...values: unknown[]) => Promise<number>;
    methods.set(key, call);
  }
  return (...values: unknown[]) => call(object, ...values);
}
const release = (object: number) => method(object, 2, [])();

const CLSID_QuietHoursSettings = guidBytes("f53321fa-34f8-4b7f-b9a3-361877cb94cf");
const IID_IQuietHoursSettings = guidBytes("6bff4732-81ec-4ffb-ae67-b6c1bc29631f");

/** Runs `use` on QuietHoursSettings (WpnUserService); null when the service cannot be reached. */
async function withQuietHours<T>(use: (settings: number) => Promise<T>): Promise<T | null> {
  await joinApartment();
  const out = new BigUint64Array(1);
  if ((await combase().symbols.CoCreateInstance(CLSID_QuietHoursSettings, null, 4 /* CLSCTX_LOCAL_SERVER */, IID_IQuietHoursSettings, out)) !== 0 || !out[0]) return null;
  const settings = Number(out[0]);
  try {
    return await use(settings);
  } finally {
    await release(settings);
  }
}

/** IQuietHoursSettings::get_UserSelectedProfile (slot 3): the profile the user chose, a CoTaskMem string. */
export function readQuietProfile(): Promise<string | null> {
  return withQuietHours(async (settings) => {
    const out = new BigUint64Array(1);
    if ((await method(settings, 3, ["buffer"])(out)) !== 0 || !out[0]) return null;
    const text = Number(out[0]);
    try {
      let length = 0;
      while (length < 256 && read.u16(text, length * 2) !== 0) length++;
      return Buffer.from(toArrayBuffer(text, 0, length * 2)).toString("utf16le");
    } finally {
      memory.symbols.CoTaskMemFree(text);
    }
  });
}

/** IQuietHoursSettings::put_UserSelectedProfile (slot 4); true when the service accepted it. */
export async function writeQuietProfile(profile: string): Promise<boolean> {
  return (await withQuietHours(async (settings) => (await method(settings, 4, ["buffer"])(wide(profile))) === 0)) ?? false;
}
