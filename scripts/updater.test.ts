import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import * as core from "@tarve/core";

// The release feed and the installer: each request ends when the test says so, nothing is installed.
const real = { ...core };
const requests: { answer: (version?: string) => void; fail: () => void }[] = [];
let installed = "";
let installs: boolean[] = [];
let refuses: (rollback: boolean) => boolean = () => false;
const request = <T>(value: (version: string) => T) =>
  new Promise<T>((resolve, reject) => requests.push({ answer: (version = "2.0.0") => resolve(value(version)), fail: () => reject(new Error("offline")) }));
mock.module("@tarve/core", () => ({
  ...real,
  canInstallUpdate: () => true,
  checkForUpdate: () => request((version) => ({ version })),
  downloadUpdate: (update: { version: string }) => request(() => `WindowsBar-${update.version}.exe`),
  installUpdate: (file: string, options: { rollback?: boolean }) => {
    installs.push(!!options.rollback);
    if (refuses(!!options.rollback)) throw new Error("cannot install");
    installed = file;
  },
}));
const { checkNow, updateNow, updater } = await import("../src/services/updater");
const { config } = await import("../src/config");
const autoUpdate = config.autoUpdate;
const execPath = process.execPath;
// An installed copy, not bun running the source.
Object.defineProperty(process, "execPath", { value: "C:\\WindowsBar\\WindowsBar.exe", configurable: true });
afterAll(() => {
  Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
  config.autoUpdate = autoUpdate;
  mock.module("@tarve/core", () => real);
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
const answer = async (version?: string) => {
  await settle();
  requests.shift()!.answer(version);
  await settle();
};
const fail = async () => {
  await settle();
  requests.shift()!.fail();
  await settle();
};

beforeEach(() => {
  config.autoUpdate = true;
  installed = "";
  installs = [];
  refuses = () => false;
  updater.status = "idle";
});

test("a downloaded update stays ready when a later check fails or finds the same release", async () => {
  void checkNow();
  await answer();
  await answer();
  expect(updater.status).toBe("ready");
  void checkNow();
  await fail();
  expect(updater.status).toBe("ready");
  config.autoUpdate = false;
  void checkNow();
  await answer();
  expect(updater.status).toBe("ready");
  expect(requests).toHaveLength(0);
  // A newer release takes its place.
  void checkNow();
  await answer("3.0.0");
  expect(updater.status).toBe("available");
  expect(updater.version).toBe("3.0.0");
});

test("a check that fails with nothing downloaded is an error", async () => {
  void checkNow();
  await fail();
  expect(updater.status).toBe("error");
});

test("--update during the automatic check installs what it downloads", async () => {
  void checkNow();
  await settle();
  void updateNow();
  await answer();
  expect(requests).toHaveLength(1);
  await answer();
  expect(installed).toBe("WindowsBar-2.0.0.exe");
});

test("an update goes back to the version before when it does not start, where that can run", async () => {
  const ready = async () => {
    updater.status = "idle";
    void updateNow();
    await answer();
    await answer();
  };
  await ready();
  expect(installs).toEqual([true]);
  installs = [];
  refuses = (rollback) => rollback;
  await ready();
  expect(installs).toEqual([true, false]);
  expect(installed).toBe("WindowsBar-2.0.0.exe");
  refuses = () => true;
  await ready();
  expect(updater.status).toBe("error");
  expect(updater.error).toBe("cannot install");
});
