import { CFunction, dlopen, read, type Pointer } from "./ffi";

/*
 * Windows' input switcher panel, requested the way the Windows 11 taskbar's language button does
 * (SystemTray.dll, LanguageSystemTrayIconDataModel): a ShellViewCoordinator for ShellView 8 and
 * TryShowAsync with ShowShellViewOptions { Context "Mouse", TelemetryId "FromInputIndicatorButton" }.
 * Explorer's InputSwitch.dll shows the panel and places it against the notification area of the
 * Shell_TrayWnd FindWindow finds (Shell_TrayWnd\TrayNotifyWnd): the dock's tray host while that runs
 * (dock/state.ts placeTrayOverDock). WindowsUdk.UI.Shell (windowsudk.shellcommon.dll)
 * is undocumented: the IIDs and vtable slots are the ones build 26340 answers to.
 */

const ole32 = dlopen("ole32.dll", {
  CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
});
const combase = dlopen("combase.dll", {
  WindowsCreateString: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  WindowsDeleteString: { args: ["ptr"], returns: "i32" },
  RoGetActivationFactory: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  RoActivateInstance: { args: ["ptr", "ptr"], returns: "i32" },
});

function guid(s: string) {
  const h = s.replace(/[{}-]/g, "");
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setUint32(0, parseInt(h.slice(0, 8), 16), true);
  v.setUint16(4, parseInt(h.slice(8, 12), 16), true);
  v.setUint16(6, parseInt(h.slice(12, 16), 16), true);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(h.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

const IID_IShellViewCoordinatorFactory = guid("BB8446E1-05D0-5510-80DD-96E9EBD9E006");
const IID_IShowShellViewOptions = guid("8F3C6994-B3E4-52A3-975C-AF266B6C6D8A");
const IID_IAsyncInfo = guid("00000036-0000-0000-C000-000000000046");
const SHELL_VIEW_INPUT_SWITCHER = 8;
const ASYNC_STARTED = 0;
const ASYNC_ERROR = 3;
// The operation settles in ~20 ms (measured); one still pending after SETTLE_MS is left to Explorer.
const POLL_MS = 50;
const SETTLE_MS = 5000;

const calls = new Map<string, (...args: unknown[]) => number>();

/** Calls slot `index` of a COM object's vtable; `args` are the FFI types after `this`. */
function vcall(obj: Pointer, index: number, args: string[], ...values: unknown[]): number {
  const fn = read.ptr(read.ptr(obj, 0) as Pointer, index * 8) as Pointer;
  const key = `${fn}:${args.join(",")}`;
  let call = calls.get(key);
  if (!call) {
    call = new CFunction({ ptr: fn, args: ["ptr", ...args] as never, returns: "i32" }) as never;
    calls.set(key, call!);
  }
  return call!(obj, ...values.map((value) => (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value)));
}

const hex = (hr: number) => `0x${(hr >>> 0).toString(16).padStart(8, "0")}`;

function check(hr: number, step: string) {
  if (hr < 0) throw new Error(`${step}: ${hex(hr)}`);
}

function releaseAll(objects: Pointer[]) {
  try {
    for (const object of objects.splice(0).reverse()) vcall(object, 2, []);
  } catch (error) {
    report(error);
  }
}

let comReady = false;
let reported = false;

/** Once: on a build without these interfaces every click fails the same way. */
function report(error: unknown) {
  if (reported) return;
  reported = true;
  console.error("[input-switcher] the input switcher panel is unavailable, switching layouts instead:", error);
}

/** Polls the operation instead of a Completed delegate, which Windows may call on another thread. */
function watch(info: Pointer, held: Pointer[], fallback: () => void, since: number) {
  let failure: unknown = null;
  try {
    const status = new Int32Array(1);
    check(vcall(info, 7 /* get_Status */, ["ptr"], status), "IAsyncInfo.get_Status");
    if (status[0] === ASYNC_STARTED && Date.now() - since < SETTLE_MS) {
      setTimeout(() => watch(info, held, fallback, since), POLL_MS);
      return;
    }
    if (status[0] === ASYNC_ERROR) {
      const code = new Int32Array(1);
      vcall(info, 8 /* get_ErrorCode */, ["ptr"], code);
      failure = new Error(`TryShowAsync: ${hex(code[0]!)}`);
    }
  } catch (error) {
    failure = error;
  }
  releaseAll(held);
  if (failure) {
    report(failure);
    fallback();
  }
}

/**
 * Asks Explorer for its input switcher panel. `fallback` runs when the request fails (a missing class
 * or interface, a COM error, the operation ending in error), not on its result: TryShowAsync answers
 * false while the panel shows too.
 */
export function showInputSwitcher(fallback: () => void): void {
  const held: Pointer[] = [];
  const strings: Pointer[] = [];
  const out = new BigUint64Array(1);
  const take = (hr: number, step: string) => {
    check(hr, step);
    const object = Number(out[0]);
    out[0] = 0n;
    if (!object) throw new Error(`${step}: no object`);
    held.push(object);
    return object;
  };
  const text = (value: string) => {
    check(combase.symbols.WindowsCreateString(Buffer.from(`${value}\0`, "utf16le"), value.length, new Uint8Array(out.buffer)), "WindowsCreateString");
    const string = Number(out[0]);
    out[0] = 0n;
    strings.push(string);
    return string;
  };
  let info: Pointer;
  try {
    if (!comReady) {
      ole32.symbols.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */);
      comReady = true;
    }
    const factory = take(combase.symbols.RoGetActivationFactory(text("WindowsUdk.UI.Shell.ShellViewCoordinator"), IID_IShellViewCoordinatorFactory, new Uint8Array(out.buffer)), "RoGetActivationFactory");
    const coordinator = take(vcall(factory, 6 /* CreateInstance */, ["i32", "ptr"], SHELL_VIEW_INPUT_SWITCHER, out), "IShellViewCoordinatorFactory.CreateInstance");
    const instance = take(combase.symbols.RoActivateInstance(text("WindowsUdk.UI.Shell.ShowShellViewOptions"), new Uint8Array(out.buffer)), "RoActivateInstance");
    const options = take(vcall(instance, 0, ["ptr", "ptr"], IID_IShowShellViewOptions, out), "QueryInterface(IShowShellViewOptions)");
    check(vcall(options, 15 /* put_Context */, ["ptr"], text("Mouse")), "IShowShellViewOptions.put_Context");
    check(vcall(options, 17 /* put_TelemetryId */, ["ptr"], text("FromInputIndicatorButton")), "IShowShellViewOptions.put_TelemetryId");
    const operation = take(vcall(coordinator, 11 /* TryShowAsync */, ["ptr", "ptr"], options, out), "IShellViewCoordinator.TryShowAsync");
    info = take(vcall(operation, 0, ["ptr", "ptr"], IID_IAsyncInfo, out), "QueryInterface(IAsyncInfo)");
  } catch (error) {
    releaseAll(held);
    report(error);
    fallback();
    return;
  } finally {
    for (const string of strings) combase.symbols.WindowsDeleteString(string);
  }
  const since = Date.now();
  setTimeout(() => watch(info, held, fallback, since), POLL_MS);
}
