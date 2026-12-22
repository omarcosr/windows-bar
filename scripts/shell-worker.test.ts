import { afterAll, expect, mock, test } from "bun:test";
import * as here from "../src/native/shell-here";

// A worker that never answers, and lookups on the dock's thread of which one fails.
const real = { ...here };
const realWorker = globalThis.Worker;
let worker: { onerror?: (event: { message: string }) => void } = {};
globalThis.Worker = class {
  constructor() {
    worker = this as never;
  }
  unref() {}
  postMessage() {}
  terminate() {}
} as never;
mock.module("../src/native/shell-here", () => ({
  iconsHere: () => ({}),
  identityHere: () => ({
    programOfAppId: (id: string) => {
      if (id === "bad") throw new Error("lookup failed");
      return `c:\\${id}.exe`;
    },
  }),
}));
// An instance of its own: another test may have loaded the module with the real worker.
const path = "../src/services/shell-worker?no-answer";
const { programs } = (await import(path)) as typeof import("../src/services/shell-worker");
globalThis.Worker = realWorker;
afterAll(() => void mock.module("../src/native/shell-here", () => real));

test("when the worker dies, a lookup that fails does not leave the others without an answer", async () => {
  const answers = Promise.all([programs.wait("bad"), programs.wait("good")]);
  worker.onerror!({ message: "died" });
  expect(await answers).toEqual(["", "c:\\good.exe"]);
}, 2_000);
