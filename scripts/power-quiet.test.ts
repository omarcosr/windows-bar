import { guidBytes } from "@tarve/core";
import { expect, test } from "bun:test";
import { endSession, fastStartup, privilegeEnabled, withPrivilege } from "../src/native/desktop";
import { guidText, modeOf, OVERLAYS, samePlans, saverOf, watchPower } from "../src/native/power-mode";
import { dndOf } from "../src/native/quiet";

const BALANCED_PLAN = "381b4222-f694-41f0-9685-ff5bb260df2e";
const HIGH_PERFORMANCE_PLAN = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c";
const bytes = (...values: number[]) => new Uint8Array(values);

test("GUID structs read back as the text they were made from", () => {
  for (const id of [...Object.values(OVERLAYS), BALANCED_PLAN, "822becb5-fad6-4c3d-83b7-92f508d58059"]) expect(guidText(guidBytes(id))).toBe(id);
  const padded = new Uint8Array(20);
  padded.set(guidBytes(BALANCED_PLAN), 4);
  expect(guidText(padded, 4)).toBe(BALANCED_PLAN);
});

test("the power mode is the overlay on a Balanced-derived plan, and nothing on other plans", () => {
  expect(modeOf(OVERLAYS.efficiency, BALANCED_PLAN)).toBe("efficiency");
  expect(modeOf(OVERLAYS.balanced, BALANCED_PLAN)).toBe("balanced");
  expect(modeOf(OVERLAYS.performance, BALANCED_PLAN)).toBe("performance");
  expect(modeOf("3af9b8d9-7c97-431d-ad78-34a8bfea439f", BALANCED_PLAN)).toBe("balanced");
  expect(modeOf(OVERLAYS.performance, HIGH_PERFORMANCE_PLAN)).toBeNull();
  expect(modeOf(OVERLAYS.performance, null)).toBeNull();
  expect(modeOf("11111111-2222-3333-4444-555555555555", BALANCED_PLAN)).toBeNull();
});

test("energy saver wins over the legacy battery saver flag once it reported", () => {
  expect(saverOf(null, false)).toBe(false);
  expect(saverOf(null, true)).toBe(true);
  expect(saverOf(0, true)).toBe(false);
  expect(saverOf(1, false)).toBe(true);
  expect(saverOf(2, false)).toBe(true);
});

test("the saver is known the moment the watch starts, before any notification", () => {
  const seen: boolean[] = [];
  const stop = watchPower(() => {}, (on) => seen.push(on));
  try {
    expect(seen.length).toBe(1);
    expect(typeof seen[0]).toBe("boolean");
  } finally {
    stop();
  }
});

// Nothing below restarts or shuts down: InitiateShutdownW is replaced by a recorder.
const SHUTDOWN_PRIVILEGE = "SeShutdownPrivilege";

test("restart and shut down ask Windows with the shutdown privilege enabled for the call only", () => {
  const before = privilegeEnabled(SHUTDOWN_PRIVILEGE);
  expect(before).not.toBeNull();
  const calls: { flags: number; reason: number; enabled: boolean | null }[] = [];
  const record = (error: number) => (flags: number, reason: number) => {
    calls.push({ flags, reason, enabled: privilegeEnabled(SHUTDOWN_PRIVILEGE) });
    return error;
  };
  expect(endSession("restart", false, record(0))).toBe("started");
  // ERROR_ACCESS_DENIED: any refusal but the one about other accounts.
  expect(endSession("shutDown", false, record(5))).toBe("failed");
  // SHUTDOWN_RESTART; SHUTDOWN_POWEROFF, hybrid (SHUTDOWN_HYBRID) while Fast Startup is on; "Other (Planned)".
  expect(calls).toEqual([
    { flags: 0x4, reason: 0x80000000, enabled: true },
    { flags: 0x8 | (fastStartup() ? 0x200 : 0), reason: 0x80000000, enabled: true },
  ]);
  // Never SHUTDOWN_FORCE_OTHERS / SHUTDOWN_FORCE_SELF: apps are asked and can refuse.
  for (const call of calls) expect(call.flags & 0x3).toBe(0);
  expect(privilegeEnabled(SHUTDOWN_PRIVILEGE)).toBe(before);
});

test("another account signed in is told apart, and only a confirmed call goes past it, still asking this account's apps", () => {
  const flags: number[] = [];
  // ERROR_SHUTDOWN_USERS_LOGGED_ON without SHUTDOWN_FORCE_OTHERS, as Windows answers with someone else signed in.
  const windows = (f: number) => (flags.push(f), f & 0x1 ? 0 : 1191);
  expect(endSession("restart", false, windows)).toBe("othersSignedIn");
  expect(endSession("restart", true, windows)).toBe("started");
  expect(endSession("shutDown", false, windows)).toBe("othersSignedIn");
  expect(endSession("shutDown", true, windows)).toBe("started");
  const hybrid = fastStartup() ? 0x200 : 0;
  expect(flags).toEqual([0x4, 0x4 | 0x1, 0x8 | hybrid, 0x8 | hybrid | 0x1]);
  // SHUTDOWN_FORCE_SELF never.
  for (const f of flags) expect(f & 0x2).toBe(0);
  // Confirmed, yet refused for another reason: not mistaken for the other accounts again.
  expect(endSession("restart", true, () => 1115 /* ERROR_SHUTDOWN_IN_PROGRESS */)).toBe("failed");
});

test("a privilege the token does not hold runs nothing", () => {
  let ran = false;
  expect(privilegeEnabled("SeTcbPrivilege")).toBeNull();
  expect(withPrivilege("SeTcbPrivilege", () => (ran = true))).toBe(false);
  expect(withPrivilege("NoSuchPrivilege", () => (ran = true))).toBe(false);
  expect(ran).toBe(false);
});

test("plans compare by id, name and active", () => {
  const a = [{ id: BALANCED_PLAN, name: "Equilibrado", active: true }];
  expect(samePlans(a, [{ ...a[0]! }])).toBe(true);
  expect(samePlans(a, [{ ...a[0]!, active: false }])).toBe(false);
  expect(samePlans(a, [{ ...a[0]!, name: "Balanced" }])).toBe(false);
  expect(samePlans(a, [])).toBe(false);
});

test("do not disturb is any profile but Unrestricted the shell has in force", () => {
  expect(dndOf(bytes(0, 0, 0, 0))).toBe(false);
  expect(dndOf(bytes(1, 0, 0, 0))).toBe(true);
  expect(dndOf(bytes(2, 0, 0, 0))).toBe(true);
  expect(dndOf(bytes(3, 0, 0, 0))).toBeNull();
  expect(dndOf(bytes(1, 0, 0))).toBeNull();
  expect(dndOf(bytes())).toBeNull();
});
