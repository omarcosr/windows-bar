import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as tarve from "@tarve/core";
import * as ffi from "../src/native/ffi";

// Windows' Start opened from a bar that is not the main one (--bar -1920,200): Explorer's taskbar on
// that display, its XAML island and its Start button over UI Automation are stand-ins (COM objects
// as numbers, each vtable slot a function), and so are the main taskbar and the window in front. No
// window has these handles: nothing reaches this machine's taskbar or opens its Start.
const TRAY = 0x7fff3001;
const LEFT_TRAY = 0x7fff3002;
const LEFT_ISLAND = 0x7fff3003;
const START_WINDOW = 0x7fff3004;
const APP_WINDOW = 0x7fff3005;
const START_PID = 4242;
const LEFT: [number, number, number, number] = [-1920, 200, 0, 1280];
const PRIMARY: [number, number, number, number] = [0, 0, 2560, 1600];

// The UIA objects: IUIAutomation, the island's element, the button, its Toggle pattern, the two conditions, the cache request, an element of anything else.
const [AUTOMATION, ISLAND, BUTTON, TOGGLE, BUTTONS_CONDITION, START_CONDITION, CACHE, OTHER] = [1, 2, 3, 4, 5, 6, 7, 8];

/** What Explorer and UIA have and answer, and what was asked of them. */
const explorer = {
  secondary: true,
  island: true,
  button: true,
  pattern: true,
  toggleAnswer: 0,
  /** Holds Toggle until let go, as Explorer's thread may. */
  gate: null as Promise<void> | null,
  toggled: 0,
  /** Windows ElementFromHandle was given. */
  roots: [] as number[],
  released: [] as number[],
  uiaOpened: 0,
};
const posted: [hwnd: number, message: number, wParam: bigint][] = [];
const keys: number[] = [];
let foreground = APP_WINDOW;

const decode = (text: unknown) => (text ? Buffer.from(text as Uint8Array).toString("utf16le").replace(/\0.*$/s, "") : null);
const put = (into: ArrayBufferView, id: number) => new DataView(into.buffer, into.byteOffset).setBigUint64(0, BigInt(id), true);
const bstrs = new Map<number, string>();
const TOGGLE_IID = Buffer.from([0x58, 0x80, 0xcf, 0x94, 0x8d, 0x9b, 0xb9, 0x4a, 0x8b, 0xfd, 0x4c, 0xd0, 0xa3, 0x3c, 0x8c, 0x70]);

/** Vtable slot `slot` of object `obj`: read.ptr(obj, 0) is the object itself, read.ptr(it, slot * 8) obj * 100 + slot. */
const slots: Record<number, (...args: any[]) => number | Promise<number>> = {
  [AUTOMATION * 100 + 23]: (_self, _property, variant: Uint8Array, out: Uint8Array) => {
    const text = bstrs.get(Number(new DataView(variant.buffer, variant.byteOffset).getBigUint64(8, true)));
    put(out, text === "StartButton" ? START_CONDITION : BUTTONS_CONDITION);
    return 0;
  },
  [AUTOMATION * 100 + 20]: (_self, out: Uint8Array) => (put(out, CACHE), 0),
  [CACHE * 100 + 3]: () => 0,
  [CACHE * 100 + 11]: () => 0,
  [AUTOMATION * 100 + 6]: (_self, hwnd: number, found: BigUint64Array) => {
    explorer.roots.push(Number(hwnd));
    put(found, Number(hwnd) === LEFT_ISLAND ? ISLAND : OTHER);
    return 0;
  },
  // FindFirst: S_OK and no element when none matches, as UIA answers.
  [ISLAND * 100 + 5]: (_self, scope: number, condition: number, found: BigUint64Array) => {
    if (scope === 4 /* TreeScope_Descendants */ && Number(condition) === START_CONDITION && explorer.button) put(found, BUTTON);
    return 0;
  },
  [BUTTON * 100 + 14]: (_self, pattern: number, iid: Uint8Array, found: BigUint64Array) => {
    if (pattern === 10015 && Buffer.from(iid).equals(TOGGLE_IID) && explorer.pattern) put(found, TOGGLE);
    return explorer.pattern ? 0 : 0x80004002;
  },
  [TOGGLE * 100 + 3]: async () => {
    await explorer.gate;
    explorer.toggled++;
    return explorer.toggleAnswer;
  },
};
for (const obj of [ISLAND, BUTTON, TOGGLE, OTHER]) slots[obj * 100 + 2] = () => (explorer.released.push(obj), 0);
const slot = (fn: number) => {
  const call = slots[Number(fn)];
  if (!call) throw new Error(`no stand-in for slot ${Number(fn) % 100} of object ${Math.floor(Number(fn) / 100)}`);
  return call;
};

const user32: Record<string, (...args: any[]) => unknown> = {
  FindWindowExW: (parent, after, cls) => {
    const c = decode(cls);
    if (parent) return Number(parent) === LEFT_TRAY && c === "Windows.UI.Composition.DesktopWindowContentBridge" && explorer.island ? LEFT_ISLAND : 0;
    const found = c === "Shell_TrayWnd" ? [TRAY] : c === "Shell_SecondaryTrayWnd" && explorer.secondary ? [LEFT_TRAY] : [];
    return found[after ? found.indexOf(Number(after)) + 1 : 0] ?? 0;
  },
  GetWindowThreadProcessId: () => 1,
  MonitorFromWindow: (hwnd) => (Number(hwnd) === LEFT_TRAY ? 2 : 1),
  GetMonitorInfoW: (monitor, info: Uint8Array) => {
    const box = Number(monitor) === 2 ? LEFT : PRIMARY;
    new Int32Array(info.buffer, info.byteOffset, 9).set([...box, ...box], 1);
    return 1;
  },
  PostMessageW: (hwnd, message, wParam) => (posted.push([Number(hwnd), message, BigInt(wParam)]), 1),
  keybd_event: (vk, _scan, flags) => void (flags === 0 && keys.push(vk)),
  SysAllocString: (text: Uint8Array) => {
    const id = 0x9000 + bstrs.size;
    bstrs.set(id, decode(text)!);
    return id;
  },
};
const realFfi = { ...ffi };
const realTarve = { ...tarve };
mock.module("../src/native/ffi", () => ({
  ...realFfi,
  dlopen: () => ({ symbols: new Proxy(user32, { get: (all, name: string) => all[name] ?? (() => 0) }), close() {} }),
  read: { ...realFfi.read, ptr: (pointer: number, offset = 0) => (offset === 0 ? Number(pointer) : Number(pointer) * 100 + offset / 8) },
  CFunction: class {
    constructor({ ptr }: { ptr: number }) {
      return ((...args: unknown[]) => slot(ptr)(...args)) as never;
    }
  },
}));
mock.module("@tarve/core", () => ({
  ...realTarve,
  openPluginLibrary: (path: string, symbols: any, owner: string) => {
    if (path !== "ole32.dll") return realTarve.openPluginLibrary(path, symbols, owner);
    explorer.uiaOpened++;
    return {
      symbols: {
        CoInitializeEx: async () => 0,
        CoCreateInstance: async (_clsid: unknown, _outer: unknown, _context: unknown, _iid: unknown, made: BigUint64Array) => ((made[0] = BigInt(AUTOMATION)), 0),
      },
      pointerFunction: (fn: number) => async (...args: unknown[]) => slot(fn)(...args),
    };
  },
}));
const realBar = { ...(await import("../src/runtime/bar")) };
const barDisplay = { x: LEFT[0], y: LEFT[1] };
mock.module("../src/runtime/bar", () => ({ ...realBar, barDisplay, mainBar: false }));
const realWin32 = { ...(await import("../src/native/win32")) };
// The window in front, and the process it is of: Start's host, or an app.
mock.module("../src/native/win32", () => ({
  ...realWin32,
  foregroundWindow: () => foreground,
  windowPid: (hwnd: number) => (hwnd === START_WINDOW ? START_PID : 1),
  exePathOf: (pid: number) => (pid === START_PID ? "C:\\Windows\\SystemApps\\Microsoft.Windows.StartMenuExperienceHost_cw5n1h2txyewy\\StartMenuExperienceHost.exe" : "C:\\Program Files\\App\\app.exe"),
}));
const { openStartMenu } = await import("../src/native/desktop");
afterAll(() => {
  mock.module("../src/native/ffi", () => realFfi);
  mock.module("@tarve/core", () => realTarve);
  mock.module("../src/runtime/bar", () => realBar);
  mock.module("../src/native/win32", () => realWin32);
});

beforeEach(() => {
  Object.assign(explorer, { secondary: true, island: true, button: true, pattern: true, toggleAnswer: 0, gate: null, toggled: 0, roots: [], released: [] });
  posted.length = 0;
  keys.length = 0;
  foreground = APP_WINDOW;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const SC_TASKLIST: [number, number, bigint] = [TRAY, 0x112, 0xf130n];

test("it presses the Start button of Explorer's taskbar on its own display, found from that taskbar's island, off the JS thread: nothing goes to the main taskbar", async () => {
  let open = () => {};
  explorer.gate = new Promise((resolve) => (open = resolve));
  openStartMenu();
  // Back at once: the press goes on on the UIA thread.
  expect({ toggled: explorer.toggled, posted }).toEqual({ toggled: 0, posted: [] });
  open();
  await settle();
  expect({ toggled: explorer.toggled, roots: explorer.roots, posted, keys }).toEqual({ toggled: 1, roots: [LEFT_ISLAND], posted: [], keys: [] });
  // Every element it was handed, given back.
  expect(explorer.released.sort()).toEqual([ISLAND, BUTTON, TOGGLE].sort());
});

test("pressed again while its press is under way, it presses nothing more: Start opens once", async () => {
  let open = () => {};
  explorer.gate = new Promise((resolve) => (open = resolve));
  openStartMenu();
  await settle();
  openStartMenu();
  openStartMenu();
  open();
  await settle();
  expect({ toggled: explorer.toggled, roots: explorer.roots.length, posted }).toEqual({ toggled: 1, roots: 1, posted: [] });
});

test("pressed while Start is open, it closes it as the main bar does, with SC_TASKLIST, and asks UIA nothing", async () => {
  foreground = START_WINDOW;
  openStartMenu();
  await settle();
  expect({ posted, toggled: explorer.toggled, roots: explorer.roots }).toEqual({ posted: [SC_TASKLIST], toggled: 0, roots: [] });
});

test("with no taskbar of Windows' on its display, no island, no Start button, no Toggle pattern, or the press refused, Start opens as on the main bar, once", async () => {
  const cases: Record<string, Partial<typeof explorer>> = {
    "no taskbar there (Windows' setting off)": { secondary: false },
    "no island": { island: false },
    "no button": { button: false },
    "no Toggle pattern": { pattern: false },
    "the press refused": { toggleAnswer: 0x80004005 },
  };
  for (const [name, state] of Object.entries(cases)) {
    Object.assign(explorer, { secondary: true, island: true, button: true, pattern: true, toggleAnswer: 0, toggled: 0 }, state);
    posted.length = 0;
    openStartMenu();
    await settle();
    expect({ name, posted }).toEqual({ name, posted: [SC_TASKLIST] });
  }
});

test("a press that throws falls back to the main bar's way, once, and says why", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const realToggle = slots[TOGGLE * 100 + 3]!;
  slots[TOGGLE * 100 + 3] = () => {
    throw new Error("Explorer's thread is gone");
  };
  try {
    openStartMenu();
    await settle();
    expect(posted).toEqual([SC_TASKLIST]);
    expect(logged).toHaveBeenCalledWith("[desktop] Start's button", expect.objectContaining({ message: "Explorer's thread is gone" }));
  } finally {
    slots[TOGGLE * 100 + 3] = realToggle;
    logged.mockRestore();
  }
});
