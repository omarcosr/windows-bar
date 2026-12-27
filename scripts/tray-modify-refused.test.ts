import { afterAll, expect, mock, test } from "bun:test";
import { ownProcess } from "./own-process";

// The tray host as apps reach it: its native reply table answers Shell_NotifyIcon. It runs here
// under a class of its own, not Shell_TrayWnd, so apps keep reaching the real tray; nothing goes on
// to Explorer, and the messages it would send other windows are only recorded.
// Real, not behind scripts/no-effects.ts: the tray host's own native windows and an app of its own
// run on this machine. `bun test` runs it only when asked (WINDOWSBAR_REAL_TESTS=1).
const own = ownProcess(import.meta.path, { real: "the tray host's native windows and a process of its own" });

const WM_COPYDATA = 0x4a;
const NIM_ADD = 0;
const NIM_MODIFY = 1;
const NIM_DELETE = 2;
const NIM_SETFOCUS = 3;
const NIM_SETVERSION = 4;
const NIF_MESSAGE = 0x1;
const NIF_ICON = 0x2;
const NIF_TIP = 0x4;
const NIF_STATE = 0x8;
const NIF_GUID = 0x20;
const NIF_SHOWTIP = 0x80;

/**
 * SHELLTRAYDATA, as Shell_NotifyIcon sends it (0x5cc bytes): signature, message, a 32-bit
 * NOTIFYICONDATA (cbSize 956), then the caller's path, left empty here.
 */
function trayData(message: number, icon: { hwnd: number; uid: number; flags: number; callback?: number; version?: number; guid?: string }) {
  const bytes = new Uint8Array(0x5cc);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x34753423, true);
  v.setUint32(4, message, true);
  v.setUint32(8, 956, true);
  v.setUint32(12, icon.hwnd, true);
  v.setUint32(16, icon.uid, true);
  v.setUint32(20, icon.flags, true);
  v.setUint32(24, icon.callback ?? 0, true);
  v.setUint32(8 + 800, icon.version ?? 0, true);
  if (icon.guid) {
    const hex = icon.guid.replace(/-/g, "");
    v.setUint32(8 + 936, parseInt(hex.slice(0, 8), 16), true);
    v.setUint16(8 + 940, parseInt(hex.slice(8, 12), 16), true);
    v.setUint16(8 + 942, parseInt(hex.slice(12, 16), 16), true);
    for (let i = 0; i < 8; i++) bytes[8 + 944 + i] = parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16);
  }
  return bytes;
}

if (own) {
  const ffi = await import("../src/native/ffi");
  // mock.module changes the module's exports in place: keep the real ones.
  const { dlopen, ptr, pointerNumber } = ffi;
  const sentTo: number[] = [];
  /** Windows of the burst test's own app process: TaskbarCreated goes to them for real. */
  const appWindows = new Set<number>();
  mock.module("../src/native/ffi", () => ({
    ...ffi,
    dlopen: (path: string, symbols: Parameters<typeof dlopen>[1]) => {
      const lib = dlopen(path, symbols);
      if ("SendNotifyMessageW" in lib.symbols) {
        const send = lib.symbols.SendNotifyMessageW;
        lib.symbols.SendNotifyMessageW = (hwnd: unknown, message: number, wParam: bigint, lParam: number) => {
          if (message !== taskbarCreated) return send(hwnd, message, wParam, lParam);
          // The host's own broadcast as it starts (HWND_BROADCAST) is not what is checked here.
          if (Number(hwnd) !== 0xffff) sentTo.push(Number(hwnd));
          return appWindows.has(Number(hwnd)) ? send(hwnd, message, wParam, lParam) : 1;
        };
      }
      return lib;
    },
  }));
  const tarve = await import("@tarve/core");
  const { messageWindow } = tarve;
  const TRAY_CLASS = "WindowsBarTrayHostTest";
  mock.module("@tarve/core", () => ({
    ...tarve,
    messageWindow: (options: Parameters<typeof messageWindow>[0]) =>
      messageWindow({
        ...options,
        className: TRAY_CLASS,
        forward: undefined,
        keepFirst: undefined,
        // The host reads its own window by Explorer's class name.
        onMessage: (event) => options.onMessage(event.type === "message" && event.window.className === TRAY_CLASS ? { ...event, window: { ...event.window, className: "Shell_TrayWnd" } } : event),
      }),
  }));
  const U = dlopen("user32.dll", {
    FindWindowW: { args: ["ptr", "ptr"], returns: "ptr" },
    SendMessageW: { args: ["ptr", "u32", "u64", "ptr"], returns: "i64" },
    RegisterWindowMessageW: { args: ["ptr"], returns: "u32" },
  }).symbols;
  const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
  const taskbarCreated: number = U.RegisterWindowMessageW(wide("TaskbarCreated"));

  const { startTrayHost, stopTrayHost } = await import("../src/native/tray-host");
  let seen = 0;
  startTrayHost({ onNotifyIcon: () => void seen++ });
  afterAll(stopTrayHost);
  const tray = U.FindWindowW(wide(TRAY_CLASS), null);

  /** Shell_NotifyIcon's call as the tray gets it: its answer, once the tray has also read it. */
  async function notifyIcon(data: Uint8Array) {
    const cds = new BigUint64Array([1n, BigInt(data.length), BigInt(pointerNumber(ptr(data))!)]);
    const before = seen;
    const answer = Number(U.SendMessageW(tray, WM_COPYDATA, 0n, cds));
    for (const end = Date.now() + 2000; seen === before && Date.now() < end; ) await Bun.sleep(5);
    return answer;
  }

  test("an icon an app only modifies after TaskbarCreated is refused, as Windows' tray does, until the app adds it", async () => {
    expect(tray).toBeTruthy();
    // Windows Security (SecurityHealthSSO.dll): uID 100 and a GUID, its callback 0x460 given only
    // by NIM_ADD. Answering TaskbarCreated it modifies the icon it added to the tray before, and adds
    // it again only once that modify fails.
    const security = { hwnd: 0x90516, uid: 100, guid: "ba82e2dc-f405-47ad-b032-cf0faa0e3933" };
    const modify = trayData(NIM_MODIFY, { ...security, flags: NIF_ICON | NIF_TIP | NIF_STATE | NIF_GUID | NIF_SHOWTIP });
    await notifyIcon(modify);
    // Asked again, now that the tray knows it does not hold the icon.
    expect(sentTo).toEqual([security.hwnd]);
    expect(await notifyIcon(modify)).toBe(0);
    expect(await notifyIcon(trayData(NIM_ADD, { ...security, flags: NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_STATE | NIF_GUID | NIF_SHOWTIP, callback: 0x460 }))).toBe(1);
    expect(await notifyIcon(trayData(NIM_SETVERSION, { ...security, flags: NIF_GUID, version: 4 }))).toBe(1);
    expect(await notifyIcon(modify)).toBe(1);
    expect(sentTo).toEqual([security.hwnd]);
  });

  test("an icon added to the tray has its modifies taken from the first", async () => {
    const app = { hwnd: 0x40010, uid: 1 };
    expect(await notifyIcon(trayData(NIM_ADD, { ...app, flags: NIF_MESSAGE | NIF_TIP, callback: 0x8001 }))).toBe(1);
    expect(await notifyIcon(trayData(NIM_MODIFY, { ...app, flags: NIF_TIP }))).toBe(1);
    expect(sentTo).not.toContain(app.hwnd);
  });

  test("a call naming a GUID icon by its hWnd and uID refuses nothing of the GUID icon", async () => {
    // As Explorer's own volume, network and power icons: added with a GUID, later named by hWnd and uID.
    const icon = { hwnd: 0x40020, uid: 7, guid: "6f2b8c1e-3d4a-4b5c-9e8f-0a1b2c3d4e5f" };
    expect(await notifyIcon(trayData(NIM_ADD, { ...icon, flags: NIF_MESSAGE | NIF_TIP | NIF_GUID, callback: 0x8002 }))).toBe(1);
    await notifyIcon(trayData(NIM_MODIFY, { hwnd: icon.hwnd, uid: icon.uid, flags: NIF_TIP }));
    expect(await notifyIcon(trayData(NIM_MODIFY, { ...icon, flags: NIF_TIP | NIF_GUID }))).toBe(1);
    expect(await notifyIcon(trayData(NIM_MODIFY, { ...icon, flags: NIF_TIP | NIF_GUID }))).toBe(1);
    expect(sentTo).not.toContain(icon.hwnd);
  });

  test("after another tray starts (TaskbarCreated), an icon only modified is refused again until added", async () => {
    const icon = { hwnd: 0x40030, uid: 1, guid: "1c9d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5" };
    const modify = trayData(NIM_MODIFY, { ...icon, flags: NIF_TIP | NIF_GUID });
    expect(await notifyIcon(trayData(NIM_ADD, { ...icon, flags: NIF_MESSAGE | NIF_TIP | NIF_GUID, callback: 0x8003 }))).toBe(1);
    expect(await notifyIcon(modify)).toBe(1);
    // Explorer restarted: its new tray holds nothing, and apps answer its broadcast here.
    U.SendMessageW(tray, taskbarCreated, 0n, null);
    await notifyIcon(modify);
    expect(sentTo).toContain(icon.hwnd);
    expect(await notifyIcon(modify)).toBe(0);
    expect(await notifyIcon(trayData(NIM_ADD, { ...icon, flags: NIF_MESSAGE | NIF_TIP | NIF_GUID, callback: 0x8003 }))).toBe(1);
    expect(await notifyIcon(modify)).toBe(1);
  });

  test("an app that ignores the refusal and never adds its icon is refused once per tray start", async () => {
    const icon = { hwnd: 0x40040, uid: 1, guid: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" };
    const modify = trayData(NIM_MODIFY, { ...icon, flags: NIF_TIP | NIF_GUID });
    const answers = async (n: number) => {
      const got: number[] = [];
      for (let i = 0; i < n; i++) got.push(await notifyIcon(modify));
      return got;
    };
    expect(await answers(5)).toEqual([1, 0, 1, 1, 1]);
    U.SendMessageW(tray, taskbarCreated, 0n, null);
    expect(await answers(4)).toEqual([1, 0, 1, 1]);
    expect(sentTo.filter((hwnd) => hwnd === icon.hwnd)).toHaveLength(2);
  });

  /**
   * scripts/tray-burst-app.ts in a process of its own, 50 times over: for bursts of 2, 5 and 20
   * modifies, an app that adds its icon again when a modify fails and one that never does.
   */
  async function bursts() {
    const app = Bun.spawn([process.execPath, `${import.meta.dir}/tray-burst-app.ts`, TRAY_CLASS, "50"], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const lines = app.stdout.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("\n")) text += (await lines.read()).value ?? "";
    appWindows.add(Number(text.split("\n")[0]));
    app.stdin.write("go\n");
    app.stdin.flush();
    for (let chunk = await lines.read(); !chunk.done; chunk = await lines.read()) text += chunk.value;
    expect(await app.exited).toBe(0);
    const runs: { burst: number; readds: boolean; answers: number[]; added: boolean }[] = JSON.parse(text.split("\n")[1]!);
    expect(runs).toHaveLength(50 * 3 * 2);
    return runs.map((r) => ({ ...r, refusals: r.answers.filter((a) => a === 0).length }));
  }

  test("a burst of modifies queued before the refusal does not lift it: each app is refused, and one that re-adds ends added", async () => {
    const runs = await bursts();
    expect(runs.filter((r) => r.refusals === 0)).toEqual([]);
    expect(runs.filter((r) => r.readds && !r.added)).toEqual([]);
  }, 120_000);

  // The refused modify lifts the refusal only once it reaches JavaScript: the app's next calls,
  // sent meanwhile, are refused too. Tarve's reply table would have to drop the entry itself.
  test.todo("a burst of modifies gets exactly one refusal per app", async () => {
    expect((await bursts()).filter((r) => r.refusals !== 1)).toEqual([]);
  });

  // Explorer's own Shell_TrayWnd, sent each call straight (0x5cc bytes, as shell32 sends them) for
  // icons of a test process's own windows (Windows 11 26100): its answers, in this order.
  const EXPLORER: [string, number, { win: "w" | "w2" | 0; uid: number; guid?: string }, number][] = [];
  const row = (what: string, message: number, icon: (typeof EXPLORER)[number][2], answer: number) => EXPLORER.push([what, message, icon, answer]);
  for (const guid of [undefined, "3a9c41d7-1111-4a8e-9c3b-5f6a7b8c9d01"]) {
    const icon = { win: "w" as const, uid: guid ? 20 : 10, guid };
    for (const m of [NIM_MODIFY, NIM_SETFOCUS, NIM_SETVERSION, NIM_DELETE]) row("never added", m, icon, 0);
    row("first add", NIM_ADD, icon, 1);
    row("second add", NIM_ADD, icon, 0);
    for (const m of [NIM_MODIFY, NIM_SETFOCUS, NIM_SETVERSION, NIM_DELETE]) row("added", m, icon, 1);
    for (const m of [NIM_MODIFY, NIM_SETFOCUS, NIM_SETVERSION, NIM_DELETE]) row("after delete", m, icon, 0);
  }
  const g1 = "5be2f019-2222-4a8e-9c3b-5f6a7b8c9d02";
  row("GUID add", NIM_ADD, { win: "w", uid: 30, guid: g1 }, 1);
  for (const m of [NIM_MODIFY, NIM_SETFOCUS, NIM_SETVERSION]) row("the GUID icon by hWnd+uID", m, { win: "w", uid: 30 }, 0);
  row("hWnd+uID add beside the GUID icon", NIM_ADD, { win: "w", uid: 30 }, 1);
  row("by GUID, another hWnd and uID", NIM_MODIFY, { win: "w2", uid: 99, guid: g1 }, 1);
  row("by GUID, hWnd 0", NIM_MODIFY, { win: 0, uid: 0, guid: g1 }, 1);
  row("hWnd+uID delete", NIM_DELETE, { win: "w", uid: 30 }, 1);
  row("the GUID icon is still there", NIM_MODIFY, { win: "w", uid: 30, guid: g1 }, 1);
  row("GUID delete", NIM_DELETE, { win: "w", uid: 30, guid: g1 }, 1);
  const g2 = "8d47a2c3-3333-4a8e-9c3b-5f6a7b8c9d03";
  row("hWnd+uID add", NIM_ADD, { win: "w", uid: 40 }, 1);
  row("by a GUID never added, same hWnd+uID", NIM_MODIFY, { win: "w", uid: 40, guid: g2 }, 0);
  row("GUID add beside it", NIM_ADD, { win: "w", uid: 40, guid: g2 }, 1);
  row("GUID delete", NIM_DELETE, { win: "w", uid: 40, guid: g2 }, 1);
  row("the hWnd+uID icon is still there", NIM_MODIFY, { win: "w", uid: 40 }, 1);
  row("hWnd+uID delete", NIM_DELETE, { win: "w", uid: 40 }, 1);
  row("GUID add with hWnd 0", NIM_ADD, { win: 0, uid: 50, guid: "c1f05e88-4444-4a8e-9c3b-5f6a7b8c9d04" }, 0);
  const g4 = "e6b3d914-5555-4a8e-9c3b-5f6a7b8c9d05";
  row("GUID add", NIM_ADD, { win: "w", uid: 60, guid: g4 }, 1);
  row("GUID delete with hWnd 0", NIM_DELETE, { win: 0, uid: 60, guid: g4 }, 1);
  row("after that delete", NIM_MODIFY, { win: "w", uid: 60, guid: g4 }, 0);
  const g5 = "27f8c5ab-6666-4a8e-9c3b-5f6a7b8c9d06";
  row("hWnd+uID add, window w2", NIM_ADD, { win: "w2", uid: 70 }, 1);
  row("GUID add, window w2", NIM_ADD, { win: "w2", uid: 80, guid: g5 }, 1);
  const W2_DIES = EXPLORER.length;
  row("w2 dead: its hWnd+uID icon", NIM_MODIFY, { win: "w2", uid: 70 }, 1);
  row("w2 dead: its GUID icon", NIM_MODIFY, { win: "w2", uid: 80, guid: g5 }, 1);
  row("add for dead w2", NIM_ADD, { win: "w2", uid: 71 }, 0);
  row("w2 dead: its hWnd+uID icon", NIM_DELETE, { win: "w2", uid: 70 }, 1);
  row("w2 dead: its GUID icon", NIM_DELETE, { win: "w2", uid: 80, guid: g5 }, 1);

  // Explorer's answers need a match on the icon's whole identity (hWnd and uID, or the GUID's 16
  // bytes) and on IsWindow: Tarve's reply table matches one u32 of the data.
  test.todo("every NIM_* call gets the answer Explorer's own tray gives", async () => {
    const W = dlopen("user32.dll", {
      CreateWindowExW: { args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "ptr", "ptr", "ptr", "ptr"], returns: "ptr" },
      DestroyWindow: { args: ["ptr"], returns: "i32" },
    }).symbols;
    const window = () => Number(W.CreateWindowExW(0, wide("STATIC"), null, 0, 0, 0, 0, 0, null, null, null, null));
    const wins = { w: window(), w2: window(), 0: 0 };
    const answers = [];
    for (const [i, [what, message, icon]] of EXPLORER.entries()) {
      if (i === W2_DIES) W.DestroyWindow(wins.w2);
      const flags = (message === NIM_ADD || message === NIM_MODIFY ? NIF_MESSAGE | NIF_TIP | NIF_STATE : 0) | (icon.guid ? NIF_GUID : 0);
      answers.push([what, message, icon, await notifyIcon(trayData(message, { hwnd: wins[icon.win], uid: icon.uid, guid: icon.guid, flags, callback: 0x8001, version: 4 }))]);
    }
    W.DestroyWindow(wins.w);
    expect(answers).toEqual(EXPLORER);
  });
}
