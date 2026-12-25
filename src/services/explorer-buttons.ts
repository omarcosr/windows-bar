import { store } from "@tarve/core";
import { programs } from "./shell-worker";
import { readExplorerButtons, taskbarContent, watchExplorerButtons, type ExplorerButton } from "../native/taskbar-buttons";
import { onShellEvent } from "../native/shell-events";
import { dockCovered, onDockCoveredChange } from "./poller";
import { identityHere } from "../native/shell-here";

/**
 * Badges and progress as Explorer shows them on its own taskbar buttons (native/taskbar-buttons.ts).
 * Apps started before the dock talk to Explorer only, so this is what lets their counts and
 * progress show up on the dock too.
 */

export interface ButtonState {
  /** Count from the overlay description ("1 Unread Notification" -> "1"), "" for a plain dot, undefined without a badge. */
  badge?: string;
  /** 0..1 while the app reports progress. */
  progress?: number;
}

/** Only the buttons Explorer shows something on (overlay or progress). */
export const explorerButtons = store({ list: [] as ExplorerButton[] });

/**
 * Explorer's UIA events (a button's HelpText changed, buttons added or removed) trigger a read of
 * the buttons: one cross-process UIA search, on taskbar-buttons.ts's UIA thread. A burst of events
 * (a progress bar moving, a window opening) is one read, never closer than GAP to the last one, so
 * Explorer answers at most one search a second. Nothing is read while the dock cannot be seen
 * (covered, locked, screen off): the change waits until it can.
 */
const GAP = 1000;
const SETTLE = 250;
let timer: ReturnType<typeof setTimeout> | undefined;
let users = 0;
let lastRead = 0;
/** Reads in flight: one may have taken the buttons before a HelpText event that arrives meanwhile. */
let reading = 0;
let stopWatch: (() => void) | null = null;
/** The island the buttons are watched on; null while they are not. */
let watched: number | null = null;
/** Bumped by each watch() and the last release: a watch that resolves after it is stopped. */
let watchId = 0;
let offShell: (() => void) | undefined;

/** A change that came while the dock could not be seen; read when it can again. */
let waiting = false;
onDockCoveredChange(() => {
  if (dockCovered() || !waiting || !users) return;
  waiting = false;
  clearTimeout(timer);
  timer = undefined;
  void read();
});

/** One button's HelpText changed (the event carries the button and its new text): no search needed. */
function helpChanged(button: ExplorerButton) {
  if (!users) return;
  if (reading) changed();
  const list = explorerButtons.list;
  const index = list.findIndex((b) => b.appId === button.appId);
  const shown = !!button.help.trim();
  if (index >= 0 && shown && list[index]!.help === button.help) return;
  if (index < 0 && !shown) return;
  if (process.env.TRAY_DEBUG) console.log("[explorer-buttons] help", JSON.stringify(button));
  explorerButtons.list = shown ? (index >= 0 ? list.map((b, i) => (i === index ? button : b)) : [...list, button]) : list.filter((_, i) => i !== index);
}

/** Explorer changed a button: read once the burst settles. */
function changed() {
  if (!users || waiting || timer) return;
  timer = setTimeout(read, Math.max(SETTLE, GAP - (Date.now() - lastRead)));
}

async function read() {
  timer = undefined;
  if (dockCovered()) {
    waiting = true;
    return;
  }
  lastRead = Date.now();
  reading++;
  try {
    const buttons = await readExplorerButtons();
    if (!users || !buttons) return;
    const list = buttons.filter((b) => b.help.trim());
    if (JSON.stringify(list) !== JSON.stringify(explorerButtons.list)) {
      if (process.env.TRAY_DEBUG) console.log("[explorer-buttons]", buttons.length, JSON.stringify(list));
      explorerButtons.list = list;
    }
  } catch (error) {
    console.error("[explorer-buttons]", error);
  } finally {
    reading--;
  }
}

/** Subscribes to Explorer's taskbar buttons on the island they are in now, and reads them once. */
async function watch() {
  const id = ++watchId;
  stopWatch?.();
  stopWatch = null;
  watched = null;
  const root = taskbarContent();
  let stop: (() => void) | null = null;
  try {
    stop = await watchExplorerButtons(changed, helpChanged, root);
  } catch (error) {
    console.error("[explorer-buttons]", error);
  }
  if (id !== watchId) {
    stop?.();
    return;
  }
  stopWatch = stop;
  watched = stop ? root : null;
  clearTimeout(timer);
  timer = undefined;
  waiting = false;
  void read();
}

/** Starts reading Explorer's buttons; returns the release function. */
export function acquireExplorerButtons(): () => void {
  if (users++ === 0) {
    offShell = onShellEvent((event) => {
      // A restarted Explorer announces TaskbarCreated before its XAML taskbar is up: the buttons are
      // watched once that island is made (or made anew).
      if (event.type === "explorerRestarted" || (event.type === "xamlIslandCreated" && taskbarContent() !== watched)) void watch();
    });
    void watch();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--users === 0) {
      watchId++;
      clearTimeout(timer);
      timer = undefined;
      offShell?.();
      offShell = undefined;
      stopWatch?.();
      stopWatch = null;
      watched = null;
    }
  };
}

// "Operação 29.999695 porcentagem concluída", "Operation 30 percent complete", "30%".
const PROGRESS = /[^\d,;.]*?(\d+(?:[.,]\d+)?)\s*(?:%|porcent\w*|percent\w*|pour\s*cent\w*|prozent\w*)[^,;]*/i;

let attentionText: string | undefined;

/**
 * The HelpText Explorer puts on a flashing button ("Atenção solicitada"), in the display language,
 * from the taskbar's own resources: the attention state the dock already marks (desktop.flashing),
 * not a badge. "" when the resource cannot be read.
 */
function requestingAttention() {
  if (attentionText === undefined) {
    const text = identityHere().indirect(
      `@{${process.env.SystemRoot ?? "C:\\Windows"}\\SystemApps\\MicrosoftWindows.Client.Core_cw5n1h2txyewy\\resources.pri?ms-resource://MicrosoftWindows.Client.Core/Taskbar/Resources/RequestingAttentionText}`,
    );
    attentionText = text.startsWith("@") ? "" : text;
  }
  return attentionText;
}

export function parse(help: string): ButtonState {
  const state: ButtonState = {};
  const attention = requestingAttention();
  if (attention) help = help.replace(attention, "");
  const progress = PROGRESS.exec(help);
  if (progress) state.progress = Math.min(1, Math.max(0, Number(progress[1]!.replace(",", ".")) / 100));
  const rest = (progress ? help.replace(progress[0], "") : help).replace(/^[\s,;.]+|[\s,;.]+$/g, "");
  if (rest) {
    const count = /\d+/.exec(rest)?.[0];
    const n = count ? Number(count) : -1;
    // "0 Unread Notifications": the app keeps a description at zero, Windows shows no count then.
    if (n !== 0) state.badge = n > 99 ? "99+" : n > 0 ? String(n) : "";
  }
  return state;
}

/**
 * Does Explorer's button `b` belong to the app at `exe` (a path, or shell:AppsFolder\<AUMID>)?
 * The button carries the app's AppUserModelID; the shell resolves it to its program, off the dock's
 * thread: no match until it is read, and a render that asked renders again then.
 */
function matches(exe: string, b: ExplorerButton) {
  const path = exe.toLowerCase();
  if (path.startsWith("shell:appsfolder\\")) return b.appId.toLowerCase() === path.slice("shell:appsfolder\\".length);
  const program = programs.get(b.appId) ?? "";
  if (program === path) return true;
  // File Explorer's ID resolves to its shell folder, not to explorer.exe.
  if (b.appId.toLowerCase() === "microsoft.windows.explorer") return /\\windows\\explorer\.exe$/.test(path);
  // Squirrel-installed apps (GitHub Desktop, Discord): the Start entry starts a launcher of the
  // same name one folder up, which runs the versioned copy ("…\\app-3.6.11\\GitHubDesktop.exe").
  const slash = program.lastIndexOf("\\");
  return slash > 0 && path.startsWith(program.slice(0, slash + 1)) && path.endsWith(program.slice(slash));
}

/** What Explorer shows on the app's button, or undefined when it shows nothing. */
export function explorerStateFor(exe: string): ButtonState | undefined {
  const button = explorerButtons.list.find((b) => matches(exe, b));
  return button ? parse(button.help) : undefined;
}


/**
 * The order of Explorer's own taskbar buttons (pinned and running, as the user arranged them), as
 * a rank for an app at `exe`: the dock places the apps open at start the same way. Infinity for
 * an app without a button; null when Explorer's buttons cannot be read. One UIA read, on the UIA thread.
 */
export async function explorerButtonRank(): Promise<((exe: string) => number) | null> {
  let buttons: ExplorerButton[] | null = null;
  try {
    buttons = await readExplorerButtons();
  } catch (error) {
    console.error("[explorer-buttons]", error);
  }
  if (!buttons?.length) return null;
  const found = buttons;
  await Promise.all(found.map((b) => programs.wait(b.appId)));
  return (exe) => {
    const index = found.findIndex((b) => matches(exe, b));
    return index < 0 ? Infinity : index;
  };
}
