import type { TaskbarPin } from "../../../services/taskbar-pins";

export interface Item {
  key: string;
  /** Its place in the dock's own order (`order` in the widget's config): the pin's key, else the app's. */
  orderKey: string;
  exe: string;
  /** What a click starts when the app is not running: the pinned shortcut, as the taskbar does. */
  launch: string;
  /** The Windows taskbar pin it comes from. */
  pin?: TaskbarPin;
  /** Pinned to the dock only (Windows does not let other programs pin to its taskbar). */
  dockPin?: DockPin;
  name: string;
  pinned: boolean;
  running: boolean;
  active: boolean;
  windows: number;
  /** Its windows' handles: what overlays and progress (ITaskbarList3) are set on. */
  hwnds: number[];
  /** One of its windows asked for attention (FlashWindowEx). */
  attention: boolean;
}

/** An app pinned to the dock only; it keeps its identity so its windows group under it. */
export interface DockPin {
  /** What starts it: the program, or shell:AppsFolder\\<AUMID> for packaged apps. */
  path: string;
  /** The running app's key (its AppUserModelID key, or the lower-cased program). */
  key: string;
  /** Lower-cased program, for windows that set no AppUserModelID. */
  program: string;
  name: string;
}

export const iconPath = (item: Item) => item.pin?.path ?? item.exe;
