/**
 * Every registered widget's dock form under the pointer, with nothing reaching the system
 * (scripts/no-effects.ts): each button it draws (a Pressable with a click), whether it keeps the
 * keyboard, has a hover tip and a name, whether a click that opens a menu puts it away on a second
 * click, what its click asks for, whether a right click opens a menu, what the wheel over it asks for,
 * and what its menu's "Show media panel" entry does. A pinned app, a running one and two tray icons
 * (one behind the arrow) are made up, so the taskbar's own buttons are there too.
 *
 * `bun scripts/widget-presses.ts [type ...]`: one JSON row per widget (all, or the types named), and
 * one per variant below (`type:variant`, a stored config worth its own row).
 */
const guard = await import("./no-effects.ts");
await guard.installNoEffects();

// The tips hovering asks for (Tile's, the taskbar buttons' own); HoverTip is read from the tree. An
// ask with no lines counts: a running app's window previews stand in for its tip.
const realTip = { ...(await import("../src/menu/hover-tip.tsx")) };
let tips: string[] = [];
let asked = false;
const askTip = (_id: string, get: () => string[], hovered: boolean) => {
  if (!hovered) return;
  asked = true;
  try {
    tips.push(...get().filter(Boolean));
  } catch {
    tips.push("?");
  }
};
const { mock } = await import("bun:test");
mock.module("../src/menu/hover-tip.tsx", () => ({ ...realTip, hoverTip: askTip, hoverTipAt: askTip }));
const { HoverTip } = await import("../src/menu/hover-tip.tsx");

// The menu's window is a stand-in: whether a menu is up is all that is read.
const menu = await import("../src/menu/dock-menu.tsx");
const box = { x: 0, y: 0, width: 200, height: 60, borderWidth: 200, borderHeight: 60 };
const standIn = {
  ready: Promise.resolve(),
  nativeHandle: () => null,
  onEvent: () => () => {},
  onFocusChange: () => () => {},
  onScreensChange() {},
  screens: async () => ({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } }),
  update() {},
  flush() {},
  layoutAsync: async (ids: string[]) => Object.fromEntries((ids ?? []).map((id) => [id, box])),
  show() {},
  hide() {},
  activate() {},
  setBounds() {},
  setOpacity() {},
  requestAnimationFrame() {},
};
await menu.initDockMenu({ openWindow: () => standIn } as never);

const tarve = await import("@tarve/core");
const { Fragment } = await import("@tarve/core/jsx-runtime");
await import("../src/widgets/builtin/index.ts");
const { allWidgets } = await import("../src/widgets/registry.ts");
const { mountWidget, setWidgetApp } = await import("../src/widgets/host.ts");
const { setFullForm } = await import("../src/widgets/form.ts");
const { openWidgetMenu } = await import("../src/dock/widget-menu.ts");
const { desktop } = await import("../src/services/windows.ts");
const { taskbarPins } = await import("../src/services/taskbar-pins.ts");
const { tray } = await import("../src/services/taskbar-host.ts");
const { thermal } = await import("../src/services/thermal.ts");
const { DockWindow } = await import("../src/native/dock-window.ts");
const { t } = await import("../src/i18n/index.ts");
setFullForm(false);

// A stand-in app: the dock window's events a widget listens to (the wheel) are kept to be sent by
// hand; anything else of it is not there.
type Listener = (event: unknown) => void;
const listeners: Listener[] = [];
setWidgetApp(
  new Proxy({} as object, {
    get: (_target, key) => {
      if (key === "onEvent") return (fn: Listener) => (listeners.push(fn), () => {});
      if (typeof key === "symbol" || key === "then") return undefined;
      return () => {
        throw new Error(`stand-in app has no ${key}`);
      };
    },
  }) as never,
);

await guard.assertInForce();

type Props = Record<string, unknown> & { children?: unknown };
type VNode = { type: unknown; props: Props };
interface Frame {
  label: boolean;
  tip: boolean;
  hovers: ((on: boolean) => void)[];
}
interface Button {
  props: Props;
  frames: Frame[];
  /** A HoverTip inside it (the tray's status icons: a tip for each). */
  innerTip: boolean;
}

const leaves = new Set<unknown>([...Object.values(tarve).filter((v) => typeof v === "function"), Fragment]);
const isNode = (v: unknown): v is VNode => !!v && typeof v === "object" && "type" in v && "props" in v;

/** The buttons whose subtree is being walked: a HoverTip met there is theirs. */
const open: Button[] = [];

function walk(node: unknown, frames: Frame[], out: Button[]) {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, frames, out));
  if (!isNode(node)) return;
  const { type, props } = node;
  if (typeof type === "function" && !leaves.has(type)) {
    const tip = type === HoverTip && !props.disabled;
    if (tip) for (const b of open) b.innerTip = true;
    return walk((type as (p: Props) => unknown)(props), tip ? [...frames, { label: false, tip: true, hovers: [] }] : frames, out);
  }
  const hovers: ((on: boolean) => void)[] = [];
  if (typeof props.onHover === "function") hovers.push(props.onHover as (on: boolean) => void);
  if (typeof props.onPointerMove === "function") {
    const move = props.onPointerMove as () => void;
    const leave = props.onPointerLeave as (() => void) | undefined;
    hovers.push((on) => (on ? move() : leave?.()));
  }
  const frame = { label: typeof props["aria-label"] === "string" && !!props["aria-label"], tip: false, hovers };
  const button = type === tarve.Pressable && !props["aria-hidden"] && props.onClick ? { props, frames: [...frames, frame], innerTip: false } : null;
  if (button) {
    out.push(button);
    open.push(button);
  }
  walk(props.children, [...frames, frame], out);
  if (button) open.pop();
}

/** Made-up content: a pinned app not running, a running app with one window, a tray icon shown and one hidden, a GPU sensor. */
function makeUp() {
  taskbarPins.items = [{ path: "C:\\made-up\\Pinned.lnk", key: "c:\\made-up\\pinned.exe", program: "c:\\made-up\\pinned.exe", exe: "C:\\made-up\\pinned.exe", name: "Pinned" }];
  desktop.apps = [
    { key: "c:\\made-up\\running.exe", exe: "C:\\made-up\\running.exe", program: "c:\\made-up\\running.exe", explicitId: false, name: "Running", windows: [{ hwnd: 0x1234 as never, title: "Running window", minimized: false }], recent: [0x1234 as never] },
  ];
  const icon = (key: string, promoted: boolean) => ({ key, hwnd: 0x2345, uid: 1, guid: "", callback: 0, version: 4, versionKnown: true, tip: `${key} tip`, image: "C:\\made-up\\icon.png", hidden: false, exe: "C:\\made-up\\tray.exe", promoted, showTip: true });
  tray.icons = [icon("shown", true), icon("hidden", false)];
  thermal.gpus = [{ name: "GPU", celsius: 58, warningC: 0, maxC: 89, fanRpm: null }];
  thermal.gpuHistory = [56, 57, 58];
}

/** A widget's settings that give it something to click (a to-do list with tasks). */
const CONFIG: Record<string, Record<string, unknown>> = { "productivity-todos": { tasks: "First\nSecond" } };

/** Stored configs worth a row of their own. */
const VARIANTS: { type: string; variant: string; config: Record<string, unknown> }[] = [
  { type: "now-playing", variant: "click", config: { hoverFlyout: false, clickAction: "none" } },
  { type: "hardware-cpu-ring", variant: "taskManager", config: { click: "taskManager" } },
  { type: "actions-audio-output", variant: "flyout", config: { click: "flyout" } },
];

const showMediaPanel = t("widgets.nowPlaying.showMediaPanel");
const only = new Set(process.argv.slice(2));
const unique = (list: string[]) => [...new Set(list)];
const entries = allWidgets().flatMap((definition) => [
  { definition, label: definition.type, config: CONFIG[definition.type] ?? {} },
  ...VARIANTS.filter((v) => v.type === definition.type).map((v) => ({ definition, label: `${v.type}:${v.variant}`, config: v.config })),
]);
const rows = [];
for (const { definition, label, config } of entries) {
  if (only.size && !only.has(definition.type) && !only.has(label)) continue;
  const row = { type: label, buttons: 0, focusable: 0, untipped: 0, unnamed: 0, menus: 0, reopened: 0, rightClick: false, calls: [] as string[], wheel: [] as string[], flyoutEntry: null as string[] | null, refused: [] as string[], error: "" };
  try {
    const heard = listeners.length;
    const widget = mountWidget({ id: `presses:${label}`, type: definition.type, config: { ...config } })!;
    // After the widget's own first reads, which find nothing on the walls.
    makeUp();
    const buttons: Button[] = [];
    walk(definition.View({ state: widget.state, ctx: widget.ctx, preview: false } as never), [], buttons);
    for (const { props, frames, innerTip } of buttons) {
      row.buttons++;
      if (props.focusable !== false) row.focusable++;
      // A button of several icons is named by each one's tip, as it shows a tip for each.
      if (!frames.some((f) => f.label) && !innerTip) row.unnamed++;
      tips = [];
      asked = false;
      const hovered = await guard.press(() => {
        for (const f of frames) for (const hover of f.hovers) hover(true);
        for (const f of frames) for (const hover of f.hovers) hover(false);
      });
      if (!innerTip && !frames.some((f) => f.tip) && !tips.length && !asked) row.untipped++;
      menu.closeDockMenu();
      const click = props.onClick as () => unknown;
      const first = await guard.press(click);
      const presses = [hovered, first];
      if (menu.menuOpen()) {
        row.menus++;
        presses.push(await guard.press(click));
        if (menu.menuOpen()) row.reopened++;
      }
      menu.closeDockMenu();
      for (const p of presses) {
        row.calls.push(...p.calls.map((c) => c.name));
        row.refused.push(...p.refused);
        if (p.error && !p.refused.length) row.error ||= p.error;
      }
    }
    // The wheel over it: its own listeners (subscribed while it mounted) get a notch up, the pointer on its node.
    const own = listeners.slice(heard);
    if (own.length) {
      const real = { handle: DockWindow.handle, pointerOn: DockWindow.pointerOn };
      Object.assign(DockWindow, { handle: () => 0x9999, pointerOn: () => true });
      try {
        const wheel = await guard.press(() => own.forEach((fn) => fn({ type: "pointer", phase: "wheel", deltaY: -100 })));
        row.wheel = wheel.calls.map((c) => c.name);
        row.refused.push(...wheel.refused);
      } finally {
        Object.assign(DockWindow, real);
      }
    }
    const right = await guard.press(() => openWidgetMenu(widget));
    row.rightClick = menu.menuOpen();
    row.refused.push(...right.refused);
    menu.closeDockMenu();
    const entry = definition.menu?.({ state: widget.state, ctx: widget.ctx } as never).flat().find((item) => item.label === showMediaPanel);
    if (entry) {
      const chosen = await guard.press(() => entry.onSelect?.());
      row.flyoutEntry = chosen.calls.map((c) => c.name);
      row.refused.push(...chosen.refused);
    }
  } catch (error) {
    row.error = String((error as Error)?.stack ?? error).split("\n").slice(0, 3).join(" | ");
  }
  row.calls = unique(row.calls);
  row.wheel = unique(row.wheel);
  row.refused = unique(row.refused);
  rows.push(row);
}
console.log(JSON.stringify(rows));
process.exit(0);
