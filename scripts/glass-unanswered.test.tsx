import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppHandle } from "@tarve/core";
import { ownProcess } from "./own-process";
import { windowThreadId } from "./window-thread";

/**
 * The window thread held up past Tarve's 10 s, as the bar's was on 2026-12-26 (docs/tarve-gaps.md);
 * here another process suspends it. A layout asked meanwhile fails with Tarve's timeout, which it
 * reports; the glass's (`layoutAnswered`) asks again once the window draws and gets its boxes: one
 * report for the whole hold, not one per 10 s, and no error of its own.
 */
const own = ownProcess(import.meta.path);
/** Past two of Tarve's 10 s request timeouts. */
const HOLD_MS = 21_000;
let appData = "";
let app: AppHandle;
let layoutAnswered: (typeof import("../src/glass/glass-window"))["layoutAnswered"];
const reports: string[] = [];

/** Suspends this process's thread `id` from a process of its own for `ms`, once it is suspended; `resumed` comes with the exit code once it is resumed. */
async function holdThread(id: number, ms: number) {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { dlopen } = require("bun:ffi");
       const k = dlopen("kernel32.dll", {
         OpenThread: { args: ["u32", "i32", "u32"], returns: "ptr" },
         SuspendThread: { args: ["ptr"], returns: "u32" },
         ResumeThread: { args: ["ptr"], returns: "u32" },
         CloseHandle: { args: ["ptr"], returns: "i32" },
       }).symbols;
       const thread = k.OpenThread(0x2 /* THREAD_SUSPEND_RESUME */, 0, ${id});
       if (!thread || k.SuspendThread(thread) === 0xffffffff) process.exit(1);
       process.stdout.write("held\\n");
       Bun.sleepSync(${ms});
       k.ResumeThread(thread);
       k.CloseHandle(thread);`,
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  const reader = child.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  if (!new TextDecoder().decode(value).includes("held")) throw new Error("the window thread was not suspended");
  return { resumed: child.exited };
}

beforeAll(async () => {
  if (!own) return;
  appData = mkdtempSync(join(tmpdir(), "windowsbar-glass-unanswered-"));
  process.env.APPDATA = appData;
  const { createApp, View } = await import("@tarve/core");
  const { Window } = await import("../src/window");
  ({ layoutAnswered } = await import("../src/glass/glass-window"));
  app = createApp(
    () => (
      <Window title="glass unanswered" width={200} height={60} frameless skipTaskbar resizable={false} activation="never">
        <View id="probe" style={{ flex: 1, background: "#203040" }} />
      </Window>
    ),
    { closeBehavior: "exit", onError: ({ error, source }) => reports.push(`[${source}] ${error.message}`) },
  );
  await app.ready;
  app.setBounds({ x: -6000, y: -3000, width: 200, height: 60, physical: true });
  await new Promise((r) => setTimeout(r, 500));
}, 30_000);
afterAll(() => {
  app?.close();
  if (appData) rmSync(appData, { recursive: true, force: true });
});

test.if(own)("a layout the window thread holds up past 10 s fails in Tarve and is answered for the glass", async () => {
  const { resumed } = await holdThread(windowThreadId(), HOLD_MS);
  const started = performance.now();
  const bare = app.layoutAsync(["probe"]).then(
    () => "answered",
    (error: Error) => error.message,
  );
  const glass = layoutAnswered(app, ["probe"], app);
  expect(await bare).toBe("Native request timed out: layout");
  const boxes = await glass;
  expect(performance.now() - started).toBeGreaterThan(HOLD_MS - 500);
  expect(boxes?.probe?.borderWidth).toBeGreaterThan(0);
  expect(await resumed).toBe(0);
  expect(reports).toEqual(["[request] Native request timed out: layout", "[request] Native request timed out: layout"]);
}, 30_000);
