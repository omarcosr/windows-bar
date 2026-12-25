import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Four freezes of the JS thread, each after a pause the stall log sees as normal: a native call that
// waits, a labelled task that computes, a computation nothing labels, and a poller's tick. They compute
// for an amount of CPU time: on a busy machine the thread gets only a share of the clock's.
const freezes = `
  import { dlopen, labelTask } from "./src/native/ffi.ts";
  import { exitApp } from "./src/services/exit.ts";
  import { createPoller } from "./src/services/poller.ts";
  import { watchStalls } from "./src/services/stall-log.ts";
  const kernel32 = dlopen("kernel32.dll", { Sleep: { args: ["u32"], returns: "void" } }).symbols;
  const used = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
  const compute = (ms) => { const end = used() + ms; while (used() < end); };
  watchStalls();
  await Bun.sleep(400);
  kernel32.Sleep(700);
  await Bun.sleep(400);
  labelTask("test computation", () => compute(1000));
  await Bun.sleep(400);
  compute(1000);
  await Bun.sleep(400);
  let ticks = 0;
  const release = createPoller(50, function slowTick() { if (!ticks++) compute(1000); }).acquire();
  await Bun.sleep(400);
  release();
  exitApp(0);
`;

test("each stall says what held the JS thread and whether it computed or waited", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-stalls-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", freezes], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    });
    expect(result.exitCode).toBe(0);
    const file = join(appData, "windows-bar", "stalls.log");
    expect(existsSync(file)).toBe(true);
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    const stamp = String.raw`^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \d+ ms: `;
    const cpu = String.raw`JS thread CPU (\d+) ms of (\d+) \((busy|partly busy|waiting)\), process CPU \d+ ms, `;
    /** The line's CPU time, after checking that its word for it fits its numbers. */
    const cpuOf = (line: string) => {
      const [, ms, interval, word] = line.match(new RegExp(stamp + cpu))!;
      const share = Number(ms) / Number(interval);
      // The log words the share before it rounds the two numbers.
      if (Math.abs(share - 0.75) > 0.01 && Math.abs(share - 0.25) > 0.01) expect(word).toBe(share > 0.75 ? "busy" : share < 0.25 ? "waiting" : "partly busy");
      return Number(ms);
    };
    const [sleep, task, unlabelled, poller] = lines as [string, string, string, string];

    const slept = sleep.match(/held by native kernel32!Sleep (\d+) ms at \S/);
    expect(slept).not.toBeNull();
    expect(Number(slept![1])).toBeGreaterThanOrEqual(680);
    expect(Number(slept![1])).toBeLessThan(1000);
    expect(cpuOf(sleep)).toBeLessThan(175);

    expect(task).toMatch(/, held by task test computation \d+ ms/);
    expect(cpuOf(task)).toBeGreaterThanOrEqual(950);
    expect(unlabelled).toMatch(/, no native call \(ffi\.ts\) or labelled task measured 20 ms or more$/);
    expect(cpuOf(unlabelled)).toBeGreaterThanOrEqual(950);
    expect(poller).toMatch(/held by task poller slowTick every 50 ms \d+ ms/);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 30_000);
