/**
 * Live check of the processor and disks panels on the real services (no demo data), and of the
 * tiles that open them with both values of each tile's On-click setting. A fake dock
 * (DockWindow.attach, floating on the top edge, away from WindowsBar's own dock) holds the CPU and
 * RAM, storage, Top CPU and Top RAM widgets; every click goes through SendInput.
 *
 * - CPU and memory against the performance counters over the same seconds; the six programs
 *   against the processes' counters.
 * - A program it starts (three processes of an exe it builds): its page, show in folder, Task
 *   Manager, the confirmation, End task. All three must go, and nothing else.
 * - The drives against Get-Volume / Get-PSDrive. Free space while a file is made and deleted in
 *   <out>. A drive's click and "Free up space".
 * - The processor panel's "Open on: also on hover" from the CPU and RAM tile.
 *
 * It closes again only the windows its clicks opened (Explorer, Settings, Task Manager). It waits
 * until the user has left the mouse and keyboard alone for 60 s before each click, and puts the
 * pointer back.
 *
 *   bun scripts/real-panels.tsx [--out <dir>] [--only cpu,top,end,taskmgr,disks,widgets,hover]
 *
 * A Task Manager it opens runs as administrator on an administrator's account, and then stays open:
 * no window of this process may close it.
 *
 * REAL, not behind scripts/no-effects.ts: it mounts widgets on a dock of its own over this machine's
 * services, clicks through SendInput, starts and ends programs and opens Explorer, Settings and Task
 * Manager. A script, never run by `bun test`; run it only when asked, with the machine left to it.
 */
import { closeSync, ftruncateSync, mkdirSync, openSync, rmSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { basename, dirname, join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "real-panels");
const only = arg("--only")?.split(",");
const part = (name: string) => !only || only.includes(name);
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp, Row, View, Window, store } = await import("@tarve/core");
const { configDir } = await import("../src/config");
if (!configDir.toLowerCase().startsWith(process.env.APPDATA.toLowerCase())) throw new Error(`config outside the sandbox: ${configDir}`);
const panel = await import("../src/menu/panel");
const { barTheme } = await import("../src/menu/popup");
const { DockWindow } = await import("../src/native/dock-window");
const { onShellEvent, startShellEvents } = await import("../src/native/shell-events");
const { processSnapshot } = await import("../src/native/hardware-perf");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { system } = await import("../src/services/system");
const { disks, processDetail, processInfo } = await import("../src/services/hardware-perf");
const { processorState } = await import("../src/panels/processor");
const options = await import("../src/panels/options");
const { launch } = await import("../src/services/windows");
const { ui } = await import("../src/theme");
await import("../src/widgets/builtin");
const { getWidget } = await import("../src/widgets/registry");
const { mountWidget, setWidgetApp } = await import("../src/widgets/host");
const input = await import("./real-input");
const { dlopen, FFIType, ptr } = await import("bun:ffi");

const user32 = dlopen("user32.dll", {
  FindWindowExW: { args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.ptr], returns: FFIType.u64 },
  IsWindowVisible: { args: [FFIType.u64], returns: FFIType.i32 },
  GetWindowTextW: { args: [FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  GetWindowThreadProcessId: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.u32 },
  PostMessageW: { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
  GetForegroundWindow: { args: [], returns: FFIType.u64 },
  WindowFromPoint: { args: [FFIType.u64], returns: FFIType.u64 },
  GetAncestor: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u64 },
}).symbols;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 3000) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (ok()) return true;
    await sleep(50);
  }
  return ok();
}

const results: { name: string; ok: boolean; detail?: unknown }[] = [];
function record(name: string, ok: boolean, detail?: unknown) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
}

/** A PowerShell script's output (UTF-8 BOM, so Windows PowerShell reads the counters' Portuguese names). */
async function powershell(script: string): Promise<string> {
  const file = join(out, `ps-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.ps1`);
  await Bun.write(file, `\ufeff$OutputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`);
  try {
    const child = Bun.spawn(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const [text, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    await child.exited;
    if (error.trim()) console.error("[powershell]", error.trim().slice(0, 400));
    return text;
  } finally {
    rmSync(file, { force: true });
  }
}
const json = <T,>(text: string): T[] =>
  text
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("{") || l.trim().startsWith("["))
    .flatMap((l) => JSON.parse(l) as T | T[]);

// ---------- windows other programs open ----------

const WM_CLOSE = 0x10;
function windowsOf(cls: string): number[] {
  const name = Buffer.from(`${cls}\0`, "utf16le");
  const found: number[] = [];
  for (let h = 0n; ; ) {
    h = user32.FindWindowExW(0n, h, ptr(name), null) as bigint;
    if (!h) return found;
    if (user32.IsWindowVisible(h)) found.push(Number(h));
  }
}
function titleOf(hwnd: number) {
  const buf = new Uint16Array(256);
  const len = user32.GetWindowTextW(BigInt(hwnd), ptr(buf), 256);
  return Buffer.from(buf.buffer, 0, len * 2).toString("utf16le");
}
function pidOf(hwnd: number) {
  const pid = new Uint32Array(1);
  user32.GetWindowThreadProcessId(BigInt(hwnd), ptr(pid));
  return pid[0]!;
}
/** A visible window of class `cls` that is not one of `before` (and passes `test`): its handle, or 0. */
async function newWindow(cls: string, before: number[], test: (hwnd: number) => boolean = () => true, ms = 10_000) {
  let found = 0;
  await until(() => (found = windowsOf(cls).find((h) => !before.includes(h) && test(h)) ?? 0) !== 0, ms);
  return found;
}
/** Closes a window this harness's click opened, and waits for it to go. */
async function closeWindow(hwnd: number) {
  const posted = user32.PostMessageW(BigInt(hwnd), WM_CLOSE, 0n, 0n) !== 0;
  return posted && (await until(() => !user32.IsWindowVisible(BigInt(hwnd)), 5000));
}
/** What an Explorer window shows: its folder and the items selected in it. */
async function explorerView(hwnd: number) {
  const text = await powershell(
    `$w = (New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.HWND -eq ${hwnd} } | Select-Object -First 1
if ($w) { @{ path = $w.Document.Folder.Self.Path; selected = @($w.Document.SelectedItems() | ForEach-Object { $_.Name }) } | ConvertTo-Json -Compress }`,
  );
  return json<{ path: string; selected: string[] }>(text)[0] ?? null;
}
/** The names UI Automation reads in a window (its page's headings and labels). */
async function namesIn(hwnd: number) {
  const text = await powershell(
    `Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$e = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]${hwnd})
$all = $e.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
@{ names = @($all | ForEach-Object { $_.Current.Name } | Where-Object { $_ } | Select-Object -First 200) } | ConvertTo-Json -Compress`,
  );
  return json<{ names: string[] }>(text)[0]?.names ?? [];
}

const TASK_MANAGER = "TaskManagerWindow";
const foreground = () => Number(user32.GetForegroundWindow());
/** A Task Manager raised to administrator is in front: Windows drops this process's SendInput and SetCursorPos (UIPI). */
const inputDropped = () => windowsOf(TASK_MANAGER).includes(foreground());
/** For a failure's detail: whether a panel is open, on which page, and the window in front. */
const state = () => ({ panelOpen: panel.panelOpen(), page: panel.panelPage(), front: titleOf(foreground()) || String(foreground()) });
/**
 * `act` opens Task Manager: its window came, or, as it runs once, the one already open came to the
 * front from behind. One it opened is closed again when it can be: raised to administrator (its
 * manifest asks it, and Windows grants it to an administrator's account without a prompt), no window
 * of this process may close it.
 */
async function opensTaskManager(name: string, act: () => Promise<void>) {
  const before = windowsOf(TASK_MANAGER);
  const frontBefore = before.includes(foreground());
  await act();
  if (before.length) {
    const front = !frontBefore && (await until(() => before.includes(foreground()), 15_000));
    record(name, front, { alreadyOpen: true, inFrontBefore: frontBefore, inFrontAfter: before.includes(foreground()) });
    return;
  }
  // Raised to administrator through the AppInfo service, it may take seconds on a busy machine.
  const hwnd = await newWindow(TASK_MANAGER, before, () => true, 30_000);
  const pid = hwnd ? pidOf(hwnd) : 0;
  const closed = hwnd ? await closeWindow(hwnd) : false;
  record(name, !!hwnd, { window: hwnd ? titleOf(hwnd) : null, pid, closedAgain: closed });
  if (hwnd && !closed) console.error(`Task Manager (pid ${pid}) could not be closed: it runs as administrator`);
}

const SETTINGS = "ApplicationFrameWindow";
const isSettings = (hwnd: number) => /configura|settings/i.test(titleOf(hwnd));
/** `act` opens Settings on Storage: its window came, on the storage page, and is closed again. */
async function opensStorageSettings(name: string, act: () => Promise<void>) {
  const before = windowsOf(SETTINGS).filter(isSettings);
  await act();
  const hwnd = await newWindow(SETTINGS, before, isSettings);
  if (!hwnd) {
    record(name, false, { window: null, settingsAlreadyOpen: before.length > 0 });
    return;
  }
  await sleep(1500);
  const names = await namesIn(hwnd);
  const storage = names.some((n) => /armazenamento|storage/i.test(n));
  const closed = await closeWindow(hwnd);
  record(name, storage, { window: titleOf(hwnd) || "Configurações", storagePage: storage, sample: names.filter((n) => /armazen|storage/i.test(n)).slice(0, 3), closedAgain: closed });
}

const EXPLORER = "CabinetWClass";
/** Every visible top-level window with its title. */
function titledWindows() {
  const found = new Map<number, string>();
  for (let h = 0n; ; ) {
    h = user32.FindWindowExW(0n, h, null, null) as bigint;
    if (!h) return found;
    if (user32.IsWindowVisible(h)) found.set(Number(h), titleOf(Number(h)));
  }
}
/**
 * `act` opens `folder`: an Explorer window on it (with `selected` chosen when given), closed again;
 * or the program the user set to open folders (Folder\shell\open, a file manager of their own), a
 * window of it, new or already open, now titled with the folder. One already open is left as it is.
 */
async function opensFolder(name: string, folder: string, selected: string | null, act: () => Promise<void>) {
  const before = windowsOf(EXPLORER);
  const titles = titledWindows();
  const frontBefore = foreground();
  // A file manager may title its window with the folder's name only.
  const leaf = (basename(folder.replace(/\\$/, "")) || folder).toLowerCase();
  const naming = (title: string) => title.toLowerCase().includes(leaf);
  await act();
  let other: { hwnd: number; title: string; isNew: boolean; cameForward?: boolean } | null = null;
  let hwnd = 0;
  await until(() => {
    hwnd = windowsOf(EXPLORER).find((h) => !before.includes(h)) ?? 0;
    for (const [h, title] of titledWindows()) if (!before.includes(h) && naming(title) && titles.get(h) !== title) other = { hwnd: h, title, isNew: !titles.has(h) };
    // Its window already on that folder: it comes to the front.
    const front = foreground();
    if (!other && front !== frontBefore && titles.has(front) && naming(titleOf(front))) other = { hwnd: front, title: titleOf(front), isNew: false, cameForward: true };
    return !!hwnd || !!other;
  }, 10_000);
  if (!hwnd) {
    const found = other as { hwnd: number; title: string; isNew: boolean; cameForward?: boolean } | null;
    const closed = found?.isNew ? await closeWindow(found.hwnd) : null;
    record(name, !!found, found ? { folderProgram: found.title, newWindow: found.isNew, cameForward: !!found.cameForward, closedAgain: closed, selectionUnchecked: !!selected } : { window: null, ...state() });
    return !!found;
  }
  // The selection comes a moment after the window.
  let view: Awaited<ReturnType<typeof explorerView>> = null;
  for (let i = 0; i < 6; i++) {
    await sleep(500);
    view = await explorerView(hwnd);
    if (view && (!selected || view.selected.includes(selected))) break;
  }
  const same = (a: string, b: string) => a.replace(/\\$/, "").toLowerCase() === b.replace(/\\$/, "").toLowerCase();
  const ok = !!view && same(view.path, folder) && (!selected || view.selected.includes(selected));
  const closed = await closeWindow(hwnd);
  record(name, ok, { explorer: view, closedAgain: closed });
  return ok;
}

// ---------- the fake dock ----------

const instance = (id: string, type: string) => ({ id, type, config: store({ ...getWidget(type)!.defaultConfig }) as Record<string, unknown> });
const tiles = {
  system: instance("w-system", "system"),
  storage: instance("w-storage", "hardware-storage"),
  topCpu: instance("w-topcpu", "hardware-top-cpu"),
  topRam: instance("w-topram", "hardware-top-ram"),
};
/** The node a tile's click opens its panel above: a tile with a tip is its HoverTip, Top CPU/RAM their box. */
const anchors = { system: "tip:w-system", storage: "tip:w-storage", topCpu: "panel:w-topcpu", topRam: "panel:w-topram" };

function Widget(props: { inst: (typeof tiles)[keyof typeof tiles] }) {
  const mounted = mountWidget(props.inst);
  if (!mounted) return null;
  const W = getWidget(props.inst.type)!.View;
  return <W state={mounted.state} ctx={mounted.ctx} preview={false} />;
}

let dock: ReturnType<typeof DockWindow.attach> | null = null;
let pending: [number, number] | null = null;
function FakeDock() {
  return (
    <Window title="Real panels dock" width={900} height={80} frameless chrome="none" resizable={false} skipTaskbar level="alwaysOnTop" theme={barTheme()}>
      <View
        onSize={({ borderBox }) => {
          if (dock) dock.setContentSize(borderBox.width, borderBox.height);
          else pending = [borderBox.width, borderBox.height];
        }}
        style={{ alignSelf: "start", padding: ui.dock.padding, radius: 18, background: ui.dock.background }}
      >
        <Row style={{ gap: 8, align: "center", height: ui.tile.height }}>
          <Widget inst={tiles.system} />
          <Widget inst={tiles.storage} />
          <Widget inst={tiles.topCpu} />
          <Widget inst={tiles.topRam} />
        </Row>
      </View>
    </Window>
  );
}

startShellEvents(() => {});
const app = createApp(FakeDock, { closeBehavior: "exit", pointerEvents: true, onError: ({ error, source }) => console.error(`[${source}]`, error) });
setWidgetApp(app);
await app.ready;
// Away from the bottom, where WindowsBar's own dock runs: no click of this harness lands on it.
taskbarPrefs.edge = "top";
dock = DockWindow.attach(app, { mode: "floating", align: "center", reserveSpace: false, hideNativeTaskbar: false, bottomMargin: 8, stripOverlap: 0, barHeight: 56, edge: "top" });
const first = pending as [number, number] | null;
if (first) dock.setContentSize(...first);
const popup = await panel.initPanels(app);
if (part("hover")) await (await import("../src/menu/hover-tip")).initHoverTip(app);

/** What happened since the last tile click, ms after it: the dock's presses, the focus, the panel window. */
let events: string[] = [];
let clickedAt = 0;
const note = (what: string) => events.push(`${Math.round(performance.now() - clickedAt)}:${what}`);
app.onEvent((e) => {
  if (e.type === "pointer" && (e.phase === "down" || e.phase === "up")) note(`dock ${e.phase}`);
});
app.onFocusChange((focused) => note(`dock ${focused ? "focus" : "blur"}`));
popup.onFocusChange((focused, change) => note(`panel ${focused ? "focus" : `blur→${change.to ?? "?"}`}`));
popup.onWindowChange(({ change }) => note(`panel ${change}`));
const windowAt = (p: { x: number; y: number }) => Number(user32.GetAncestor(user32.WindowFromPoint(BigInt(Math.round(p.x) >>> 0) | (BigInt(Math.round(p.y) >>> 0) << 32n)), 2));

const centre = (r: { x: number; y: number; width: number; height: number } | null, id: string) => {
  if (!r) throw new Error(`${id} is not laid out`);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
};
async function clickTile(which: keyof typeof anchors) {
  await input.userIdle();
  const p = centre(DockWindow.nodeScreenRect(anchors[which]), anchors[which]);
  events = [];
  clickedAt = performance.now();
  const under = windowAt(p);
  note(`before: front "${titleOf(foreground())}", under ${under === Number(app.nativeHandle()) ? "the dock" : `"${titleOf(under)}"`}`);
  await input.click(p.x, p.y);
}
async function clickPanel(id: string) {
  await input.userIdle();
  const p = centre(panel.panelNodeRect(id), id);
  await input.click(p.x, p.y);
}
/** Opens the processor panel from the CPU and RAM tile (On-click "panel"), as the user does. */
async function openProcessor() {
  if (panel.panelOpen("processor")) return true;
  if (panel.panelOpen()) await panel.closePanel();
  tiles.system.config.click = "panel";
  await sleep(100);
  await clickTile("system");
  const ok = await until(() => panel.panelOpen("processor"));
  if (!ok) console.log("processor panel did not open:", events.join(" | "));
  await sleep(600);
  return ok;
}

const pointer = input.cursor();
const guard = setTimeout(() => {
  console.error("real-panels: timed out");
  input.moveTo(pointer.x, pointer.y);
  process.exit(2);
}, 3_600_000);

/** Everything this harness started that must not outlive it. */
const cleanup: (() => void)[] = [];

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// ---------- CPU and memory ----------

async function cpuAndMemory() {
  const opened = await openProcessor();
  record("CPU & RAM tile, On-click panel: processor panel on CPU", opened && processorState.segment === "cpu", { open: panel.panelOpen("processor"), segment: processorState.segment });
  if (!opened) return;
  // Each systemPoller sample, as it lands (every 1.5 s).
  const ours: { t: number; cpu: number; ram: number; usedGb: number }[] = [];
  let seen = system.cpuHistory;
  const watch = setInterval(() => {
    if (system.cpuHistory === seen) return;
    seen = system.cpuHistory;
    ours.push({ t: Date.now(), cpu: system.cpu, ram: system.ram, usedGb: system.ramUsedGb });
  }, 50);
  const text = await powershell(
    `Get-Counter -Counter '\\Processador(_Total)\\% tempo de processador', '\\Informações do Processador(_Total)\\% de utilitário do processador', '\\Memória\\Bytes disponíveis' -SampleInterval 1 -MaxSamples 30 | ForEach-Object {
  $s = $_.CounterSamples
  @{ t = [DateTimeOffset]::new($_.Timestamp).ToUnixTimeMilliseconds()
     time = ($s | Where-Object { $_.Path -like '*tempo de processador' }).CookedValue
     utility = ($s | Where-Object { $_.Path -like '*utilit*' }).CookedValue
     available = ($s | Where-Object { $_.Path -like '*dispon*' }).CookedValue } | ConvertTo-Json -Compress
}`,
  );
  clearInterval(watch);
  const counters = json<{ t: number; time: number; utility: number; available: number }>(text);
  if (counters.length < 10) return record("CPU and memory against the counters", false, { counters: counters.length, text: text.slice(0, 300) });
  const from = counters[0]!.t - 1000;
  const to = counters.at(-1)!.t;
  // Our samples cover the 1.5 s before each: those wholly inside the counters' seconds.
  const inside = ours.filter((s) => s.t - 1500 >= from && s.t <= to);
  const total = totalmem();
  const cpu = { panel: round(mean(inside.map((s) => s.cpu))), processorTime: round(mean(counters.map((c) => c.time))), utility: round(mean(counters.map((c) => Math.min(100, c.utility)))) };
  const memory = {
    panelPct: round(mean(inside.map((s) => s.ram))),
    countersPct: round(mean(counters.map((c) => ((total - c.available) / total) * 100))),
    panelUsedGb: round(mean(inside.map((s) => s.usedGb)), 2),
    countersUsedGb: round(mean(counters.map((c) => (total - c.available) / 1024 ** 3)), 2),
  };
  record("CPU % against % Processor Time, same 30 s", Math.abs(cpu.panel - cpu.processorTime) <= 3, { samples: inside.length, ...cpu });
  record("Memory against Available Bytes, same 30 s", Math.abs(memory.panelPct - memory.countersPct) <= 1.5 && Math.abs(memory.panelUsedGb - memory.countersUsedGb) <= 0.4, memory);
}

// ---------- the six programs ----------

type Counted = { name: string; cpu: number; ram: number; count: number };
/** The processes' counters over 2 s, grouped by image as Task Manager groups them. */
async function processCounters(): Promise<Counted[]> {
  const text = await powershell(
    // A process that exits during the sample leaves an invalid one: the others stand.
    `(Get-Counter -Counter '\\Processo(*)\\% tempo de processador', '\\Processo(*)\\Conjunto de trabalho - particular' -SampleInterval 2 -MaxSamples 1 -ErrorAction SilentlyContinue).CounterSamples | ForEach-Object { @{ path = $_.Path; instance = $_.InstanceName; value = $_.CookedValue } } | ConvertTo-Json -Compress`,
  );
  const rows = json<{ path: string; instance: string; value: number }>(text);
  const groups = new Map<string, Counted>();
  for (const r of rows) {
    const name = r.instance.replace(/#\d+$/, "");
    if (["_total", "idle", "memory compression"].includes(name.toLowerCase())) continue;
    const g = groups.get(name.toLowerCase()) ?? { name, cpu: 0, ram: 0, count: 0 };
    if (/particular/i.test(r.path)) {
      g.ram += r.value;
      g.count++;
    } else g.cpu += r.value / cpus().length;
    groups.set(name.toLowerCase(), g);
  }
  return [...groups.values()];
}

async function topSix() {
  if (!(await openProcessor())) return record("Top six: panel open", false);
  const countersRun = processCounters();
  const counted = await countersRun;
  const ram = processDetail.topRam.map((p) => ({ name: p.name, mb: Math.round(p.value / 2 ** 20), count: p.count }));
  const cpu = processDetail.topCpu.map((p) => ({ name: p.name, pct: round(p.value), count: p.count }));
  const byRam = [...counted].sort((a, b) => b.ram - a.ram).slice(0, 6);
  const byCpu = [...counted].sort((a, b) => b.cpu - a.cpu).slice(0, 6);
  const lower = (s: string) => s.toLowerCase();
  const ramShared = ram.filter((p) => byRam.some((c) => lower(c.name) === lower(p.name))).length;
  // Each of ours against the counters' figure for that program.
  const ramOff = ram.map((p) => {
    const c = counted.find((g) => lower(g.name) === lower(p.name));
    return c ? Math.abs(p.mb - c.ram / 2 ** 20) / Math.max(1, c.ram / 2 ** 20) : 1;
  });
  record("Top six by memory against private working set counters", ram.length === 6 && ramShared >= 5 && Math.max(...ramOff.slice(0, 3)) <= 0.1, {
    panel: ram.map((p) => `${p.name} ${p.mb} MB ×${p.count}`),
    counters: byRam.map((c) => `${c.name} ${Math.round(c.ram / 2 ** 20)} MB ×${c.count}`),
  });
  const cpuShared = cpu.filter((p) => byCpu.some((c) => lower(c.name) === lower(p.name))).length;
  record("Top six by CPU against % Processor Time counters", cpu.length === 6 && cpuShared >= 3, {
    shared: cpuShared,
    panel: cpu.map((p) => `${p.name} ${p.pct}%`),
    counters: byCpu.map((c) => `${c.name} ${round(c.cpu)}%`),
  });
  const rows = processDetail.topCpu.filter((p) => panel.panelNodeRect(`pp-row-${p.name}`)).length;
  record("Panel shows a row for each of the six (CPU)", rows === processDetail.topCpu.length, { rows });
  await clickPanel("pp-seg-memory");
  const memory = await until(() => processorState.segment === "memory");
  await sleep(500);
  const memoryRows = processDetail.topRam.filter((p) => panel.panelNodeRect(`pp-row-${p.name}`)).length;
  record("Memory segment: six rows by memory", memory && memoryRows === processDetail.topRam.length, { segment: processorState.segment, rows: memoryRows });
  await clickPanel("pp-seg-cpu");
  await until(() => processorState.segment === "cpu");
}

// ---------- a program of ours: its page, folder, Task Manager, End task ----------

/**
 * Builds an exe that starts two more of itself and keeps a core busy in each (all three gone by
 * themselves after 10 min), at normal priority: one below normal, inherited from a shell that runs
 * so, gets no time on a busy machine and never reaches the top six.
 */
async function buildBusyProgram() {
  const name = `wbend${Math.random().toString(16).slice(2, 8)}`;
  const exe = join(out, `${name}.exe`);
  const source = `using System; using System.Diagnostics;
public static class Busy { public static void Main(string[] args) {
  var self = Process.GetCurrentProcess(); self.PriorityClass = ProcessPriorityClass.Normal;
  if (args.Length == 0) for (int i = 0; i < 2; i++) { var s = new ProcessStartInfo(self.MainModule.FileName, "child"); s.UseShellExecute = false; s.CreateNoWindow = true; Process.Start(s); }
  var end = DateTime.UtcNow.AddMinutes(10); while (DateTime.UtcNow < end) { }
} }`;
  await powershell(`Add-Type -TypeDefinition @'\n${source}\n'@ -OutputAssembly '${exe}' -OutputType ConsoleApplication`);
  return { name, exe };
}

const ofImage = (image: string) => processSnapshot().filter((p) => p.name.toLowerCase() === image.toLowerCase());

/** Opens the processor panel and the page of program `name` from its row. */
async function openPage(name: string) {
  if (!(await openProcessor())) return false;
  if (!panel.panelNodeRect(`pp-row-${name}`)) {
    await until(() => !!panel.panelNodeRect(`pp-row-${name}`), 6000);
    if (!panel.panelNodeRect(`pp-row-${name}`)) return false;
  }
  await clickPanel(`pp-row-${name}`);
  return until(() => panel.panelPage() === "process" && processorState.selected === name);
}

async function program() {
  const { name, exe } = await buildBusyProgram();
  const image = `${name}.exe`;
  const parent = Bun.spawn([exe], { stdout: "ignore", stderr: "ignore", windowsHide: true });
  cleanup.push(() => {
    for (const p of ofImage(image)) process.kill(p.pid);
  });
  const started = await until(() => ofImage(image).length === 3, 10_000);
  if (!started) return record("Own program started (3 processes)", false, { running: ofImage(image).length, parent: parent.pid });
  await openProcessor();
  const listed = await until(() => processDetail.topCpu.some((p) => p.name === name), 12_000);
  record("Own program in the top six by CPU", listed, { top: processDetail.topCpu.map((p) => `${p.name} ${round(p.value)}%`) });
  if (!listed) return;

  // Its page: the processes, the path.
  const page = await openPage(name);
  const info = processInfo(name);
  record("Row opens the program's page", page && info.count === 3 && info.path.toLowerCase() === exe.toLowerCase(), { page: panel.panelPage(), count: info.count, path: info.path, cpu: round(info.cpu), ramMb: Math.round(info.ram / 2 ** 20) });

  // Show in folder: Explorer on <out>, the exe selected.
  if (page) await opensFolder("Open file location: its folder, exe selected", dirname(exe), basename(exe), () => clickPanel("pp-folder"));
  await sleep(500);

  // The confirmation: Cancel ends nothing and goes back; End task ends all three, nothing else.
  if (!(await openPage(name))) return record("Program page before End task", false);
  await clickPanel("pp-end");
  const confirm = await until(() => panel.panelPage() === "confirm");
  record("End task opens the confirmation page", confirm, { page: panel.panelPage(), depth: panel.panelDepth(), count: processInfo(name).count });
  if (!confirm) return;
  await sleep(400);
  await clickPanel("pp-cancel");
  const back = await until(() => panel.panelPage() === "process");
  await sleep(300);
  record("Cancel goes back, ends nothing", back && ofImage(image).length === 3, { page: panel.panelPage(), running: ofImage(image).length });
  await sleep(300);
  await clickPanel("pp-end");
  if (!(await until(() => panel.panelPage() === "confirm"))) return record("End task opens the confirmation page again", false);
  await sleep(400);
  const ours = new Set(ofImage(image).map((p) => `${p.pid}:${p.created}`));
  const before = processSnapshot();
  const t0 = performance.now();
  await clickPanel("pp-confirm");
  const gone = await until(() => ofImage(image).length === 0, 3000);
  const ms = Math.round(performance.now() - t0);
  await sleep(1000);
  const after = new Set(processSnapshot().map((p) => `${p.pid}:${p.created}`));
  // What else went meanwhile: the consoles of ours go with them; anything else exited by itself or was ended.
  const others = before.filter((p) => !ours.has(`${p.pid}:${p.created}`) && !after.has(`${p.pid}:${p.created}`)).map((p) => p.name);
  record("End task ends all three processes", gone, { ms, running: ofImage(image).length, notice: processorState.notice || null });
  record("Nothing else ended (only its consoles went)", others.every((n) => n.toLowerCase() === "conhost.exe") && others.length <= 3, { othersGone: others });
  record("After End task: back on the main page", panel.panelPage() === "main" && panel.panelDepth() === 1, { page: panel.panelPage(), depth: panel.panelDepth() });
}

// ---------- disks ----------

type Volume = { letter: string; type: string; label: string; free: number; total: number };
async function systemDrives() {
  const text = await powershell(
    `Get-Volume | Where-Object { $_.DriveLetter } | ForEach-Object { @{ letter = "$($_.DriveLetter):"; type = "$($_.DriveType)"; label = $_.FileSystemLabel; free = $_.SizeRemaining; total = $_.Size } | ConvertTo-Json -Compress }
Get-PSDrive -PSProvider FileSystem | Where-Object { $_.DisplayRoot -like '\\\\*' } | ForEach-Object { @{ letter = "$($_.Name):"; type = 'Network'; label = ''; free = $_.Free; total = $_.Free + $_.Used } | ConvertTo-Json -Compress }`,
  );
  return json<Volume>(text);
}
const driveOf = (letter: string) => disks.list.find((d) => d.letter === letter);

async function openDisks() {
  if (panel.panelOpen("disks")) return true;
  if (panel.panelOpen()) await panel.closePanel();
  tiles.storage.config.click = "panel";
  await sleep(100);
  await clickTile("storage");
  const ok = await until(() => panel.panelOpen("disks"));
  if (!ok) console.log("disks panel did not open:", events.join(" | "));
  await until(() => disks.list.every((d) => d.state !== "reading"), 6000);
  await sleep(400);
  return ok;
}

async function disksPart() {
  const opened = await openDisks();
  record("Storage tile, On-click panel: disks panel", opened, { open: panel.panelOpen("disks") });
  if (!opened) return;
  const volumes = await systemDrives();
  // Optical and RAM drives are left out by design (driveRoots).
  const expected = volumes.filter((v) => ["Fixed", "Removable", "Network"].includes(v.type));
  const MB = 2 ** 20;
  const rows = expected.map((v) => {
    const d = driveOf(v.letter);
    return { letter: v.letter, row: !!panel.panelNodeRect(`pd-${v.letter[0]}`), kind: d?.kind, label: d?.label, freeDiffMb: d ? Math.round((d.free - v.free) / MB) : null, totalSame: d?.total === v.total, labelSame: (d?.label ?? "") === (v.label ?? "") };
  });
  const extra = disks.list.filter((d) => !expected.some((v) => v.letter === d.letter)).map((d) => d.letter);
  const ok = rows.every((r) => r.row && r.totalSame && r.labelSame && Math.abs(r.freeDiffMb ?? Infinity) <= 64) && !extra.length;
  record("Every drive against Get-Volume / Get-PSDrive", ok, { rows, extra, psdrive: volumes.map((v) => `${v.letter} ${v.type}`) });

  // Free space while a file is made and deleted where this harness writes (its drive).
  const letter = out.slice(0, 2).toUpperCase();
  const file = join(out, "space-probe.bin");
  const size = 2 ** 30;
  let events = 0;
  const off = onShellEvent((e) => e.type === "freeSpace" && events++);
  const freeNow = () => driveOf(letter)?.free ?? NaN;
  const actual = async () => (await systemDrives()).find((v) => v.letter === letter)?.free ?? NaN;
  const start = freeNow();
  const fd = openSync(file, "w");
  cleanup.push(() => rmSync(file, { force: true }));
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
  const followedMade = await until(() => start - freeNow() > size * 0.9, 6000);
  const afterMade = { panelDropMb: Math.round((start - freeNow()) / MB), volumeDropMb: Math.round((start - (await actual())) / MB), freeSpaceEvents: events };
  record(`Free space follows a 1 GiB file made in ${letter} (panel open)`, followedMade, afterMade);
  const mid = freeNow();
  rmSync(file, { force: true });
  const followedDeleted = await until(() => freeNow() - mid > size * 0.9, 6000);
  record(`Free space follows the file deleted (panel open)`, followedDeleted, { panelRiseMb: Math.round((freeNow() - mid) / MB), volumeNowVsStartMb: Math.round(((await actual()) - start) / MB), freeSpaceEvents: events });
  off();

  // A drive's click opens it; "Free up space" opens Storage settings.
  // One no window shows yet: a folder program already on it would show no change.
  const shown = [...titledWindows().values()].map((t) => t.toLowerCase());
  const drive = expected.find((v) => v.type === "Fixed" && !shown.some((t) => t.includes(`${v.letter.toLowerCase()}\\`))) ?? expected[0]!;
  const row = `pd-${drive.letter[0]}`;
  const opens = await opensFolder(`Drive click opens ${drive.letter}`, `${drive.letter}\\`, null, async () => {
    console.log("before the drive click:", JSON.stringify({ disksPanel: panel.panelOpen("disks"), row: panel.panelNodeRect(row), ...state() }));
    await clickPanel(row);
  });
  // Told apart: the click that never came to the row, or the drive's opening.
  if (!opens) await opensFolder(`launch("${drive.letter}\\") itself, no click`, `${drive.letter}\\`, null, async () => launch(`${drive.letter}\\`));
  await sleep(500);
  if (await openDisks()) await opensStorageSettings("Free up space: Settings on Storage", () => clickPanel("pd-free"));
}

// ---------- the tiles' other On-click value ----------

async function widgetSettings() {
  if (panel.panelOpen()) await panel.closePanel();
  await opensStorageSettings("Storage tile, On-click Storage settings", async () => {
    tiles.storage.config.click = "storageSense";
    await sleep(150);
    await clickTile("storage");
    await sleep(300);
    if (panel.panelOpen()) record("Storage tile, On-click Storage settings: no panel", false);
  });
  await sleep(500);
  for (const [which, segment, label] of [
    ["topCpu", "cpu", "Top CPU"],
    ["topRam", "memory", "Top RAM"],
  ] as const) {
    tiles[which].config.click = "panel";
    await sleep(150);
    await clickTile(which);
    const open = await until(() => panel.panelOpen("processor"));
    await sleep(500);
    record(`${label} tile, On-click panel: processor panel on ${segment}`, open && processorState.segment === segment, { open, segment: processorState.segment, ...state() });
    await panel.closePanel();
    await sleep(300);
  }
}

// ---------- open on hover ----------

/** The pointer moved to `to` in steps, as a hand moves it. */
async function glide(to: { x: number; y: number }, ms = 200) {
  const from = input.cursor();
  const steps = Math.max(1, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    input.moveTo(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await sleep(16);
  }
}
const tipShown = () => [...titledWindows()].some(([h, title]) => title === "WindowsBar Tip" && pidOf(h) === process.pid);

/**
 * The processor panel's "Open on" from the CPU and RAM tile (On-click panel). On click, a rest on
 * the tile opens nothing. Also on hover, a rest opens it without taking the keyboard and puts the
 * tip away; it stays while the pointer goes onto it and goes once the pointer left both; a click on
 * the tile or in the panel pins it.
 */
async function hoverPart() {
  if (panel.panelOpen()) await panel.closePanel();
  tiles.system.config.click = "panel";
  const openOn = (value: "click" | "hover") => options.updateLook((look) => options.setLook(look, "openOn", value));
  const tile = () => centre(DockWindow.nodeScreenRect(anchors.system), anchors.system);
  const away = () => ({ x: tile().x + 700, y: tile().y + 250 });
  const panelHwnd = Number(popup.nativeHandle());
  const restOnTile = async () => {
    await input.userIdle();
    input.moveTo(away().x, away().y);
    await sleep(700);
    await glide(tile());
    return foreground();
  };
  const opens = () => until(() => panel.panelOpen("processor"), 3000);

  openOn("click");
  await sleep(200);
  await restOnTile();
  await sleep(1200);
  const under = windowAt(tile()) === Number(app.nativeHandle()) ? "the dock" : titleOf(windowAt(tile()));
  record("Open on click: a rest on the tile opens no panel (its tip shows)", !panel.panelOpen() && tipShown(), { panelOpen: panel.panelOpen(), tip: tipShown(), under });

  openOn("hover");
  await sleep(200);
  try {
    events = [];
    clickedAt = performance.now();
    const front = await restOnTile();
    let t0 = performance.now();
    if (await opens()) {
      const ms = Math.round(performance.now() - t0);
      await sleep(300);
      record("Open on hover: a rest opens it, the keyboard stays, the tip goes", ms >= 300 && foreground() === front && foreground() !== panelHwnd && !tipShown(), { ms, front: titleOf(foreground()), tip: tipShown() });
      // A segment of the CPU / memory switch (Segmented names its segments, not itself).
      const seg = panel.panelNodeRect("pp-seg-cpu");
      record("Opened on hover, it shows its first page", !!seg, { ...state(), frame: panel.panelNodeRect("pn-frame"), events });
      if (seg) {
        await glide(centre(seg, "pp-seg-cpu"), 250);
        await sleep(900);
        record("Stays while the pointer goes from the tile onto the panel", panel.panelOpen("processor") && foreground() !== panelHwnd, state());
        t0 = performance.now();
        await glide(away(), 120);
        const closed = await until(() => !panel.panelOpen(), 2000);
        record("Goes shortly after the pointer left the tile and the panel", closed, { ms: Math.round(performance.now() - t0) });
      }
    } else record("Open on hover: a rest opens it", false, { events });
    await sleep(600);

    // As soon as it opens, the pointer goes straight across it, away from the bar, and off its far side.
    await restOnTile();
    if (await opens()) {
      const box = panel.panelNodeRect("pn-frame");
      if (box) {
        const x = tile().x;
        await glide({ x, y: box.y + box.height / 2 }, 60);
        await glide({ x, y: box.y + box.height + 120 }, 60);
        t0 = performance.now();
        const closed = await until(() => !panel.panelOpen(), 2000);
        record("Crossed at once and left by its far side, it goes", closed, { ms: Math.round(performance.now() - t0), ...state() });
      } else record("Crossed at once and left by its far side, it goes", false, { frame: null, ...state() });
      if (panel.panelOpen()) await panel.closePanel();
    } else record("Crossed at once and left by its far side, it goes", false, { opened: false, events });
    await sleep(600);

    // A fast exit: one jump, no move between, from the tile or from the panel onto another window or off
    // the screen's edge (the tile: past the bar's own edge; the panel: the side ones, the user's bar at the bottom left alone).
    const exits = [
      ["the tile", "another window", () => away()],
      ["the tile", "the screen's edge", () => ({ x: tile().x, y: -100_000 })],
      ["the tile", "the screen's side", () => ({ x: -100_000, y: tile().y })],
      ["the panel", "another window", () => away()],
      ["the panel", "the screen's side", () => ({ x: 100_000, y: tile().y + 200 })],
    ] as const;
    for (let round = 1; round <= 3; round++)
      for (const [from, to, target] of exits) {
        const name = `Left at one jump from ${from} onto ${to}, it goes (${round})`;
        await restOnTile();
        if (!(await opens())) {
          record(name, false, { opened: false, events });
          continue;
        }
        if (from === "the panel") {
          await glide(centre(panel.panelNodeRect("pp-seg-cpu"), "pp-seg-cpu"), 200);
          await sleep(400);
        }
        const p = target();
        input.moveTo(p.x, p.y);
        const landed = input.cursor();
        t0 = performance.now();
        const closed = await until(() => !panel.panelOpen(), 2000);
        record(name, closed, { ms: Math.round(performance.now() - t0), at: landed, under: windowAt(landed) === Number(app.nativeHandle()) ? "the dock" : titleOf(windowAt(landed)) || String(windowAt(landed)), ...state() });
        if (panel.panelOpen()) await panel.closePanel();
        await sleep(600);
      }

    for (const [what, at] of [
      ["on the tile", () => tile()],
      ["in the panel", () => centre(panel.panelNodeRect("pp-seg-cpu"), "pp-seg-cpu")],
    ] as const) {
      await restOnTile();
      if (!(await opens())) {
        record(`A click ${what} pins it`, false, { opened: false });
        continue;
      }
      await sleep(200);
      const p = at();
      await glide(p, 200);
      await input.click(p.x, p.y);
      await sleep(500);
      await glide(away(), 120);
      await sleep(1200);
      record(`A click ${what} pins it: it takes the keyboard and stays`, panel.panelOpen("processor") && foreground() === panelHwnd, state());
      if (panel.panelOpen()) await panel.closePanel();
      await sleep(600);
    }
  } finally {
    openOn("click");
  }
}

/**
 * The clicks that open Task Manager, last: one that came forward runs as administrator, and while it
 * is in front Windows drops this process's injected input (UIPI), so each after the first is skipped then.
 */
async function taskManagerChecks() {
  /** The fake dock takes the foreground: a Task Manager left open is then behind, and must come forward. */
  const dockInFront = async () => {
    await input.userIdle();
    app.activate();
    await until(() => foreground() === Number(app.nativeHandle()), 1500);
  };
  const checks: [string, () => Promise<void>][] = [
    ["Main page: Task Manager button", async () => void ((await openProcessor()) && (await clickPanel("pp-taskmgr")))],
    ...([
      ["system", "CPU & RAM"],
      ["topCpu", "Top CPU"],
      ["topRam", "Top RAM"],
    ] as const).map(([which, label]): [string, () => Promise<void>] => [
      `${label} tile, On-click Task Manager`,
      async () => {
        if (panel.panelOpen()) await panel.closePanel();
        tiles[which].config.click = "taskManager";
        await sleep(150);
        await dockInFront();
        await clickTile(which);
        await sleep(300);
        if (panel.panelOpen()) record(`${label} tile, On-click Task Manager: no panel`, false);
      },
    ]),
  ];
  for (const [name, act] of checks) {
    if (inputDropped()) {
      console.log(`SKIP ${name}: Task Manager, as administrator, is in front and drops this process's input`);
      continue;
    }
    await opensTaskManager(name, act);
    await sleep(500);
  }
}

try {
  await until(() => !!DockWindow.nodeScreenRect(anchors.topRam), 5000);
  await sleep(1500);
  if (inputDropped()) throw new Error("Task Manager, as administrator, is in front: Windows drops this process's input (UIPI) until it is closed or put behind");
  if (part("cpu")) await cpuAndMemory();
  if (part("top")) await topSix();
  if (part("end")) await program();
  if (part("disks")) {
    if (panel.panelOpen()) await panel.closePanel();
    await disksPart();
  }
  if (part("widgets")) await widgetSettings();
  if (part("hover")) await hoverPart();
  if (part("taskmgr")) await taskManagerChecks();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  clearTimeout(guard);
  for (const fn of cleanup) {
    try {
      fn();
    } catch {}
  }
  input.moveTo(pointer.x, pointer.y);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed || process.exitCode ? 1 : 0);
