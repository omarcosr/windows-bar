import { expect, test } from "bun:test";
import { areaTarget, currentKey, heightMoves, newStack, openings, popPage, pushPage, relation, reservedHeight, settleAll, settlePage } from "../src/menu/panel-stack";
import { diskList, endGroup, groupProcesses, mayEnd, rankTop } from "../src/services/hardware-perf";
import { processSnapshot, type ProcessSample } from "../src/native/hardware-perf";

/** Timers on a clock the test moves. */
function fakeClock() {
  let now = 0;
  const timers: { at: number; run: () => void; on: boolean }[] = [];
  return {
    schedule(run: () => void, ms: number) {
      const timer = { at: now + ms, run, on: true };
      timers.push(timer);
      return () => (timer.on = false);
    },
    advance(ms: number) {
      now += ms;
      for (const timer of timers.filter((t) => t.on && t.at <= now)) {
        timer.on = false;
        timer.run();
      }
    },
  };
}

test("onOpened: once per opening that stays open, never after a close or for an opening overtaken", () => {
  const clock = fakeClock();
  const panel = openings(clock.schedule);
  const calls: string[] = [];
  const opened = (name: string) => () => calls.push(name);
  // Shown: once its entrance has run, and only once.
  const a = panel.next();
  panel.visible(a, 260, opened("a"));
  clock.advance(259);
  expect(calls).toEqual([]);
  clock.advance(1);
  clock.advance(5000);
  expect(calls).toEqual(["a"]);
  // Closed while it comes in.
  const b = panel.next();
  panel.visible(b, 260, opened("b"));
  clock.advance(100);
  panel.next();
  clock.advance(5000);
  // Closed before its content showed: showing afterwards counts for nothing.
  const c = panel.next();
  panel.next();
  panel.visible(c, 260, opened("c"));
  clock.advance(5000);
  // Another panel opened over it while it came in: only that one.
  const d = panel.next();
  panel.visible(d, 260, opened("d"));
  clock.advance(100);
  const e = panel.next();
  clock.advance(5000);
  panel.visible(e, 260, opened("e"));
  clock.advance(5000);
  // Its content shown twice: still once.
  const f = panel.next();
  panel.visible(f, 260, opened("f"));
  clock.advance(50);
  panel.visible(f, 140, opened("f"));
  clock.advance(5000);
  expect(calls).toEqual(["a", "e", "f"]);
  expect(panel.still(f)).toBe(true);
  expect(panel.still(e)).toBe(false);
});

test("opening a page draws it over the first, which fades out and stays drawn, hidden, for the way back", () => {
  let s = newStack();
  s = pushPage(s, "process");
  expect(s.pages).toEqual(["main", "process"]);
  expect(currentKey(s)).toBe("1:process");
  expect(s.mounted).toEqual(["0:main", "1:process"]);
  expect(s.leaving).toEqual(["0:main"]);
  expect(s.from["1:process"]).toBe(1);
  expect(relation(s, "0:main")).toBe(-1);
  expect(relation(s, "1:process")).toBe(0);
  // The current page's own transition end changes nothing.
  expect(settlePage(s, "1:process")).toBe(s);
  s = settlePage(s, "0:main");
  expect(s.leaving).toEqual([]);
  expect(s.mounted).toEqual(["0:main", "1:process"]);
  // The page already shown opens nothing.
  expect(pushPage(s, "process")).toBe(s);
  // Back: the first page comes back as it was drawn (nothing mounts), the closed one fades out and goes.
  s = popPage(s);
  expect(s.mounted).toEqual(["0:main", "1:process"]);
  expect(s.leaving).toEqual(["1:process"]);
  expect(relation(s, "1:process")).toBe(1);
  s = settlePage(s, "1:process");
  expect(s.mounted).toEqual(["0:main"]);
  expect(s.leaving).toEqual([]);
});

test("going back half-way turns the same two pages around instead of drawing new ones", () => {
  let s = pushPage(newStack(), "process");
  s = popPage(s);
  expect(s.pages).toEqual(["main"]);
  expect(s.mounted).toEqual(["0:main", "1:process"]);
  expect(s.leaving).toEqual(["1:process"]);
  expect(s.from["0:main"]).toBeUndefined();
  expect(relation(s, "1:process")).toBe(1);
  expect(relation(s, "0:main")).toBe(0);
  // Opened again while it fades out: it turns around too.
  s = pushPage(s, "process");
  expect(s.mounted).toEqual(["0:main", "1:process"]);
  expect(s.leaving).toEqual(["0:main"]);
});

test("several pages back: those hidden under the shown one go at once, the shown one fades; never past the first", () => {
  let s = settlePage(pushPage(newStack(), "process"), "0:main");
  s = settlePage(pushPage(s, "confirm"), "1:process");
  expect(s.mounted).toEqual(["0:main", "1:process", "2:confirm"]);
  s = popPage(s, 2);
  expect(s.pages).toEqual(["main"]);
  expect(s.mounted).toEqual(["0:main", "2:confirm"]);
  expect(s.leaving).toEqual(["2:confirm"]);
  expect(s.from["0:main"]).toBeUndefined();
  expect(relation(s, "2:confirm")).toBe(1);
  expect(popPage(s, 5).pages).toEqual(["main"]);
  expect(popPage(s)).toBe(s);
  expect(settleAll(pushPage(s, "x"))).toEqual({ pages: ["main", "x"], mounted: ["0:main", "1:x"], leaving: [], from: {} });
});

test("going back exactly as the height starts moving leaves no move to wait for", () => {
  // Main shows 300; the opened page is measured at 480: the area moves up to it.
  expect(heightMoves(300, 480, 300)).toBe(true);
  // Back before a frame showed any of it: the target is the height shown, Tarve starts no track.
  expect(heightMoves(480, 300, 300)).toBe(false);
  expect(reservedHeight(480, false, [300, 300])).toBe(0);
  // Back after it started: it turns around, and its end comes.
  expect(heightMoves(480, 300, 352)).toBe(true);
  // Nothing to move from: the first height the area takes.
  expect(heightMoves(0, 300, 0)).toBe(false);
});

test("the area heads for the new page's height once measured, and the window keeps the tallest until all settles", () => {
  // Main measured 300; the opened page is drawn but not measured yet: the area holds 300.
  let target = areaTarget(300, undefined);
  expect(target).toBe(300);
  let reserve = reservedHeight(0, true, [target, 300, undefined]);
  expect(reserve).toBe(300);
  // Measured at 480: the area moves up to it, the window grows first.
  target = areaTarget(target, 480);
  reserve = reservedHeight(reserve, true, [target, 300, 480]);
  expect([target, reserve]).toEqual([480, 480]);
  // Back half-way: the area turns towards 300 from where it is; the window stays tall until it arrives.
  target = areaTarget(target, 300);
  reserve = reservedHeight(reserve, true, [target, 300]);
  expect([target, reserve]).toEqual([300, 480]);
  // Settled: the window takes the content's size again.
  expect(reservedHeight(reserve, false, [300])).toBe(0);
});

test("the disk list: fixed, removable, network, each by letter; removable only once it answered", () => {
  const roots = [
    { root: "E:\\", kind: "removable" as const },
    { root: "Z:\\", kind: "network" as const },
    { root: "D:\\", kind: "fixed" as const },
    { root: "C:\\", kind: "fixed" as const },
    { root: "F:\\", kind: "removable" as const },
    { root: "G:\\", kind: "removable" as const },
    { root: "Y:\\", kind: "network" as const },
  ];
  const volumes = new Map([
    ["C:\\", { label: "Windows", free: 100, total: 400 }],
    ["D:\\", null],
    ["E:\\", { label: "", free: 5, total: 16 }],
    ["F:\\", null],
    ["Y:\\", { label: "share", free: 0, total: 0 }],
  ]);
  const list = diskList(roots, volumes, "C:\\");
  expect(list.map((d) => [d.letter, d.kind, d.state])).toEqual([
    ["C:", "fixed", "ready"],
    ["D:", "fixed", "unavailable"],
    ["E:", "removable", "ready"],
    ["Y:", "network", "unavailable"],
    ["Z:", "network", "reading"],
  ]);
  expect(list[0]).toMatchObject({ label: "Windows", free: 100, total: 400, system: true });
  expect(list[1]).toMatchObject({ free: 0, total: 0, system: false });
  // Silent past the stall time: not responding; an answer that comes later shows as any other.
  const silent = diskList(roots, volumes, "C:\\", new Set(["Z:\\", "G:\\"]));
  expect(silent.map((d) => [d.letter, d.state])).toEqual([["C:", "ready"], ["D:", "unavailable"], ["E:", "ready"], ["Y:", "unavailable"], ["Z:", "stalled"]]);
  volumes.set("Z:\\", { label: "nas", free: 1, total: 4 });
  expect(diskList(roots, volumes, "C:\\", new Set()).at(-1)).toMatchObject({ letter: "Z:", state: "ready", label: "nas" });
});

const sample = (pid: number, name: string, cpuTime: number, privateBytes: number, created = 1n): ProcessSample => ({ pid, name, created, cpuTime: BigInt(cpuTime), privateBytes });

test("the top list groups processes by image name, without the idle process or Memory Compression", () => {
  const first = [sample(0, "", 1000, 0), sample(4, "System", 10, 1), sample(10, "chrome.exe", 100, 300), sample(11, "Chrome.exe", 50, 200), sample(20, "code.exe", 10, 900), sample(30, "Memory Compression", 0, 5000)];
  const one = groupProcesses(first, new Map());
  // No previous sample: memory only.
  expect(one.cpu).toBeNull();
  expect(rankTop(one.ram, 6, (pid) => `p${pid}`)).toEqual([
    { name: "code", path: "p20", count: 1, value: 900 },
    { name: "chrome", path: "p10", count: 2, value: 500 },
    { name: "System", path: "p4", count: 1, value: 1 },
  ]);
  // 1000 units pass: idle 500, chrome 300 + 100, code 100.
  const second = [sample(0, "", 1500, 0), sample(4, "System", 10, 1), sample(10, "chrome.exe", 400, 300), sample(11, "Chrome.exe", 150, 200), sample(20, "code.exe", 110, 900), sample(30, "Memory Compression", 0, 5000)];
  const two = groupProcesses(second, one.times);
  const top = rankTop(two.cpu!, 2, () => "");
  expect(top).toEqual([
    { name: "chrome", path: "", count: 2, value: 40 },
    { name: "code", path: "", count: 1, value: 10 },
  ]);
  // A reused pid (another creation time) brings no CPU from the old process.
  const third = groupProcesses([sample(0, "", 1600, 0), sample(20, "code.exe", 5000, 900, 2n)], two.times);
  expect(third.cpu?.get("code.exe")?.value ?? 0).toBe(0);
});

test("ending a process: only the one sampled (creation time and image), never one Windows needs or the dock", () => {
  const sampled = { pid: 4242, name: "app.exe", created: 100n };
  const app = { created: 100n, image: "C:\\Apps\\App.exe" };
  expect(mayEnd(sampled, app, 1)).toBe("end");
  // The pid reused by a process created since: the one sampled has exited.
  expect(mayEnd(sampled, { ...app, created: 101n }, 1)).toBe("gone");
  // Another image under that pid, created at the same moment.
  expect(mayEnd(sampled, { ...app, image: "C:\\Windows\\explorer.exe" }, 1)).toBe("keep");
  // Windows' own, even when it is the one sampled.
  expect(mayEnd({ ...sampled, name: "sihost.exe" }, { ...app, image: "C:\\Windows\\System32\\sihost.exe" }, 1)).toBe("keep");
  // Nothing read on the handle (a process without an image: System, Registry).
  expect(mayEnd(sampled, { created: 0n, image: "" }, 1)).toBe("keep");
  // The dock itself.
  expect(mayEnd(sampled, app, 4242)).toBe("keep");
});

test("a pid reused since the sample: the process now under it goes on running; one that exited by itself is no failure", async () => {
  // A process of the test's own, never one of the user's.
  const child = Bun.spawn(["ping", "-n", "60", "127.0.0.1"], { stdout: "ignore", stderr: "ignore" });
  const running = (created: bigint) => processSnapshot().some((p) => p.pid === child.pid && p.created === created);
  const seen = processSnapshot().find((p) => p.pid === child.pid)!;
  const sampled = { name: seen.name, pids: [child.pid], created: [seen.created], value: 0 };
  try {
    expect(seen.name.toLowerCase()).toBe("ping.exe");
    // The sample saw another process under that pid, created earlier: that one is gone.
    expect(endGroup({ ...sampled, created: [seen.created - 1n] })).toEqual({ ended: 0, gone: 1, failed: 0 });
    // Another image, created at the same moment: kept.
    expect(endGroup({ ...sampled, name: "notepad.exe" })).toEqual({ ended: 0, gone: 0, failed: 1 });
    expect(running(seen.created)).toBe(true);
    // The very process sampled: ended through the handle that checked it.
    expect(endGroup(sampled)).toEqual({ ended: 1, gone: 0, failed: 0 });
  } finally {
    child.kill();
  }
  // Asked again once it has exited: gone, not a failure.
  await child.exited;
  expect(endGroup(sampled)).toEqual({ ended: 0, gone: 1, failed: 0 });
});
