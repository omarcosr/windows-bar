import { dlopen } from "./ffi";

const U = dlopen("user32.dll", {
  MonitorFromPoint: { args: ["u64", "u32"], returns: "ptr" },
  GetMonitorInfoW: { args: ["ptr", "ptr"], returns: "i32" },
  GetDisplayConfigBufferSizes: { args: ["u32", "ptr", "ptr"], returns: "i32" },
  QueryDisplayConfig: { args: ["u32", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
  DisplayConfigGetDeviceInfo: { args: ["ptr"], returns: "i32" },
}).symbols;

/** A DisplayConfigGetDeviceInfo packet: its type and size, then the adapter and id it asks about (12 bytes). */
function packet(type: number, size: number, about: Uint8Array) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, type, true);
  view.setUint32(4, size, true);
  bytes.set(about, 8);
  return { ok: U.DisplayConfigGetDeviceInfo(bytes) === 0, view, bytes };
}

/**
 * Whether Windows blends see-through windows in linear light on the display at (x, y), physical px, or the
 * nearest one: it does with HDR or its automatic colour management on (advanced colour), and in the
 * screen's own values elsewhere.
 */
export function blendsLinearAt(x: number, y: number): boolean {
  const monitor = U.MonitorFromPoint((BigInt(Math.round(y) >>> 0) << 32n) | BigInt(Math.round(x) >>> 0), 2 /* MONITOR_DEFAULTTONEAREST */);
  const info = new Uint8Array(104); // MONITORINFOEXW
  new DataView(info.buffer).setUint32(0, info.length, true);
  if (!monitor || !U.GetMonitorInfoW(monitor, info)) return false;
  const paths = new Uint32Array(1);
  const modes = new Uint32Array(1);
  let list: Uint8Array;
  let status: number;
  do {
    if (U.GetDisplayConfigBufferSizes(2 /* QDC_ONLY_ACTIVE_PATHS */, paths, modes)) return false;
    list = new Uint8Array(paths[0]! * 72); // DISPLAYCONFIG_PATH_INFO
    status = U.QueryDisplayConfig(2, paths, list, modes, new Uint8Array(modes[0]! * 64), null);
  } while (status === 122 /* ERROR_INSUFFICIENT_BUFFER: the paths changed in between */);
  if (status) return false;
  for (let i = 0; i < paths[0]!; i++) {
    const source = packet(1 /* DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME */, 84, list.subarray(i * 72, i * 72 + 12));
    if (!source.ok || !info.subarray(40).every((v, k) => v === source.bytes[20 + k] || deviceEnded(info, k))) continue;
    const target = list.subarray(i * 72 + 20, i * 72 + 32);
    // DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO_2 (Windows 11 24H2): its activeColorMode is SDR (0), WCG or HDR.
    const now = packet(15, 36, target);
    if (now.ok) return now.view.getUint32(32, true) !== 0;
    // DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO: advancedColorEnabled.
    const before = packet(9, 32, target);
    return before.ok && (before.view.getUint32(20, true) & 2) !== 0;
  }
  return false;
}

/** Byte `k` of MONITORINFOEXW's device name lies past its end. */
function deviceEnded(info: Uint8Array, k: number) {
  for (let i = 0; i < k - 1; i += 2) if (!info[40 + i] && !info[41 + i]) return true;
  return false;
}
