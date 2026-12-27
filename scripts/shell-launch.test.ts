import { expect, test } from "bun:test";
import { shellExecutePool, type ShellWorker } from "../src/native/desktop";

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

/** Workers that record what they start and end each start when the test says; nothing is launched. */
function fakeWorkers() {
  const started: string[] = [];
  const finish: (() => void)[] = [];
  let opened = 0;
  const open = (): ShellWorker => {
    const id = opened++;
    const worker: ShellWorker = {
      busy: false,
      async execute(_verb, file) {
        worker.busy = true;
        started.push(`${id}:${file.toString("utf16le").replace(/\0$/, "")}`);
        await new Promise<void>((resolve) => finish.push(resolve));
        worker.busy = false;
        return 42n;
      },
      wait() {},
    };
    return worker;
  };
  return { open, started, finish, opened: () => opened };
}

test("a start still under way holds up no later one, and starts go out in the order asked", async () => {
  const fake = fakeWorkers();
  const pool = shellExecutePool(fake.open);
  const slow = pool.execute(wide("open"), wide("ms-settings:"), null);
  const next = pool.execute(wide("open"), wide("charmap.exe"), null);
  expect(fake.started).toEqual(["0:ms-settings:", "1:charmap.exe"]);
  fake.finish[1]!();
  expect(await next).toBe(42n);
  // A worker that is done takes the next start; the slow one is still inside its own.
  const third = pool.execute(wide("open"), wide("notepad.exe"), null);
  expect(fake.started[2]).toBe("1:notepad.exe");
  expect(fake.opened()).toBe(2);
  fake.finish[0]!();
  fake.finish[2]!();
  expect(await Promise.all([slow, third])).toEqual([42n, 42n]);
});
