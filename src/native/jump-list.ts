import type { ImageRgbaSource } from "@tarve/core";
import { jumpJob, type JumpJob } from "../services/shell-worker";
import { dlopen } from "./ffi";
import type { JumpListData, JumpRow, JumpSection, JumpTarget } from "./shell-core";

/**
 * Apps' jump lists for the dock's menus, read, opened and pinned off the dock's thread by
 * shell-core.ts jumpLists in the shell worker (services/shell-worker.ts), or on this thread when no
 * worker runs: a first list took up to ~130 ms here. A list's shell objects stay on the thread that
 * read it, under the number it is asked with, until the list is released.
 */

const user32 = dlopen("user32.dll", {
  AllowSetForegroundWindow: { args: ["u32"], returns: "i32" },
});
const ASFW_ANY = 0xffffffff;

export interface JumpItem {
  label: string;
  /** What the shell draws its icon from: a file path, the link's icon file, the picture a packaged app gave it, or its target. */
  iconPath: string;
  /** The link's own icon resource (IShellLink::GetIconLocation), drawn instead when set. */
  iconIndex: number | null;
  /** That resource or picture at the size the list was read for; null without one. */
  icon: ImageRgbaSource | null;
  /** In the list's "Fixado" category. */
  pinned: boolean;
  /** Only items the automatic list can hold are pinnable (files, folders, links). */
  pinnable: boolean;
  open(): void;
  /** Settles once the app's list holds the change. */
  togglePin(): Promise<void>;
}

export interface JumpCategory {
  kind: JumpSection["kind"];
  /** The app's own name for a custom category; "" for the shell's own categories. */
  title: string;
  items: JumpItem[];
}

export interface JumpList {
  appId: string;
  categories: JumpCategory[];
  /** Frees the list's shell objects. An item used after still acts, on the list read again. */
  release(): void;
}

let lists = 0;

const isList = (value: unknown): value is JumpListData => !!value && typeof value === "object" && Array.isArray((value as JumpListData).categories);

/**
 * The jump list Explorer would show for the app, link icons read at `px` physical px. Null when it
 * cannot be read, or with `wait`, when it is not read within `wait` ms: a list that lands later is
 * released then. The caller releases the list it gets once nothing shows it.
 */
export function readJumpList(target: JumpTarget, px: number, wait?: number): Promise<JumpList | null> {
  const list = ++lists;
  return new Promise((resolve) => {
    let late = false;
    const timer =
      wait === undefined
        ? undefined
        : setTimeout(() => {
            late = true;
            resolve(null);
          }, wait);
    void jumpJob({ op: "jumpList", list, target, px }).then((data) => {
      clearTimeout(timer);
      if (late || !isList(data)) return void jumpJob({ op: "jumpRelease", list });
      resolve(made(list, data, px));
    });
  });
}

function made(list: number, data: JumpListData, px: number): JumpList {
  let released = false;
  return {
    appId: data.appId,
    categories: data.categories.map((c) => ({ kind: c.kind, title: c.title, items: c.items.map((row) => item(list, data.appId, row, px)) })),
    release() {
      if (released) return;
      released = true;
      void jumpJob({ op: "jumpRelease", list });
    },
  };
}

function item(list: number, appId: string, row: JumpRow, px: number): JumpItem {
  return {
    label: row.label,
    iconPath: row.iconPath,
    iconIndex: row.iconIndex,
    icon: row.icon ? { ...row.icon, cacheKey: `jump:${row.iconPath.toLowerCase()},${row.iconIndex}|${px}` } : null,
    pinned: row.pinned,
    pinnable: row.pinnable,
    open() {
      // The item opens on the list's thread, once the menu has closed: the foreground the click
      // gives the dock is handed on now, while the menu is still in front.
      user32.symbols.AllowSetForegroundWindow(ASFW_ANY);
      void act(appId, row, list, (l, r) => ({ op: "jumpOpen", list: l, row: r }));
    },
    togglePin: () => act(appId, row, list, (l, r) => ({ op: "jumpPin", list: l, row: r, pin: !row.pinned })),
  };
}

/**
 * Runs `job` on the item; where its list is no longer kept (the worker stopped, its objects with
 * it), on the same item of the app's list read again there.
 */
async function act(appId: string, row: JumpRow, list: number, job: (list: number, row: number) => JumpJob) {
  if ((await jumpJob(job(list, row.row))) !== false) return;
  const again = ++lists;
  const data = await jumpJob({ op: "jumpList", list: again, target: { appId }, px: 0 });
  const same = isList(data) ? data.categories.flatMap((c) => c.items).find((r) => r.id === row.id && r.label === row.label) : undefined;
  if (same) await jumpJob(job(again, same.row));
  void jumpJob({ op: "jumpRelease", list: again });
}
