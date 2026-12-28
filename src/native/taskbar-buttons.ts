import { openPluginLibrary, PluginFfiUnsupportedError, releaseCom, threadsafeCallback, threadsafeComObject, type FfiType, type ThreadsafeVariant } from "@tarve/core";
import { CFunction, dlopen, read, toArrayBuffer, FfiUnsupported, type Pointer } from "./ffi";
import { explorerTray } from "./win32";

/**
 * Reads Explorer's taskbar buttons through UI Automation (raw COM vtables).
 *
 * ITaskbarList caches the task band window the first time an app uses it, so apps started
 * before the dock keep sending overlay badges and progress to Explorer only. Explorer exposes
 * both on each button's HelpText ("1 Unread Notification", "Operação 30 porcentagem
 * concluída"), which is what this returns, keyed by the button's AppUserModelID.
 *
 * Explorer raises UIA HelpText property-change events on the button when either changes and
 * structure-change events when buttons come and go; watchExplorerButtons() takes them.
 *
 * Every UIA call that reaches into Explorer (and UIA's start-up) runs on one native thread: the
 * worker of this module's ole32 instance (one thread, calls in order), which runs its async
 * exports and the vtable slots bound with its async pointerFunction. That thread joins the MTA
 * before it makes CUIAutomation. UIA's objects aggregate the free-threaded marshaler, so the JS
 * thread reads the values cached in the elements those calls return; those reads stay in this
 * process.
 */

export interface ExplorerButton {
  /** AppUserModelID, e.g. "Chrome", "dev.empryo.desktop", or a path for apps without one. */
  appId: string;
  name: string;
  /** Overlay description and progress text, "" when the button shows neither. */
  help: string;
}

const user32 = dlopen("user32.dll", { FindWindowExW: { args: ["ptr", "ptr", "ptr", "ptr"], returns: "ptr" } });
const oleaut32 = dlopen("oleaut32.dll", {
  SysAllocString: { args: ["ptr"], returns: "ptr" },
  SysFreeString: { args: ["ptr"], returns: "void" },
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

const fnCache = new Map<string, (...args: unknown[]) => number>();

/** Calls slot `index` of a COM object's vtable on this thread (in-process calls only); `args` are the FFI types after `this`. */
function com(obj: Pointer, index: number, args: string[], ...values: unknown[]): number {
  const vtbl = read.ptr(obj, 0) as Pointer;
  const fn = read.ptr(vtbl, index * 8) as Pointer;
  const key = `${fn}:${args.join(",")}`;
  let call = fnCache.get(key);
  if (!call) {
    call = new CFunction({ ptr: fn, args: ["ptr", ...args] as never, returns: "i32" }) as never;
    fnCache.set(key, call!);
  }
  return call!(obj, ...values.map((value) => (ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : value)));
}

const release = (obj: Pointer) => com(obj, 2, []);

let uiaLibrary: ReturnType<typeof openUiaThread> | undefined;
function openUiaThread() {
  return openPluginLibrary(
    "ole32.dll",
    {
      CoInitializeEx: { args: ["ptr", "u32"], returns: "i32", async: true },
      CoCreateInstance: { args: ["buffer", "ptr", "u32", "buffer", "buffer"], returns: "i32", async: true },
    },
    "taskbar-buttons",
  );
}
const uiaThread = () => (uiaLibrary ??= openUiaThread());

type UiaArgument = number | bigint | ArrayBufferView | null;
const uiaCalls = new Map<string, (obj: Pointer, ...values: UiaArgument[]) => Promise<number>>();

/** Calls slot `index` of a COM object's vtable on the UIA thread and resolves to the HRESULT it returned; `args` are the FFI types after `this`. */
async function onUiaThread(obj: Pointer, index: number, args: FfiType[], ...values: UiaArgument[]): Promise<number> {
  const vtbl = read.ptr(obj, 0) as Pointer;
  const fn = read.ptr(vtbl, index * 8) as Pointer;
  const key = `${fn}:${args.join(",")}`;
  let call = uiaCalls.get(key);
  if (!call) uiaCalls.set(key, (call = uiaThread().pointerFunction(fn, { args: ["ptr", ...args], returns: "i32", async: true })));
  return call(obj, ...values);
}

/** A live element holds a reference into Explorer: it is released on the UIA thread. */
function releaseOnUiaThread(obj: Pointer) {
  onUiaThread(obj, 2, []).catch((error) => console.error("[taskbar-buttons]", error));
}

const CLSID_CUIAutomation = guid("ff48dba4-60ef-4201-aa87-54103eef594e");
const IID_IUIAutomation = guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee");
const COINIT_MULTITHREADED = 0;
const CLSCTX_INPROC_SERVER = 1;
const UIA_ClassNamePropertyId = 30012;
const TreeScope_Descendants = 4;
const VT_BSTR = 8;

// IUIAutomation slots.
const ElementFromHandle = 6;
const CreatePropertyCondition = 23;
// IUIAutomationElement slots.
const CreateCacheRequest = 20;
const FindFirst = 5;
const FindAllBuildCache = 8;
const GetCurrentPatternAs = 14;
const get_CachedName = 55;
const get_CachedAutomationId = 61;
const get_CachedClassName = 62;
const get_CachedHelpText = 63;
// IUIAutomationCacheRequest slots and property ids.
const AddProperty = 3;
const put_AutomationElementMode = 11;
const UIA_NamePropertyId = 30005;
const UIA_AutomationIdPropertyId = 30011;
const UIA_HelpTextPropertyId = 30013;
// IUIAutomation event registration slots.
const AddPropertyChangedEventHandlerNativeArray = 34;
const AddStructureChangedEventHandler = 37;
const RemovePropertyChangedEventHandler = 36;
const RemoveStructureChangedEventHandler = 38;
const TreeScope_Subtree = 7;
const IID_PropertyChangedEventHandler = "{40cd37d4-c756-4b0c-8c6f-bddfeeb13b50}";
const IID_StructureChangedEventHandler = "{e81d1b4e-11c5-42f8-9754-e7036c79f054}";
// IUIAutomationElementArray slots.
const get_Length = 3;
const GetElement = 4;
// The Toggle pattern (Start's button has no Invoke pattern) and IUIAutomationTogglePattern's Toggle slot.
const UIA_TogglePatternId = 10015;
const IID_IUIAutomationTogglePattern = guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70");
const Toggle = 3;

let automation: Pointer | null = null;
let condition: Pointer | null = null;
/** The condition that finds Start's button (AutomationId "StartButton"), made the first time it is pressed. */
let startButton: Pointer | null = null;
/**
 * The properties a search or an event brings along with each element, so reading them never
 * calls back into Explorer.
 */
let cache: Pointer | null = null;
let started: Promise<boolean> | undefined;
let unsupported = false;
const out = new BigUint64Array(1);
const helpTextProperty = new Int32Array([UIA_HelpTextPropertyId]);

function outPtr(): Pointer | null {
  return out[0] ? (Number(out[0]) as unknown as Pointer) : null;
}

function bstrText(bstr: Pointer | null): string {
  if (!bstr) return "";
  const bytes = read.u32((bstr as number) - 4);
  const text = bytes ? Buffer.from(toArrayBuffer(bstr, 0, bytes)).toString("utf16le") : "";
  oleaut32.symbols.SysFreeString(bstr);
  return text;
}

function stringProp(element: Pointer, slot: number): string {
  out[0] = 0n;
  if (com(element, slot, ["ptr"], out) !== 0) return "";
  return bstrText(outPtr());
}

/** Starts UIA once: CUIAutomation in the UIA thread's MTA, then the in-process condition and cache request here. */
function start(): Promise<boolean> {
  return (started ??= setUp());
}

async function setUp(): Promise<boolean> {
  const ole32 = uiaThread().symbols;
  await ole32.CoInitializeEx(null, COINIT_MULTITHREADED);
  const made = new BigUint64Array(1);
  if ((await ole32.CoCreateInstance(CLSID_CUIAutomation, null, CLSCTX_INPROC_SERVER, IID_IUIAutomation, made)) !== 0 || !made[0]) return false;
  automation = Number(made[0]) as Pointer;
  condition = propertyCondition(UIA_ClassNamePropertyId, BUTTON_CLASS);
  out[0] = 0n;
  if (com(automation, CreateCacheRequest, ["ptr"], out) === 0 && out[0]) {
    cache = outPtr()!;
    for (const id of [UIA_NamePropertyId, UIA_AutomationIdPropertyId, UIA_ClassNamePropertyId, UIA_HelpTextPropertyId]) com(cache, AddProperty, ["i32"], id);
    // AutomationElementMode_None: only the cached values come back, no live element references.
    com(cache, put_AutomationElementMode, ["i32"], 0);
  }
  return !!(condition && cache);
}

/** A condition, made in-process, that an element's string `property` is `value`; null when UIA made none. */
function propertyCondition(property: number, value: string): Pointer | null {
  // VARIANT (VT_BSTR); x64 passes it by reference.
  const bstr = oleaut32.symbols.SysAllocString(Buffer.from(`${value}\0`, "utf16le")) as Pointer;
  const variant = new Uint8Array(24);
  const v = new DataView(variant.buffer);
  v.setUint16(0, VT_BSTR, true);
  v.setBigUint64(8, BigInt(bstr as number), true);
  out[0] = 0n;
  const hr = com(automation!, CreatePropertyCondition, ["i32", "ptr", "ptr"], property, variant, out);
  oleaut32.symbols.SysFreeString(bstr);
  return hr === 0 ? outPtr() : null;
}

function failed(error: unknown): null {
  if (error instanceof FfiUnsupported || error instanceof PluginFfiUnsupportedError) {
    unsupported = true;
    return null;
  }
  throw error;
}

const bridgeClass = Buffer.from("Windows.UI.Composition.DesktopWindowContentBridge\0", "utf16le");

/**
 * Where the buttons live: the XAML island inside Explorer's taskbar, null until it is up. Asked
 * through the taskbar itself, UIA finds nothing once the dock has hidden it (SW_HIDE); the island
 * still answers.
 */
export function taskbarContent(): Pointer | null {
  const tray = explorerTray();
  return tray ? (user32.symbols.FindWindowExW(tray, null, bridgeClass, null) as Pointer | null) : null;
}

/**
 * Presses Start's button on `tray`, Explorer's taskbar of another display (Shell_SecondaryTrayWnd),
 * through UI Automation (its Toggle pattern; it has no Invoke): Start opens on that display, hidden
 * taskbar or not, where SC_TASKLIST opens it on the primary one. Found from the XAML island inside
 * the taskbar, as the task list's buttons are (taskbarContent): from the taskbar window UIA does not
 * reach it. True once the press was taken; false with nothing pressed (no island, no button, no UIA,
 * a call refused). Toggling it again does not close Start.
 */
export async function pressStartButton(tray: Pointer): Promise<boolean> {
  const island = user32.symbols.FindWindowExW(tray, null, bridgeClass, null) as Pointer | null;
  if (unsupported || !island) return false;
  try {
    if (!(await start())) return false;
    startButton ??= propertyCondition(UIA_AutomationIdPropertyId, "StartButton");
    if (!startButton) return false;
    const found = new BigUint64Array(1);
    // Each object asked for, released on the UIA thread once the next one is had (or not).
    const next = async (from: Pointer | null, ask: (into: BigUint64Array) => Promise<number>) => {
      found[0] = 0n;
      try {
        return (await ask(found)) === 0 && found[0] ? (Number(found[0]) as Pointer) : null;
      } finally {
        if (from) releaseOnUiaThread(from);
      }
    };
    const root = await next(null, (into) => onUiaThread(automation!, ElementFromHandle, ["ptr", "buffer"], island, into));
    const button = root && (await next(root, (into) => onUiaThread(root, FindFirst, ["i32", "ptr", "buffer"], TreeScope_Descendants, startButton, into)));
    const toggle = button && (await next(button, (into) => onUiaThread(button, GetCurrentPatternAs, ["i32", "buffer", "buffer"], UIA_TogglePatternId, IID_IUIAutomationTogglePattern, into)));
    if (!toggle) return false;
    try {
      return (await onUiaThread(toggle, Toggle, [])) === 0;
    } finally {
      releaseOnUiaThread(toggle);
    }
  } catch (error) {
    return failed(error) ?? false;
  }
}

/** Explorer's task list buttons, or null when they cannot be read (no Explorer taskbar, no UIA). */
export async function readExplorerButtons(root: Pointer | null = taskbarContent() ?? explorerTray()): Promise<ExplorerButton[] | null> {
  if (unsupported || !root) return null;
  try {
    if (!(await start())) return null;
    const found = new BigUint64Array(1);
    if ((await onUiaThread(automation!, ElementFromHandle, ["ptr", "buffer"], root, found)) !== 0 || !found[0]) return null;
    const element = Number(found[0]) as Pointer;
    found[0] = 0n;
    try {
      if ((await onUiaThread(element, FindAllBuildCache, ["i32", "ptr", "ptr", "buffer"], TreeScope_Descendants, condition, cache, found)) !== 0 || !found[0]) return null;
    } finally {
      releaseOnUiaThread(element);
    }
    return buttonsIn(Number(found[0]) as Pointer);
  } catch (error) {
    return failed(error);
  }
}

/** The buttons in an array FindAllBuildCache returned (cached values, read in-process); releases it. */
function buttonsIn(array: Pointer): ExplorerButton[] {
  try {
    const length = new Int32Array(1);
    com(array, get_Length, ["ptr"], length);
    const buttons: ExplorerButton[] = [];
    for (let i = 0; i < length[0]!; i++) {
      out[0] = 0n;
      if (com(array, GetElement, ["i32", "ptr"], i, out) !== 0 || !out[0]) continue;
      const element = outPtr()!;
      try {
        buttons.push({
          appId: stringProp(element, get_CachedAutomationId).replace(/^Appid:\s*/i, ""),
          name: stringProp(element, get_CachedName),
          help: stringProp(element, get_CachedHelpText),
        });
      } finally {
        release(element);
      }
    }
    return buttons;
  } finally {
    release(array);
  }
}

const BUTTON_CLASS = "Taskbar.TaskListButtonAutomationPeer";

/** The button a HelpText event came from (its cached values), with the new HelpText; null when the sender is no task list button. */
function buttonOf(sender: Pointer, help: string): ExplorerButton | null {
  if (stringProp(sender, get_CachedClassName) !== BUTTON_CLASS) return null;
  const id = stringProp(sender, get_CachedAutomationId);
  if (!id) return null;
  return { appId: id.replace(/^Appid:\s*/i, ""), name: stringProp(sender, get_CachedName), help };
}

/**
 * Calls `helpChanged` (on the JS thread) with the button whose HelpText (badge, progress) Explorer
 * changed, and `changed` when buttons come and go or a change cannot be pinned to one button. UIA
 * calls its handlers on its own threads, so they are threadsafe COM sinks; the sender is kept
 * (AddRef'd) and the new value copied during the call (Tarve 0.13.4), and the registration's cache
 * request brings the sender's class, ID and name with the event, so a progress tick reads them
 * in-process instead of asking Explorer or searching the whole taskbar. Resolves to the stop
 * function, or null when Explorer's XAML taskbar or UIA is not there (watch again once it is).
 */
export async function watchExplorerButtons(
  changed: () => void,
  helpChanged: (button: ExplorerButton) => void,
  root: Pointer | null = taskbarContent(),
): Promise<(() => void) | null> {
  if (unsupported || !root) return null;
  try {
    return await watch(changed, helpChanged, root);
  } catch (error) {
    return failed(error);
  }
}

async function watch(changed: () => void, helpChanged: (button: ExplorerButton) => void, root: Pointer): Promise<(() => void) | null> {
  if (!(await start())) return null;
  const found = new BigUint64Array(1);
  if ((await onUiaThread(automation!, ElementFromHandle, ["ptr", "buffer"], root, found)) !== 0 || !found[0]) return null;
  const element = Number(found[0]) as Pointer;
  // HandlePropertyChangedEvent(this, sender, propertyId, newValue).
  const onProperty = threadsafeCallback(
    (_self: bigint, sender: bigint | null, _property: number, value: ThreadsafeVariant) => {
      try {
        const button = sender && (typeof value === "string" || value === null) ? buttonOf(Number(sender) as Pointer, value ?? "") : null;
        if (button) helpChanged(button);
        else changed();
      } catch (error) {
        console.error("[taskbar-buttons]", error);
        changed();
      } finally {
        releaseCom(sender);
      }
    },
    { args: ["ptr", { type: "ptr", keep: "com" }, "i32", { type: "ptr", copy: "variant" }] },
  );
  const onStructure = threadsafeCallback(changed, { args: ["ptr", "ptr", "i32", "ptr"] });
  const propertySink = threadsafeComObject({ iids: [IID_PropertyChangedEventHandler], methods: [onProperty] });
  const structureSink = threadsafeComObject({ iids: [IID_StructureChangedEventHandler], methods: [onStructure] });
  const stop = () => {
    onProperty.close();
    onStructure.close();
    // The sinks stay alive until UIA has let them go: it may still hold them while removing.
    void Promise.allSettled([
      onUiaThread(automation!, RemovePropertyChangedEventHandler, ["ptr", "ptr"], element, propertySink.pointer),
      onUiaThread(automation!, RemoveStructureChangedEventHandler, ["ptr", "ptr"], element, structureSink.pointer),
    ]).then(() => {
      propertySink.release();
      structureSink.release();
      releaseOnUiaThread(element);
    });
  };
  try {
    const hr =
      (await onUiaThread(automation!, AddPropertyChangedEventHandlerNativeArray, ["ptr", "i32", "ptr", "ptr", "buffer", "i32"], element, TreeScope_Subtree, cache, propertySink.pointer, helpTextProperty, helpTextProperty.length)) ||
      (await onUiaThread(automation!, AddStructureChangedEventHandler, ["ptr", "i32", "ptr", "ptr"], element, TreeScope_Subtree, null, structureSink.pointer));
    if (hr === 0) return stop;
  } catch (error) {
    stop();
    throw error;
  }
  stop();
  return null;
}
