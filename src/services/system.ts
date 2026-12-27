import { store } from "@tarve/core";
import { cpuUsage, memoryStatus, powerStatus } from "../native/win32";
import { createPoller } from "./poller";
import { onShellEvent } from "../native/shell-events";

/** 90 s of samples: the processor panel's charts. */
const HISTORY = 60;

export const system = store({
  cpu: 0,
  ram: 0,
  ramUsedGb: 0,
  ramTotalGb: 0,
  cpuHistory: [] as number[],
  ramHistory: [] as number[],
  battery: { hasBattery: false, percent: 0, plugged: false, charging: false },
});

cpuUsage(); // prime the first delta

export const systemPoller = createPoller(1500, () => {
  const cpu = Math.round(cpuUsage());
  const mem = memoryStatus();
  system.cpu = cpu;
  system.ram = mem.load;
  system.ramUsedGb = mem.used / 1024 ** 3;
  system.ramTotalGb = mem.total / 1024 ** 3;
  system.cpuHistory = [...system.cpuHistory, cpu].slice(-HISTORY);
  system.ramHistory = [...system.ramHistory, mem.load].slice(-HISTORY);
});

function readBattery() {
  const power = powerStatus();
  const b = system.battery;
  if (power.percent !== b.percent || power.plugged !== b.plugged || power.charging !== b.charging || power.hasBattery !== b.hasBattery) system.battery = power;
}

/**
 * The battery, read when Windows reports a change (WM_POWERBROADCAST for each percent of charge and
 * each plug/unplug, see shell-events.ts) instead of with the CPU/RAM sampling.
 */
export const batteryWatch = {
  acquire(): () => void {
    readBattery();
    return onShellEvent((event) => {
      if (event.type === "power") readBattery();
    });
  },
};
