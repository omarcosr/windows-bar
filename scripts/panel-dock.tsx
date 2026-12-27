/**
 * A fake dock for the panels (src/menu/panel.tsx), driven by real input: a harness window taken
 * over as the dock window (DockWindow.attach: floating, no AppBar, Explorer's taskbar left alone)
 * with two tiles and some empty bar, on each screen edge in turn. The cursor, clicks and Esc go
 * through SendInput, so focus, activation and light dismiss are Windows' own. On each edge it
 * checks: the panel opens beside the tile it came from, `GAP` px off the dock and inside the work
 * area; a click on the other tile swaps it there; a second click on its tile closes it (and it
 * stays closed); Esc goes a page back, then closes; a click on another window or on the dock's
 * empty bar closes it. Tile B sits in a HoverTip, as a widget's tile: its anchor on the side edges
 * is the HoverTip's id. On the bottom edge it also checks onOpened, a start page, closePanel's
 * promise, and the window while a page grows and shrinks by itself. It saves a screen grab of each
 * edge with the panel open.
 *
 *   bun scripts/panel-dock.tsx [--out <dir>]          default %EMPRYO_TMP%\panel-dock
 *   --edges <bottom,top,…>                             only those edges
 *   --entrance <n> [--load <k>]                        instead: n entrances timed on screen (see entrances)
 *   --loss <n> [--ways <part,…>] [--edge <e>]          instead: n clicks per way the dock is reached, losses counted (see losses)
 *   --keys [--edge <e>]                                instead: the kit's slider by real key events (see keys)
 *   --like-dock                                        the real dock's renderer, frame rate and renders (main.tsx)
 *
 * Another program injecting input meanwhile (a benchmark's SetCursorPos and SendInput) moves the
 * same cursor: a click then lands elsewhere ("cursor moved" in a failure's log).
 *
 * The config lives in a sandbox APPDATA under <out>: the user's dock config is never read or
 * written, and the watchdog DockWindow starts takes a lock named after that sandbox, not the dock's.
 * It moves the cursor and clicks: leave the mouse alone while it runs (about a minute).
 *
 * REAL, not behind scripts/no-effects.ts: a dock window of its own, the cursor, clicks and keys
 * through SendInput, the panels on this machine's services. A script, never run by `bun test`; run it
 * only when asked.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "panel-dock");
/** --loss <n>: n clicks per way the dock is reached, counting the ones a tile never heard (see losses); the tiles then open nothing. */
const lossCount = Number(arg("--loss") ?? 0);
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp, messageWindow, Pressable, Row, Text, View, Window, store } = await import("@tarve/core");
type AppHandle = import("@tarve/core").AppHandle;
type TaskbarEdge = "bottom" | "top" | "left" | "right";
const { configDir } = await import("../src/config");
if (!configDir.toLowerCase().startsWith(process.env.APPDATA.toLowerCase())) throw new Error(`config outside the sandbox: ${configDir}`);
const { barTheme } = await import("../src/menu/popup");
const panel = await import("../src/menu/panel");
const { DockWindow } = await import("../src/native/dock-window");
const { cursorPos, monitorOf, screenPixels, windowRect } = await import("../src/native/win32");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { HoverTip } = await import("../src/menu/hover-tip");
const { disksPanel } = await import("../src/panels/disks");
const { processorPanel } = await import("../src/panels/processor");
const { demoDisks, demoProcesses, demoSystem, kitPanel, kitState, still } = await import("./panel-demo");
const { qpcNow, startMeter } = await import("./meter");
const { cpus } = await import("node:os");
const { dlopen, FFIType, ptr } = await import("bun:ffi");

const user32 = dlopen("user32.dll", {
  SetCursorPos: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  SendInput: { args: [FFIType.u32, FFIType.ptr, FFIType.i32], returns: FFIType.u32 },
  GetForegroundWindow: { args: [], returns: FFIType.u64 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
  GetAncestor: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u64 },
  SetWindowPos: { args: [FFIType.u64, FFIType.i64, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  GetGUIThreadInfo: { args: [FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 },
  GetClassNameW: { args: [FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
  SetForegroundWindow: { args: [FFIType.u64], returns: FFIType.i32 },
});
const kernel32 = dlopen("kernel32.dll", { GetTickCount: { args: [], returns: FFIType.u32 } });
/** When the last input of the session came (GetLastInputInfo, GetTickCount ms): the user's, or what this harness injected. */
function lastInput() {
  const info = new Uint32Array([8, 0]);
  user32.symbols.GetLastInputInfo(ptr(info));
  return info[1]!;
}
/** GetTickCount at this harness's last injected input. */
let injectedAt = 0;
/** GetTickCount of the user's last input: input after this harness's last one is the user's. */
let userAt = lastInput();
/** Whether the user gave input since the last look. */
function userMoved() {
  const last = lastInput();
  if (last - injectedAt > 50 && last !== userAt) {
    userAt = last;
    return true;
  }
  return false;
}
/** Resolves once the user has left the mouse and keyboard alone for 60 s. */
async function userIdle() {
  let told = false;
  for (;;) {
    userMoved();
    const quiet = kernel32.symbols.GetTickCount() - userAt;
    if (quiet >= 60_000) return;
    if (!told) console.log(`waiting for the user to be idle (${Math.round(quiet / 1000)} s)`);
    told = true;
    await sleep(1000);
  }
}
/** Up front among the topmost windows, without activating it: over the real dock's, should it run there. */
const toFront = (hwnd: number) => user32.symbols.SetWindowPos(BigInt(hwnd), -1n, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
/** The UI thread's active and capturing windows (GUITHREADINFO, x64): where a press goes before it reaches a window. */
function uiThread(hwnd: number) {
  const info = new Uint8Array(72);
  const v = new DataView(info.buffer);
  v.setUint32(0, 72, true);
  const thread = user32.symbols.GetWindowThreadProcessId(BigInt(hwnd), null);
  if (!user32.symbols.GetGUIThreadInfo(thread, ptr(info))) return { active: 0, capture: 0 };
  return { active: Number(v.getBigUint64(8, true)), capture: Number(v.getBigUint64(24, true)) };
}
/** The top-level window at screen point `p` (physical px). */
const windowAt = (p: { x: number; y: number }) => Number(user32.symbols.GetAncestor(user32.symbols.WindowFromPoint(BigInt(Math.round(p.x) >>> 0) | (BigInt(Math.round(p.y) >>> 0) << 32n)), 2));

/** One INPUT record (x64: 40 bytes): a mouse button, or a key (`flags` high word: KEYEVENTF_*). */
function send(kind: "mouse" | "key", flags: number) {
  const buf = new Uint8Array(40);
  const v = new DataView(buf.buffer);
  if (kind === "mouse") v.setUint32(8 + 12, flags, true);
  else {
    v.setUint32(0, 1, true);
    v.setUint16(8, flags & 0xffff, true);
    v.setUint32(8 + 4, flags >>> 16, true);
  }
  if (user32.symbols.SendInput(1, ptr(buf), 40) !== 1) throw new Error("SendInput refused the input");
  injectedAt = kernel32.symbols.GetTickCount();
}
const MOUSE_DOWN = 0x0002;
const MOUSE_UP = 0x0004;
const RIGHT_DOWN = 0x0008;
const RIGHT_UP = 0x0010;
const VK_ESCAPE = 0x1b;
const KEY_UP = 0x0002 << 16;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/**
 * As a hand clicks: the pointer comes over the spot, rests, and the button goes down and, `hold` ms
 * later, up; `drag` px moves it away meanwhile (a press that clicks nothing). Resolves with the
 * release's time (qpcNow).
 */
async function click(x: number, y: number, how: { hold?: number; right?: boolean; drag?: number } = {}) {
  log = [];
  clickedAt = performance.now();
  user32.symbols.SetCursorPos(Math.round(x) - 6, Math.round(y) - 4);
  await sleep(40);
  user32.symbols.SetCursorPos(Math.round(x), Math.round(y));
  await sleep(80);
  const t = uiThread(Number(app.nativeHandle()));
  const named = (h: number) => (!h ? "none" : h === Number(app.nativeHandle()) ? "dock" : h === Number(popup.nativeHandle()) ? "panel" : h === Number(outside.nativeHandle()) ? "outside" : String(h));
  note(`before: active ${named(t.active)} capture ${named(t.capture)} fg ${named(Number(user32.symbols.GetForegroundWindow()))} under ${named(windowAt({ x, y }))}`);
  send("mouse", how.right ? RIGHT_DOWN : MOUSE_DOWN);
  if (how.drag) {
    for (let step = 1; step <= 6; step++) {
      await sleep(16);
      user32.symbols.SetCursorPos(Math.round(x + (how.drag * step) / 6), Math.round(y - (how.drag * step) / 6));
    }
  }
  if (how.hold ?? 60) await sleep(how.hold ?? 60);
  // Another program's injected input moves the same cursor: then the release lands elsewhere.
  const now = cursorPos();
  const meant = how.drag ? { x: Math.round(x + how.drag), y: Math.round(y - how.drag) } : { x: Math.round(x), y: Math.round(y) };
  if (now.x !== meant.x || now.y !== meant.y) note(`cursor moved to ${now.x},${now.y}`);
  const up = qpcNow();
  send("mouse", how.right ? RIGHT_UP : MOUSE_UP);
  return up;
}
async function escape() {
  send("key", VK_ESCAPE);
  await sleep(50);
  send("key", VK_ESCAPE | KEY_UP);
}
/** Waits for `ok` (every 20 ms), at most `ms`: whether it came. */
async function until(ok: () => boolean, ms = 1500) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (ok()) return true;
    await sleep(20);
  }
  return ok();
}

// ---------- the fake dock ----------

const TILE = 44;
const disks = still(disksPanel);
let dock: ReturnType<typeof DockWindow.attach> | null = null;
let pending: [number, number] | null = null;
/** What tile A opens: the kit, or the processor panel when measuring entrances. */
let tileA: import("../src/menu/panel").PanelSpec = kitPanel;

/** Clicks each tile received: a check that failed tells a click that never came from a panel that did not answer. */
const presses: Record<string, number> = {};
/** What happened since the last click, with ms since it: presses, clicks, focus changes, openings. */
let log: string[] = [];
let clickedAt = 0;
const note = (what: string) => log.push(`${Math.round(performance.now() - clickedAt)}:${what}`);

function Tile(props: { id?: string; name: string; label: string; onClick: () => void }) {
  return (
    <Pressable
      id={props.id}
      onPointerDown={() => note(`down ${props.name}`)}
      onPointerUp={() => note(`up ${props.name}`)}
      onPointerCancel={() => note(`cancel ${props.name}`)}
      onClick={() => {
        note(`click ${props.name}`);
        presses[props.name] = (presses[props.name] ?? 0) + 1;
        props.onClick();
      }}
      style={{ width: TILE, height: TILE, radius: 10, background: "#33445e", align: "center", justify: "center" }}>
      <Text style={{ color: "#ffffff", fontSize: 14 }}>{props.label}</Text>
    </Pressable>
  );
}

function FakeDock() {
  const vertical = taskbarPrefs.edge === "left" || taskbarPrefs.edge === "right";
  const Line = vertical ? View : Row;
  return (
    <Window title="Fake dock" width={400} height={80} frameless chrome="none" resizable={false} skipTaskbar level="alwaysOnTop" theme={barTheme()}>
      <View
        onSize={({ borderBox }) => {
          if (dock) dock.setContentSize(borderBox.width, borderBox.height);
          else pending = [borderBox.width, borderBox.height];
        }}
        style={{ alignSelf: "start", padding: 6, background: "#1b2230" }}
      >
        <Line style={{ gap: 8 }}>
          <Tile id="tile-a" name="tile-a" label="A" onClick={() => lossCount || panel.togglePanel(tileA, "tile-a")} />
          {/* As a widget's tile: its anchor is the id of the HoverTip around it, also on a side edge. */}
          <HoverTip id="tile-b" tip={() => ["B"]}>
            <Tile name="tile-b" label="B" onClick={() => lossCount || panel.togglePanel(disks, "tile-b")} />
          </HoverTip>
          <View id="dock-empty" style={{ width: vertical ? TILE : 140, height: vertical ? 140 : TILE }} />
        </Line>
      </View>
    </Window>
  );
}

function Outside() {
  return (
    <Window title="Outside" width={240} height={140} level="alwaysOnTop" theme={barTheme()} style={{ background: "#2a2f3a", align: "center", justify: "center" }}>
      <Text style={{ color: "#ffffff" }}>outra janela</Text>
    </Window>
  );
}

/** A still window behind where the panel opens (--entrance): what other apps draw there would count as the panel's frames. */
function Backdrop() {
  return <Window title="Backdrop" width={300} height={300} frameless chrome="none" resizable={false} skipTaskbar level="alwaysOnTop" activation="never" visible={false} style={{ background: "#20283a" }} />;
}

// The dock's presses and releases, as the real dock reports them (main.tsx): a press on the panel's tile ends there.
// --like-dock: also the real dock's renderer, frame rate and renders (main.tsx).
const likeDock = argv.includes("--like-dock") ? ({ renderer: "auto", maxFps: null, renderAfterHandlers: false } as const) : ({ renderer: "cpu" } as const);
const app = createApp(FakeDock, { ...likeDock, closeBehavior: "exit", pointerEvents: true, onError: ({ error, source }) => console.error(`[${source}]`, error) });
await app.ready;
dock = DockWindow.attach(app, { mode: "floating", align: "center", reserveSpace: false, hideNativeTaskbar: false, bottomMargin: 8, stripOverlap: 0, barHeight: 56, edge: "bottom" });
// Set by the view's onSize, which TypeScript does not see run.
const first = pending as [number, number] | null;
if (first) dock.setContentSize(...first);
const dockHwnd = () => Number(app.nativeHandle()) as never;
const outside = app.openWindow(Outside, { id: "outside", renderer: "cpu" });
await outside.ready;
// In the work area's corner: away from a dock on any edge, and from the panel by its tiles.
const corner = monitorOf(dockHwnd()).work;
outside.setBounds({ x: corner.left + 40, y: corner.top + 40, physical: true });
const popup: AppHandle = await panel.initPanels(app);
app.onFocusChange((focused, change) => note(`dock ${focused ? "focus" : `blur→${change.to ?? "?"}`}`));
popup.onFocusChange((focused, change) => note(`panel ${focused ? "focus" : `blur→${change.to ?? "?"}:${change.pointerTarget ?? ""}`}`));
outside.onFocusChange((focused) => note(`outside ${focused ? "focus" : "blur"}`));
app.onEvent((event) => {
  if (event.type === "pointer" && event.phase !== "wheel") note(`dock ${event.phase}${event.button ? ` button ${event.button}` : ""}`);
});
popup.onWindowChange(({ change }) => note(`panel ${change}`));
demoSystem();
demoDisks();
demoProcesses();

const work = () => monitorOf(dockHwnd()).work;
const center = (r: { left: number; top: number; right: number; bottom: number }) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
const tileCenter = (id: string) => {
  const r = DockWindow.nodeScreenRect(id);
  if (!r) throw new Error(`${id} is not laid out`);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
const popupRect = () => windowRect(Number(popup.nativeHandle()) as never);
/** The panel's surface on screen (its frame, at rest): the window keeps room around it (createDockPopup's `extent`). */
const surfaceRect = () => {
  const r = panel.panelNodeRect("pn-frame");
  if (!r) throw new Error("the panel is not shown");
  return { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height };
};
/** The window stopped moving (the entrance's rise, a swap's move): two reads 120 ms apart agree. */
async function settled(rect: () => { left: number; top: number; right: number; bottom: number }) {
  let last = JSON.stringify(rect());
  for (let i = 0; i < 20; i++) {
    await sleep(120);
    const now = JSON.stringify(rect());
    if (now === last) return;
    last = now;
  }
}

const { screens } = await app.screens();
const scale = screens.find((s) => s.primary)?.scale ?? 1;
const GAP = Math.round(8 * scale);

/** Where the panel sits against the dock and the tile it opened from. */
function placement(edge: TaskbarEdge, tile: string) {
  const p = surfaceRect();
  const d = windowRect(dockHwnd());
  const w = work();
  const t = tileCenter(tile);
  const c = center(p);
  const beside = edge === "bottom" ? d.top - p.bottom : edge === "top" ? p.top - d.bottom : edge === "left" ? p.left - d.right : d.left - p.right;
  const across = edge === "bottom" || edge === "top";
  const off = Math.round(across ? c.x - t.x : c.y - t.y);
  // Centred on the tile, or held off the work area's end by the gap.
  const clamped = across ? p.left - w.left === GAP || w.right - p.right === GAP : p.top - w.top === GAP || w.bottom - p.bottom === GAP;
  const inside = p.left >= w.left && p.top >= w.top && p.right <= w.right && p.bottom <= w.bottom;
  const ok = beside === GAP && (Math.abs(off) <= 1 || clamped) && inside;
  return { ok, beside, off, clamped, inside, panel: `${p.left},${p.top} ${p.right - p.left}x${p.bottom - p.top}` };
}

async function grab(file: string) {
  const p = popupRect();
  const d = windowRect(dockHwnd());
  const l = Math.min(p.left, d.left) - 20;
  const t = Math.min(p.top, d.top) - 20;
  const r = Math.max(p.right, d.right) + 20;
  const b = Math.max(p.bottom, d.bottom) + 20;
  const script = `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap ${r - l}, ${b - t}; $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(${l}, ${t}, 0, 0, $b.Size); $b.Save('${file}'); $g.Dispose(); $b.Dispose()`;
  await Bun.spawn(["powershell", "-NoProfile", "-Command", script], { stdout: "ignore", stderr: "inherit" }).exited;
}

const results: { edge: TaskbarEdge; check: string; ok: boolean; detail?: unknown }[] = [];
const record = (edge: TaskbarEdge, check: string, ok: boolean, detail?: unknown) => {
  results.push({ edge, check, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${edge} ${check}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
};
const closed = async () => (await until(() => !panel.panelOpen(), 1200)) && !(await until(() => panel.panelOpen(), 400));
/** Clicks tile `id` (or a spot): with how many clicks the tile received, for a failure's detail. */
async function clickOn(id: string, how?: Parameters<typeof click>[2]) {
  const before = presses[id] ?? 0;
  const at = tileCenter(id);
  const under = windowAt(at) === Number(app.nativeHandle()) ? "dock" : `other:${windowAt(at)}`;
  await click(at.x, at.y, how);
  return () => ({ clicked: at, under, received: (presses[id] ?? 0) - before, open: panel.panelOpen(), log: log.join(" ") });
}
/** After an opening: its entrance (the window rises ~400 ms), then still. */
async function standing() {
  await sleep(450);
  await settled(popupRect);
}

/** Opens the kit panel from tile A, by a click, and waits for it to stand still. */
async function openA(edge: TaskbarEdge) {
  const detail = await clickOn("tile-a");
  const ok = await until(() => panel.panelOpen(tileA.id));
  if (!ok) record(edge, "opens from tile A", false, detail());
  else await standing();
  return ok;
}

/** A panel for the API: a start page, and a block on the main page that grows and shrinks by itself. */
const growth = store({ extra: 0, card: false });
let openedAt = 0;
const opened: number[] = [];
const apiPanel: import("../src/menu/panel").PanelSpec = {
  id: "api",
  width: 320,
  onOpened: () => opened.push(Math.round(performance.now() - openedAt)),
  View() {
    if (panel.panelPage() === "start") return <Text style={{ color: "#ffffff" }}>start page</Text>;
    return (
      <>
        <View style={{ height: 80, background: "#3a4a64", radius: 8 }} />
        {growth.card ? <View style={{ height: 100, background: "#6b5a8f", radius: 8 }} /> : null}
        <View style={{ height: growth.extra, overflow: "hidden", shrink: 0, transition: { height: { duration: 220, easing: "easeOut" } } }}>
          <View style={{ height: 120, background: "#56708f", radius: 8 }} />
        </View>
      </>
    );
  },
};

/** The sizes the panel window took while `run` played: the first is where it started. */
async function windowSizes(run: () => void, ms = 700) {
  const hwnd = Number(popup.nativeHandle()) as never;
  const sizes: string[] = [];
  const look = () => {
    const r = windowRect(hwnd);
    const size = `${r.right - r.left}x${r.bottom - r.top}`;
    if (size !== sizes[sizes.length - 1]) sizes.push(size);
  };
  look();
  const watch = setInterval(look, 2);
  run();
  await sleep(ms);
  clearInterval(watch);
  return sizes;
}

/** onOpened, a start page, closePanel's promise, and the window while a page changes height by itself. */
async function apiChecks(edge: TaskbarEdge) {
  opened.length = 0;
  await popup.stats({ reset: true });
  openedAt = performance.now();
  panel.togglePanel(apiPanel, "tile-a");
  await sleep(1200);
  const stats = await popup.stats();
  record(edge, "onOpened once, after the entrance", opened.length === 1 && opened[0]! > 150 && opened[0]! < 1000, { onOpenedMs: opened, updates: stats.js.update.count, updateMaxMs: +stats.js.update.max.toFixed(2) });

  // A card that appears and goes at once: the area moves to it, the window takes its size once.
  const appear = await windowSizes(() => (growth.card = true));
  record(edge, "a card appears: window resized once", appear.length <= 2, { sizes: appear });
  const gone = await windowSizes(() => (growth.card = false));
  record(edge, "a card goes: window resized once, at the end", gone.length <= 2, { sizes: gone });
  // A block whose own height moves: each frame's height is new, and only a shrink is known ahead.
  const grow = await windowSizes(() => (growth.extra = 120));
  record(edge, "a block grows by itself (window sizes, for the record)", true, { sizes: grow.length, final: grow.at(-1) });
  const shrink = await windowSizes(() => (growth.extra = 0));
  record(edge, "a block shrinks by itself: window resized once, at the end", shrink.length <= 2, { sizes: shrink });

  // onOpened on each path an opening takes: closed while it comes in, opened again while it closes,
  // and overtaken by another panel while it comes in (that one's own onOpened, never the first's).
  const overtaken = { ...apiPanel, id: "api-other", onOpened: () => opened.push(-1) };
  opened.length = 0;
  void panel.openPanel(apiPanel, "tile-a");
  await sleep(120);
  await panel.closePanel();
  await sleep(700);
  record(edge, "closed while coming in: no onOpened", opened.length === 0, { opened: [...opened] });
  openedAt = performance.now();
  void panel.openPanel(apiPanel, "tile-a");
  await sleep(700);
  void panel.closePanel();
  await sleep(40);
  void panel.openPanel(apiPanel, "tile-a");
  await sleep(900);
  record(edge, "opened again while closing: onOpened for each opening", opened.length === 2 && opened.every((ms) => ms > 0), { opened: [...opened] });
  // Opened again before it was off screen: that close's promise says so at once (false), not at a later close.
  const cancelled = panel.closePanel();
  await sleep(40);
  void panel.openPanel(apiPanel, "tile-a");
  const answer = await Promise.race([cancelled, sleep(50).then(() => "late")]);
  record(edge, "a close a reopen overtook settles false at the reopen", answer === false, { answer });
  await sleep(700);
  await panel.closePanel();
  await sleep(300);
  opened.length = 0;
  void panel.openPanel(overtaken, "tile-a");
  await sleep(60);
  void panel.openPanel(apiPanel, "tile-b");
  await sleep(900);
  record(edge, "overtaken while coming in: only the last panel's onOpened", opened.length === 1 && opened[0]! > 0, { opened: [...opened] });

  const start = performance.now();
  await panel.closePanel();
  const visible = user32.symbols.IsWindowVisible(BigInt(popup.nativeHandle()!)) !== 0;
  record(edge, "closePanel settles once the window is hidden", !visible && !panel.panelOpen(), { ms: Math.round(performance.now() - start), visible });
  record(edge, "closePanel with nothing open settles at once", await Promise.race([panel.closePanel().then(() => true), sleep(50).then(() => false)]));

  await panel.openPanel(apiPanel, "tile-a", { page: "start" });
  await standing();
  record(edge, "opens on its start page", panel.panelPage() === "start" && panel.panelDepth() === 1, { page: panel.panelPage(), depth: panel.panelDepth() });
  await escape();
  record(edge, "Esc on the start page closes", await closed());
  await sleep(300);
}

/** The CPU time of every core so far, ms: busy share = 1 - idle/all between two reads. */
const cpuTime = () => cpus().reduce((sum, c) => ({ idle: sum.idle + c.times.idle, all: sum.all + c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }), { idle: 0, all: 0 });
const quantile = (xs: number[], q: number) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * q) - 1)]! : NaN;
};

/**
 * --entrance <n>: the processor panel opened n times by a click on tile A (bottom edge), what the
 * screen shows over where it opens timed from the click's release to its onOpened: the first
 * frame, and the longest wait between two frames while it comes in (each of its frames changes:
 * a wait past one refresh is a frame lost). --load <k> keeps k processes busy meanwhile.
 */
async function entrances(count: number, load: number) {
  let settledAt = 0;
  tileA = { ...still(processorPanel), onOpened: () => (settledAt = qpcNow()) };
  await sleep(600);
  await settled(() => windowRect(dockHwnd()));
  if (!(await openA("bottom"))) return;
  const p = popupRect();
  const d = windowRect(dockHwnd());
  await panel.closePanel();
  await sleep(400);
  const pad = Math.round(16 * scale);
  const rect = { left: p.left - pad, top: p.top - pad, right: p.right + pad, bottom: Math.min(p.bottom + pad, d.top - 1) };
  const backdrop = app.openWindow(Backdrop, { id: "backdrop", renderer: "cpu" });
  await backdrop.ready;
  backdrop.setBounds({ x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top, physical: true });
  backdrop.show({ activate: false });
  const burners = Array.from({ length: load }, () => Bun.spawn([process.execPath, "-e", "for(;;){}"], { stdout: "ignore", stderr: "ignore" }));
  await sleep(500);
  // What changed on screen there, and every frame Windows composed there (a window still fully
  // transparent, or drawn the same, counts in the second only).
  const meter = await startMeter(rect, { pixels: true });
  const composed = await startMeter(rect);
  await sleep(300);
  const a = tileCenter("tile-a");
  const middle = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  const panelHwnd = Number(popup.nativeHandle());
  /** The panel's transitions that ended during an opening, by property: what onOpened waits for. */
  let ended: string[] = [];
  popup.onEvent((event) => {
    if (event.type === "motionComplete") ended.push(String((event as { property?: string }).property));
  });
  const rows: Record<string, number | string | boolean>[] = [];
  for (let i = 0; i < count; i++) {
    settledAt = 0;
    ended = [];
    await popup.stats({ reset: true });
    toFront(Number(backdrop.nativeHandle()));
    toFront(Number(app.nativeHandle()));
    // Another app's window over the tile or the panel's place would take the click or draw there.
    const clearBefore = windowAt(a) === Number(app.nativeHandle()) && windowAt(middle) === Number(backdrop.nativeHandle());
    const cpu0 = cpuTime();
    const pressed = presses["tile-a"] ?? 0;
    const up = await click(a.x, a.y);
    // At the release: the window under the tile, and whether the tile heard the click.
    const under = windowAt(a) === Number(app.nativeHandle()) ? "dock" : `other:${windowAt(a)}`;
    await sleep(150);
    const clearAfter = windowAt(middle) === panelHwnd;
    await sleep(850);
    const cpu1 = cpuTime();
    const stats = await popup.stats();
    const end = settledAt || up + 800;
    // Composed frames: one per refresh while the window changes, so a wait past one refresh is a
    // frame lost. Changed pixels: the first one seen; an easing's last steps may change none.
    const frames = composed.times.filter((t) => t > up && t <= end + 10);
    const gaps = frames.slice(1).map((t, k) => ({ at: frames[k]! - up, gap: t - frames[k]! }));
    const longest = gaps.reduce((m, g) => (g.gap > m.gap ? g : m), { at: NaN, gap: 0 });
    const row = {
      clean: clearBefore && clearAfter && stats.js.update.count > 0,
      under,
      received: (presses["tile-a"] ?? 0) - pressed,
      first: +((meter.times.find((t) => t > up) ?? NaN) - up).toFixed(1),
      composedFirst: frames.length ? +(frames[0]! - up).toFixed(1) : NaN,
      settled: settledAt ? Math.round(settledAt - up) : NaN,
      frames: frames.length,
      longestGap: +longest.gap.toFixed(1),
      gapAt: Math.round(longest.at),
      late: gaps.filter((g) => g.gap > 9.5).map((g) => `${g.at.toFixed(0)}:+${g.gap.toFixed(0)}`).join(" "),
      cpu: Math.round(100 * (1 - (cpu1.idle - cpu0.idle) / (cpu1.all - cpu0.all))),
      presented: stats.native.phases?.present.count ?? NaN,
      updates: stats.js.update.count,
      updateMax: +stats.js.update.max.toFixed(1),
      ended: [...new Set(ended)].join(","),
      // Clicks the tile received and focus changes since the press, ms after it.
      log: log.join(" "),
      nativeMax: Object.entries(stats.native.phases ?? {})
        .filter(([, phase]) => phase.max > 6)
        .map(([name, phase]) => `${name} ${phase.max.toFixed(0)}`)
        .join(" "),
    };
    console.log("ENTRANCE", JSON.stringify(row));
    rows.push(row);
    await panel.closePanel();
    await sleep(500);
  }
  meter.stop();
  composed.stop();
  for (const burner of burners) burner.kill();
  backdrop.hide();
  const clean = rows.filter((r) => r.clean);
  const of = (key: string) => clean.map((r) => Number(r[key]));
  const sum = (key: string) => `p50 ${quantile(of(key), 0.5)} p90 ${quantile(of(key), 0.9)} max ${quantile(of(key), 1)}`;
  // Two refreshes is the most a frame on time waits: the renderer's ~4.6 ms cadence against 4.2 ms refreshes skips one now and then.
  const lost = clean.filter((r) => Number(r.longestGap) > 9.5).length;
  console.log(`SUMMARY clean ${clean.length}/${rows.length} load=${load} cpu ${sum("cpu")}% | first frame ${sum("first")} ms | longest gap ${sum("longestGap")} ms (frames lost in ${lost}) | settled ${sum("settled")} ms`);
}

/**
 * Clicks lost on the way to a tile: `count` clicks for each way the dock is reached (already in
 * front, from another window of this app, from the panel), released 0-120 ms after the press. A
 * click counts only while the user leaves the mouse and keyboard alone (no input but this harness's
 * for 60 s; one that came meanwhile drops the sample) and lands on the dock (WindowFromPoint). Each
 * loss prints what the tile heard and the foreground and mouse capture changes (WinEvents) meanwhile.
 */
async function losses(count: number) {
  const named = (h: bigint | number) => {
    const n = Number(h);
    if (!n) return "none";
    if (n === Number(app.nativeHandle())) return "dock";
    if (n === Number(popup.nativeHandle())) return "panel";
    if (n === Number(outside.nativeHandle())) return "outside";
    const pid = new Uint32Array(1);
    user32.symbols.GetWindowThreadProcessId(BigInt(n), ptr(pid));
    const cls = new Uint16Array(64);
    const len = user32.symbols.GetClassNameW(BigInt(n), ptr(cls), 64);
    return `${Buffer.from(cls.buffer, 0, len * 2).toString("utf16le")}@${pid[0] === process.pid ? "self" : pid[0]}`;
  };
  const EVENTS: Record<number, string> = { 3: "foreground", 8: "captureStart", 9: "captureEnd" };
  const hook = messageWindow({
    winEvents: [{ min: 0x0003 }, { min: 0x0008, max: 0x0009 }],
    onMessage: (event) => {
      if (event.type === "winEvent") note(`${EVENTS[event.event] ?? event.event} ${named(event.hwnd)}`);
    },
  });
  const idle = userIdle;
  const fg = () => Number(user32.symbols.GetForegroundWindow());
  // Another process's window in front (as the app in use is): a form of a PowerShell this harness starts.
  const FOREIGN = "panel-dock foreign window";
  const foreign = Bun.spawn(
    [
      "powershell",
      "-NoProfile",
      "-Command",
      `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.Form; $f.Text = '${FOREIGN}'; $f.TopMost = $true; $f.ShowInTaskbar = $false; $f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(${work().left + 40}, ${work().top + 260}); $f.Size = New-Object System.Drawing.Size(240, 120); [void]$f.ShowDialog()`,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const title = Buffer.from(`${FOREIGN}\0`, "utf16le");
  const foreignHwnd = () => Number(user32.symbols.FindWindowW(null, ptr(title)));
  await until(() => foreignHwnd() !== 0, 15_000);
  const ways: { name: string; tile: string; before: () => Promise<boolean> }[] = [
    // This process is in front after its own click: Windows lets it hand the foreground over.
    {
      name: "from another app",
      tile: "tile-a",
      before: async () => {
        user32.symbols.SetForegroundWindow(BigInt(foreignHwnd()));
        await until(() => fg() === foreignHwnd(), 800);
        // Refused while another app is in front (the user's): that one is the app in use then.
        return ![app, popup, outside].some((w) => Number(w.nativeHandle()) === fg());
      },
    },
    { name: "dock in front", tile: "tile-a", before: async () => fg() === Number(app.nativeHandle()) || (app.activate(), until(() => fg() === Number(app.nativeHandle()), 800)) },
    { name: "from another window", tile: "tile-a", before: async () => (outside.activate(), until(() => fg() === Number(outside.nativeHandle()), 800)) },
    {
      name: "from the panel",
      tile: "tile-b",
      before: async () => {
        void panel.openPanel(kitPanel, "tile-a");
        const ok = await until(() => panel.panelOpen() && fg() === Number(popup.nativeHandle()), 1500);
        await sleep(450);
        return ok;
      },
    },
  ];
  const holds = [0, 30, 60, 120];
  const only = arg("--ways")?.split(",");
  if (only) ways.splice(0, ways.length, ...ways.filter((w) => only.some((o) => w.name.includes(o))));
  // Away from the bottom, where WindowsBar's own dock may run: no click of this harness lands on it.
  const edge = (arg("--edge") ?? "right") as TaskbarEdge;
  taskbarPrefs.edge = edge;
  dock!.update({ edge });
  await sleep(1500);
  await settled(() => windowRect(dockHwnd()));
  try {
    for (const way of ways) {
      // `interfered`: another program took the mouse capture or moved the cursor during the click.
      const tally = { clicks: 0, lost: 0, cancelled: 0, unreached: 0, offTarget: 0, dropped: 0, interfered: 0, lostInterfered: 0 };
      for (let i = 0; tally.clicks < count; i++) {
        await idle();
        if (!(await way.before())) {
          console.log(`LOSS-SETUP ${way.name}: could not reach the start state (fg ${named(fg())})`);
          await sleep(500);
          continue;
        }
        const at = tileCenter(way.tile);
        const under = windowAt(at);
        const hold = holds[i % holds.length]!;
        const front = named(fg());
        const heard = presses[way.tile] ?? 0;
        await click(at.x, at.y, { hold });
        await sleep(350);
        if (panel.panelOpen()) await panel.closePanel();
        if (userMoved()) {
          tally.dropped++;
          continue;
        }
        if (under !== Number(app.nativeHandle())) {
          tally.offTarget++;
          console.log(`LOSS-OFFTARGET ${way.name} under ${named(under)}`);
          continue;
        }
        tally.clicks++;
        const text = log.join(" ");
        const others = (pid: string) => pid !== "self" && Number(pid) !== foreign.pid;
        const interfered = text.includes("cursor moved") || [...text.matchAll(/captureStart \S+@(\S+)/g)].some((m) => others(m[1]!));
        if (interfered) tally.interfered++;
        if ((presses[way.tile] ?? 0) > heard) continue;
        tally.lost++;
        if (interfered) tally.lostInterfered++;
        if (text.includes(`cancel ${way.tile}`)) tally.cancelled++;
        if (!text.includes(`down ${way.tile}`)) tally.unreached++;
        console.log(`LOSS ${way.name} hold ${hold} front ${front}: ${text}`);
      }
      console.log(`LOSS-SUMMARY ${way.name}: ${JSON.stringify(tally)}`);
    }
  } finally {
    hook.dispose();
    foreign.kill();
  }
}

/**
 * --keys: the kit panel's slider from the keyboard, by real key events (SendInput, only while the
 * panel is in front): a click on it gives it the keyboard; then each key, a key held down (key-downs
 * 33 ms apart, as the keyboard repeats); its focus ring on screen; UI Automation's SetValue; and a
 * click and a drag after the keys, as before.
 */
async function keys(edge: TaskbarEdge) {
  const ids = { slider: "k-volume" };
  const VK: Record<string, number> = { ArrowRight: 0x27, ArrowUp: 0x26, ArrowLeft: 0x25, ArrowDown: 0x28, PageUp: 0x21, PageDown: 0x22, Home: 0x24, End: 0x23 };
  const inFront = () => Number(user32.symbols.GetForegroundWindow()) === Number(popup.nativeHandle());
  const press = async (key: string, repeats = 0) => {
    // Keys go to the window in front: never to another app's.
    if (!inFront()) throw new Error(`the panel is not in front: ${key} not sent`);
    send("key", VK[key]!);
    for (let i = 0; i < repeats; i++) {
      await sleep(33);
      send("key", VK[key]!);
    }
    await sleep(40);
    send("key", VK[key]! | KEY_UP);
    await sleep(120);
    return kitState.volume;
  };
  const slider = () => {
    const r = panel.panelNodeRect(ids.slider);
    if (!r) throw new Error("the slider is not on screen");
    return r;
  };
  /** The pixel just above the slider, where its focus ring draws. */
  const ring = async () => {
    const r = slider();
    const [p] = await screenPixels([{ x: Math.round(r.x + r.width / 2), y: r.y - Math.round(3 * scale) }]);
    return p ? p.slice(0, 3).join(",") : "";
  };
  taskbarPrefs.edge = edge;
  dock!.update({ edge });
  await sleep(1500);
  await settled(() => windowRect(dockHwnd()));
  await userIdle();
  if (!(await openA(edge))) return;
  const unfocused = await ring();
  const r = slider();
  await click(r.x + r.width / 2, r.y + r.height / 2);
  await sleep(300);
  const clicked = kitState.volume;
  record(edge, "a click on the slider sets it and gives it the keyboard", Math.abs(clicked - 50) <= 3 && inFront(), { volume: clicked, front: inFront() });
  let v = clicked;
  const steps: [string, (v: number) => number][] = [
    ["ArrowRight", (v) => v + 1],
    ["ArrowUp", (v) => v + 1],
    ["ArrowLeft", (v) => v - 1],
    ["ArrowDown", (v) => v - 1],
    ["PageUp", (v) => v + 10],
    ["PageDown", (v) => v - 10],
    ["End", () => 100],
    ["Home", () => 0],
  ];
  for (const [key, expect] of steps) {
    const want = expect(v);
    v = await press(key);
    record(edge, `key ${key}`, v === want, { volume: v, want });
    if (key === "ArrowRight") record(edge, "focus ring shows once keys are used", (await ring()) !== unfocused, { before: unfocused, after: await ring() });
  }
  // Held: the values the slider asked while the key was down, one step each, none skipped.
  kitState.volume = 50;
  await sleep(200);
  const seen: number[] = [];
  const watch = setInterval(() => seen.at(-1) !== kitState.volume && seen.push(kitState.volume), 5);
  const held = await press("ArrowRight", 9);
  clearInterval(watch);
  record(edge, "a held key steps one at a time", held === 60 && seen.every((s, i) => i === 0 || s === seen[i - 1]! + 1), { seen });
  // Assistive technology: UI Automation's RangeValue on the slider, as a screen reader sets it.
  const text = await new Response(
    Bun.spawn(
      [
        "powershell",
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes; $w = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]${Number(popup.nativeHandle())}); $c = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Slider); $s = $w.FindFirst([Windows.Automation.TreeScope]::Descendants, $c); if ($s) { $p = $s.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern); "name=$($s.Current.Name) value=$($p.Current.Value) small=$($p.Current.SmallChange)"; $p.SetValue(30); 'set' } else { 'no slider' }`,
      ],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    ).stdout,
  ).text();
  await sleep(300);
  record(edge, "UI Automation SetValue(30)", kitState.volume === 30, { volume: kitState.volume, uia: text.trim() });
  // The pointer as before: a click at a quarter, a drag to three quarters.
  const s = slider();
  const travel = (f: number) => s.x + s.height / 2 + f * (s.width - s.height);
  await click(travel(0.25), s.y + s.height / 2);
  await sleep(300);
  const quarter = kitState.volume;
  user32.symbols.SetCursorPos(Math.round(travel(0.25)), Math.round(s.y + s.height / 2));
  send("mouse", MOUSE_DOWN);
  for (let i = 1; i <= 10; i++) {
    await sleep(16);
    user32.symbols.SetCursorPos(Math.round(travel(0.25 + (0.5 * i) / 10)), Math.round(s.y + s.height / 2));
  }
  await sleep(60);
  send("mouse", MOUSE_UP);
  await sleep(300);
  record(edge, "click and drag still set it", Math.abs(quarter - 25) <= 3 && Math.abs(kitState.volume - 75) <= 3, { click: quarter, drag: kitState.volume });
  await panel.closePanel();
}

const cursor = cursorPos();
const entranceCount = Number(arg("--entrance") ?? 0);
const keysMode = argv.includes("--keys");
const guard = setTimeout(
  () => {
    console.error("timed out");
    process.exit(1);
  },
  lossCount ? 3_600_000 : Math.max(180_000, 60_000 + entranceCount * 4000),
);
try {
  if (entranceCount) await entrances(entranceCount, Number(arg("--load") ?? 0));
  if (lossCount) await losses(lossCount);
  if (keysMode) await keys((arg("--edge") ?? "right") as TaskbarEdge);
  const only = arg("--edges")?.split(",") as TaskbarEdge[] | undefined;
  for (const edge of entranceCount || lossCount || keysMode ? [] : (only ?? (["bottom", "top", "left", "right"] as const))) {
    taskbarPrefs.edge = edge;
    dock.update({ edge });
    // On its edge, `bottomMargin` off the work area's side (DockWindow.layout), and still there.
    const margin = Math.round(8 * scale);
    const onEdge = () => {
      const r = windowRect(dockHwnd());
      const w = work();
      const vertical = edge === "left" || edge === "right";
      const shape = vertical ? r.bottom - r.top > r.right - r.left : r.right - r.left > r.bottom - r.top;
      const side = { bottom: w.bottom - r.bottom, top: r.top - w.top, left: r.left - w.left, right: w.right - r.right }[edge];
      return shape && side === margin;
    };
    let placed = false;
    for (let i = 0; i < 3 && !placed; i++) {
      await until(onEdge, 2000);
      await settled(() => windowRect(dockHwnd()));
      await sleep(250);
      placed = onEdge();
    }
    if (!placed) {
      record(edge, "dock on its edge", false, windowRect(dockHwnd()));
      continue;
    }

    // Placement, from each tile, and the swap between them.
    if (!(await openA(edge))) continue;
    const atA = placement(edge, "tile-a");
    record(edge, "opens beside tile A", atA.ok, atA);
    await grab(join(out, `dock-${edge}.png`));
    const toB = await clickOn("tile-b");
    const swapped = await until(() => panel.panelOpen(disks.id));
    if (swapped) await standing();
    const atB = placement(edge, "tile-b");
    record(edge, "swaps to tile B", swapped && atB.ok, { ...atB, ...toB() });
    // Swaps released 0-200 ms after the press (the blur's close and the click's opening in either
    // order with the close's fade): each comes in whole, never an empty panel, beside its tile.
    let from = "tile-b";
    for (const hold of [0, 40, 80, 120, 160, 200]) {
      const to = from === "tile-b" ? "tile-a" : "tile-b";
      const id = to === "tile-a" ? tileA.id : disks.id;
      const detail = await clickOn(to, { hold });
      const came = await until(() => panel.panelOpen(id));
      if (came) await standing();
      const s = surfaceRect();
      const whole = s.right - s.left > 100 && s.bottom - s.top > 100;
      const at = placement(edge, to);
      record(edge, `swap to ${to} released after ${hold} ms`, came && whole && at.ok, came && whole && at.ok ? undefined : { ...at, ...detail() });
      from = to;
    }
    // A second click on its tile: closed by the tile's toggle, not closed by the blur and opened again.
    const again = await clickOn("tile-b");
    const shut = await closed();
    record(edge, "second click on its tile closes it", shut, shut ? undefined : again());

    // Esc: a page back first, then closed. The keys go to the foreground window: the panel's.
    if (!(await openA(edge))) continue;
    panel.showPage("wifi");
    await sleep(500);
    const front = Number(user32.symbols.GetForegroundWindow()) === Number(popup.nativeHandle());
    record(edge, "panel has the keyboard", front);
    if (front) {
      await escape();
      const back = await until(() => panel.panelDepth() === 1 && panel.panelOpen("kit"), 800);
      record(edge, "Esc goes a page back", back);
      await sleep(400);
      await escape();
      record(edge, "Esc on the first page closes", await closed());
    } else panel.closePanel();
    await sleep(300);

    // Light dismiss: a click on another window, and on the dock's empty bar.
    if (!(await openA(edge))) continue;
    const o = center(windowRect(Number(outside.nativeHandle()) as never));
    await click(o.x, o.y);
    record(edge, "click on another window closes", await closed());
    await sleep(300);
    if (!(await openA(edge))) continue;
    const empty = await clickOn("dock-empty");
    const dismissed = await closed();
    record(edge, "click on the dock's empty bar closes", dismissed, dismissed ? undefined : empty());
    await sleep(300);
    // A press on its tile that clicks nothing (the other button, a drag off it) closes it: left open
    // without the focus, a click elsewhere would no longer close it.
    for (const [name, how] of [
      ["right click on its tile closes it", { right: true }],
      ["drag from its tile closes it", { drag: Math.round(60 * scale) }],
    ] as const) {
      if (!(await openA(edge))) continue;
      const pressed = await clickOn("tile-a", how);
      const shut = await closed();
      record(edge, name, shut, shut ? undefined : pressed());
      await sleep(300);
    }
    if (edge === "bottom") await apiChecks(edge);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(guard);
  user32.symbols.SetCursorPos(cursor.x, cursor.y);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed || process.exitCode ? 1 : 0);
