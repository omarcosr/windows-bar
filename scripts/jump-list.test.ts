import { afterAll, expect, mock, test } from "bun:test";
import * as bunFfi from "bun:ffi";
import { fileURLToPath } from "node:url";
import * as core from "../src/native/shell-core";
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

test("a packaged app's task shows its name and picture and starts the app with its arguments; a Win32 task stays as it was", () => {
  const ffi = { ...bunFfi, FfiUnsupported: class extends Error {} } as never;
  const com = core.comHelpers(ffi);
  const { guid, pkey, vcall, release } = com;
  com.ensureCom();
  const oleaut32 = bunFfi.dlopen("oleaut32.dll", { SysAllocString: { args: ["ptr"], returns: "ptr" }, SysFreeString: { args: ["ptr"], returns: "void" } }).symbols;
  const text = (s: string) => Buffer.from(`${s}\0`, "utf16le");
  const create = (clsid: string, iid: string) => {
    const out = new BigUint64Array(1);
    expect(com.ole32.CoCreateInstance(guid(clsid), null, 1, guid(iid), new Uint8Array(out.buffer))).toBe(0);
    return Number(out[0]);
  };
  const IID_IObjectArray = "92CA9DCD-5622-4BBA-A805-5E9F541BD8C9";
  const PKEY_Title = pkey("F29F85E0-4FF9-1068-AB91-08002B27B3D9", 2);
  const aumidKey = (pid: number) => pkey("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", pid);

  /** A task link as an app commits it; `bstr` titles are written as Windows.UI.StartScreen.JumpList writes a packaged app's. */
  const link = (path: string, args: string, icon: string, props: [Uint8Array, string][], bstr = false) => {
    const obj = create("00021401-0000-0000-C000-000000000046", "000214F9-0000-0000-C000-000000000046");
    // IShellLinkW: SetPath slot 20, SetArguments 11, SetIconLocation 17.
    vcall(obj, 20, ["ptr"], text(path));
    if (args) vcall(obj, 11, ["ptr"], text(args));
    if (icon) vcall(obj, 17, ["ptr", "i32"], text(icon), 0);
    const out = new BigUint64Array(1);
    vcall(obj, 0, ["ptr", "ptr"], guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), new Uint8Array(out.buffer));
    const store = Number(out[0]);
    for (const [key, value] of props) {
      const asBstr = bstr && key === PKEY_Title;
      const chars = text(value);
      const pointer = asBstr ? Number(oleaut32.SysAllocString(chars)) : bunFfi.ptr(chars);
      const variant = new Uint8Array(24);
      new DataView(variant.buffer).setUint16(0, asBstr ? 8 /* VT_BSTR */ : 31 /* VT_LPWSTR */, true);
      new DataView(variant.buffer).setBigUint64(8, BigInt(pointer), true);
      // IPropertyStore::SetValue: slot 6.
      expect(vcall(store, 6, ["ptr", "ptr"], key, variant)).toBe(0);
      if (asBstr) oleaut32.SysFreeString(pointer as never);
    }
    vcall(store, 7, []);
    release(store);
    return obj;
  };

  const family = "MicrosoftWindows.Client.Core_cw5n1h2txyewy";
  const app = `${family}!App`;
  const resource = "ms-resource://MicrosoftWindows.Client.Core/Taskbar/Resources/RequestingAttentionText";
  const notepad = `${process.env.SystemRoot}\\System32\\notepad.exe`;
  // The title names the package version that committed the list, no longer the one installed.
  const packaged = link(`${process.env.USERPROFILE}\\Desktop\\${app}`, "", "", [
    [PKEY_Title, `@{MicrosoftWindows.Client.Core_1.0.0.0_x64__cw5n1h2txyewy?${resource}}`],
    [aumidKey(5), app],
    [aumidKey(20), "mode=7"],
    [aumidKey(29), "ms-appx:///Assets/Square44x44Logo.png"],
  ], true);
  const win32 = link(notepad, "/a", notepad, [[PKEY_Title, "Win32 task"]]);

  const appId = "WindowsBar.Tests.PackagedTasks";
  // ICustomDestinationList: SetAppID 3, BeginList 4, AddUserTasks 7, CommitList 8, DeleteList 10.
  const list = create("77F10CF0-3DB5-4966-B520-B7C54FD35ED6", "6332DEBF-87B5-4670-90C0-5E57B408A49E");
  const tasks = create("2D3468C1-36A7-43B6-AC24-D3F02FD9607A", "5632B1A4-E38A-400A-928A-D4CD63230295");
  try {
    vcall(list, 3, ["ptr"], text(appId));
    const slots = new Uint32Array(1);
    const removed = new BigUint64Array(1);
    expect(vcall(list, 4, ["ptr", "ptr", "ptr"], new Uint8Array(slots.buffer), guid(IID_IObjectArray), new Uint8Array(removed.buffer))).toBe(0);
    release(Number(removed[0]));
    // IObjectCollection::AddObject: slot 5.
    vcall(tasks, 5, ["ptr"], packaged);
    vcall(tasks, 5, ["ptr"], win32);
    expect(vcall(list, 7, ["ptr"], tasks)).toBe(0);
    expect(vcall(list, 8, [])).toBe(0);

    // What a click on a row starts, without starting it: ActivateApplication, or the link's default verb.
    const started: string[] = [];
    const wide = (value: unknown) => (value as Buffer).toString("utf16le").replace(/\0.*$/s, "");
    const watched = {
      ...com,
      vcall: (obj: never, index: number, args: string[], ...values: unknown[]) => {
        if (index === 3 && args.join() === "ptr,ptr,u32,ptr") return started.push(`activate ${wide(values[0])} ${wide(values[1])}`), 0;
        const info = values[0];
        if (index === 4 && args.join() === "ptr" && info instanceof Uint8Array && info.byteLength === 56 && new DataView(info.buffer, info.byteOffset).getUint32(0, true) === 56) return started.push("default verb"), 0;
        return vcall(obj, index, args, ...values);
      },
    };
    const identity = core.shellIdentity(ffi, com);
    const jumps = core.jumpLists(ffi, watched as never, identity, core.shellIcons(ffi, com));
    const data = jumps.readJumpList(1, { appId }, 16);
    try {
      expect(data.categories.map((c) => c.kind)).toEqual(["tasks"]);
      const [first, second] = data.categories[0]!.items;
      const name = identity.indirect(`@{${process.env.SystemRoot}\\SystemApps\\${family}\\resources.pri?${resource}}`);
      expect(name).not.toStartWith("@");
      expect(first!.label).toBe(name);
      expect(first!.iconPath).toMatch(/\\Assets\\Square44x44Logo[^\\]*\.png$/i);
      expect(first!.icon && first!.icon.width > 0 && first!.icon.width <= 16).toBe(true);
      expect({ ...second, icon: !!second!.icon }).toEqual({ label: "Win32 task", iconPath: notepad, iconIndex: 0, icon: true, pinned: false, pinnable: false, id: `${notepad}|/a`.toLowerCase(), row: 1 });
      jumps.openJumpItem(1, first!.row);
      jumps.openJumpItem(1, second!.row);
      expect(started).toEqual([`activate ${app} mode=7`, "default verb"]);
    } finally {
      jumps.releaseJumpList(1);
    }
  } finally {
    vcall(list, 10, ["ptr"], text(appId));
    for (const obj of [tasks, list, packaged, win32]) release(obj);
  }
}, 30_000);
