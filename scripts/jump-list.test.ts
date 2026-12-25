import { afterAll, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { JumpListData, JumpRow } from "../src/native/shell-core";
import * as worker from "../src/services/shell-worker";
import type { JumpJob } from "../src/services/shell-worker";

// The thread that keeps the lists, played here: every job is recorded and answered by `answer`.
const real = { ...worker };
const jobs: JumpJob[] = [];
let answer: (job: JumpJob) => unknown = () => "";
mock.module("../src/services/shell-worker", () => ({
  ...real,
  jumpJob: (job: JumpJob) => {
    jobs.push(job);
    return Promise.resolve(answer(job));
  },
}));
const { readJumpList } = await import("../src/native/jump-list");
afterAll(() => void mock.module("../src/services/shell-worker", () => real));

const row = (label: string, at: number): JumpRow => ({ label, iconPath: `c:\\${label}.txt`, iconIndex: null, icon: null, pinned: false, pinnable: true, id: `c:\\${label}.txt`, row: at });
const listOf = (...rows: JumpRow[]): JumpListData => ({ appId: "Test.App", categories: [{ kind: "recent", title: "", items: rows }] });

test("a list read too late leaves the menu without it, and is freed once it lands", async () => {
  jobs.length = 0;
  let land!: (data: JumpListData) => void;
  const freed = new Promise<number>((resolve) => {
    answer = (job) => {
      if (job.op === "jumpList") return new Promise((done) => (land = done));
      if (job.op === "jumpRelease") resolve(job.list);
    };
  });
  expect(await readJumpList({ appId: "Test.App" }, 16, 20)).toBeNull();
  const asked = jobs[0] as Extract<JumpJob, { op: "jumpList" }>;
  land(listOf(row("a", 0)));
  expect(await freed).toBe(asked.list);
}, 2_000);

test("pinning an item whose list went with a stopped worker pins that item of the list read again", async () => {
  jobs.length = 0;
  answer = (job) => (job.op === "jumpList" ? listOf(row("a", 0), row("b", 1)) : false);
  const list = (await readJumpList({ appId: "Test.App" }, 16))!;
  // Only the list read again is kept now, with "b" first.
  const lists = new Map<number, string[]>();
  const pinned: string[] = [];
  answer = (job) => {
    if (job.op === "jumpList") {
      lists.set(job.list, ["b", "a"]);
      return listOf(row("b", 0), row("a", 1));
    }
    if (job.op === "jumpRelease") return void lists.delete(job.list);
    if (job.op !== "jumpPin" || !lists.has(job.list)) return false;
    pinned.push(`${job.pin ? "pin" : "unpin"} ${lists.get(job.list)![job.row]}`);
    return true;
  };
  await list.categories[0]!.items[1]!.togglePin();
  expect(pinned).toEqual(["pin b"]);
  expect(lists.size).toBe(0);
}, 2_000);

test("the shell worker reads jump lists itself, from the source text it is built of", () => {
  // In a process of its own, where this thread cannot read one: an answer comes from the worker.
  const result = Bun.spawnSync(
    [
      process.execPath,
      "-e",
      `
      import { mock } from "bun:test";
      import * as here from "./src/native/shell-here.ts";
      mock.module("./src/native/shell-here.ts", () => ({ ...here, jumpListsHere: () => { throw new Error("read on the dock's thread"); } }));
      const { jumpJob } = await import("./src/services/shell-worker.ts");
      const list = await jumpJob({ op: "jumpList", list: 1, target: { appId: "WindowsBar.Tests.NoSuchApp" }, px: 16 });
      const open = await jumpJob({ op: "jumpOpen", list: 2, row: 0 });
      console.log(JSON.stringify({ list, open }));
      process.exit(0);`,
    ],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env }, stdout: "pipe", stderr: "pipe", timeout: 15_000 },
  );
  const out = new TextDecoder().decode(result.stdout).trim();
  if (!out) throw new Error(new TextDecoder().decode(result.stderr));
  expect(JSON.parse(out)).toEqual({ list: { appId: "WindowsBar.Tests.NoSuchApp", categories: [] }, open: false });
}, 30_000);
