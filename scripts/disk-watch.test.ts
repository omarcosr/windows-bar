import { afterAll, expect, jest, mock, test } from "bun:test";
import * as native from "../src/native/hardware-perf";

// One fixed drive whose free space the test sets, as another program's writes change it: no shell event comes.
const real = { ...native };
const drive = { free: 600, total: 1000, hang: false };
let reads = 0;
mock.module("../src/native/hardware-perf", () => ({
  ...real,
  driveRoots: () => [{ root: "C:\\", kind: "fixed" }],
  systemDriveRoot: () => "C:\\",
  readVolume: () => {
    reads++;
    return drive.hang ? new Promise(() => {}) : Promise.resolve({ label: "", free: drive.free, total: drive.total });
  },
}));
const { disks, diskWatch } = await import("../src/services/hardware-perf");
afterAll(() => {
  jest.useRealTimers();
  mock.module("../src/native/hardware-perf", () => real);
});

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

test("the disks panel follows what a program writes while it is open, and reads nothing once closed", async () => {
  jest.useFakeTimers();
  const release = diskWatch.acquire();
  await flush();
  expect(disks.list[0]?.free).toBe(600);
  drive.free = 400;
  jest.advanceTimersByTime(2000);
  await flush();
  expect(disks.list[0]?.free).toBe(400);
  release();
  const asked = reads;
  drive.free = 300;
  jest.advanceTimersByTime(10_000);
  await flush();
  expect(reads).toBe(asked);
  expect(disks.list[0]?.free).toBe(400);
});

test("a drive still answering is not asked again, however long the panel stays open", async () => {
  jest.useFakeTimers();
  drive.hang = true;
  const release = diskWatch.acquire();
  await flush();
  const asked = reads;
  jest.advanceTimersByTime(20_000);
  await flush();
  expect(reads).toBe(asked);
  release();
});
