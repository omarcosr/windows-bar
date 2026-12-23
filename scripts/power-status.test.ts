import { expect, mock, test } from "bun:test";
import * as ffi from "../src/native/ffi";

// SYSTEM_POWER_STATUS as GetSystemPowerStatus fills it: ACLineStatus, BatteryFlag, BatteryLifePercent.
const realFfi = { ...ffi };
const power = { line: 0, flag: 0, percent: 0 };
const kernel: Record<string, (...args: any[]) => unknown> = {
  GetSystemPowerStatus: (out: Uint8Array) => {
    out.set([power.line, power.flag, power.percent]);
    return 1;
  },
};
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(kernel, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
}));
const { powerStatus } = await import("../src/native/win32");
mock.module("../src/native/ffi", () => realFfi);

test("on mains a full or charge-limited battery is plugged in but not charging; only BatteryFlag 8 is charging", () => {
  const read = (line: number, flag: number, percent: number) => {
    Object.assign(power, { line, flag, percent });
    const { plugged, charging, hasBattery } = powerStatus();
    return { plugged, charging, hasBattery };
  };
  // High (1) and charging (8) at 60 %.
  expect(read(1, 1 | 8, 60)).toEqual({ plugged: true, charging: true, hasBattery: true });
  // Full on mains, and held at an 80 % charge limit: high, no charging bit.
  expect(read(1, 1, 100)).toEqual({ plugged: true, charging: false, hasBattery: true });
  expect(read(1, 1, 80)).toEqual({ plugged: true, charging: false, hasBattery: true });
  // On battery, low (2).
  expect(read(0, 2, 15)).toEqual({ plugged: false, charging: false, hasBattery: true });
  // A desktop (128, no system battery) and an unknown status (255, every bit set) never charge.
  expect(read(1, 128, 255)).toEqual({ plugged: true, charging: false, hasBattery: false });
  expect(read(255, 255, 255)).toEqual({ plugged: false, charging: false, hasBattery: false });
});
