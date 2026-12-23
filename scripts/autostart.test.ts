import { afterAll, expect, mock, test } from "bun:test";
import * as ffi from "../src/native/ffi";
import * as proc from "../src/runtime/proc";

// Nothing here may reach the user's logon task: schtasks is looked up in a folder that does not
// exist, and the processes and the registry are fakes besides.
const realFfi = { ...ffi };
const realProc = { ...proc };
const running: { args: readonly string[]; end: () => void }[] = [];
let task = false;
/** schtasks verbs that fail, as when Task Scheduler refuses. */
const refused = new Set<string>();
let runEntryRemovals = 0;
mock.module("../src/runtime/proc", () => ({
  ...realProc,
  output: (args: readonly string[]) =>
    new Promise((resolve) =>
      running.push({
        args,
        end: () => {
          if ([...refused].some((verb) => args.includes(verb))) return resolve({ code: 1, stdout: "" });
          if (args.includes("/Query")) return resolve({ code: task ? 0 : 1, stdout: "" });
          task = args.includes("/Create");
          resolve({ code: 0, stdout: "" });
        },
      }),
    ),
}));
mock.module("../src/native/ffi", () => ({ ...realFfi, dlopen: () => ({ symbols: { RegGetValueW: () => 2, RegDeleteKeyValueW: () => (runEntryRemovals++, 0) } }) }));
const root = process.env.SystemRoot;
process.env.SystemRoot = "Z:\\no-such-windows";
const { setAutostart } = await import("../src/services/autostart");
if (root === undefined) delete process.env.SystemRoot;
else process.env.SystemRoot = root;
mock.module("../src/native/ffi", () => realFfi);
afterAll(() => void mock.module("../src/runtime/proc", () => realProc));

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("start with Windows turned on and off in a row ends off, whichever schtasks is faster", async () => {
  const changes = [setAutostart(true), setAutostart(false)];
  await settle();
  // The last process started ends first, as a quick /Delete does beside a slow /Create.
  while (running.length) {
    running.pop()!.end();
    await settle();
  }
  await Promise.all(changes);
  expect(task).toBe(false);
});

test("a task Windows refuses to create reaches the caller and leaves the old Run entry", async () => {
  refused.add("/Create");
  runEntryRemovals = 0;
  try {
    const change = setAutostart(true);
    await settle();
    running.pop()!.end();
    await expect(change).rejects.toThrow("/Create");
    expect(runEntryRemovals).toBe(0);
  } finally {
    refused.clear();
  }
});
