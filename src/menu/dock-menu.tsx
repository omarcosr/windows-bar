import {
  Column,
  Icon,
  Image,
  Pressable,
  Row,
  Text,
  View,
  store,
  type AppHandle,
  type IconName,
  type ImageSource,
  type SvgNode,
} from "@tarve/core";
import { Window } from "../window";
import { DockWindow } from "../native/dock-window";
import { POPUP_RENDERER, surfaceChanged } from "../dock/surfaces";
import { createDockPopup } from "./dock-popup";
import { raiseDragGhost } from "./drag-ghost";
import { popupTheme, popupHover, popupSurface } from "./popup";
import { corner, space, textSize, textWidth } from "./look";
import { registerSurface, surfaceOpened } from "./on-screen";
import { menuChose, onInput, onPress } from "./hover-blocks";
import { cursorPos, foregroundWindow, isWindowVisible, mouseButtonDown, popupMenuVisible, windowPid, type HWND } from "../native/win32";
import { isDoubleClick } from "../native/tray-host";
import { releaseTrayIcon } from "../services/taskbar-host";
import { legible, MARK_CONTRAST, ui, veil, onWhite } from "../theme";
import { onShellEvent, watchMenuPopups } from "../native/shell-events";

export interface DockMenuItem {
  label: string;
  /** A built-in icon name, a Lucide-style node list, or an image path. */
  icon?: IconName | readonly SvgNode[] | FluentIcon | { image: ImageSource };
  danger?: boolean;
  onSelect: () => void;
  /** Right-click on the row. */
  onContextMenu?: () => void;
  /** Grid menus only: a second click on the same item within a moment. */
  onDoubleSelect?: () => void;
  /**
   * Grid menus only: the pointer entered (true) or left (false) the item. It also gets its leave
   * when the item goes while hovered: the menu closes or another menu or item takes its place.
   */
  onHover?: (hovered: boolean) => void;
  /** Names the item across updates of a live menu (updateDockMenu): the same key in its place keeps its hover. */
  key?: string;
  /**
   * Grid menus only: the item can be dragged out of the menu (the hidden-icons flyout's icons onto
   * the taskbar). `end` gets the release (cancelled: Esc or the menu lost the focus); where it
   * landed is the owner's to check (the pointer, in screen px).
   */
  drag?: { start?: () => void; move?: () => void; end: (cancelled: boolean) => void };
  /** A small button at the row's end (the jump list's pin), run instead of onSelect. */
  trailing?: { icon: FluentIcon; label: string; onSelect: () => void };
}

export interface DockMenuSpec {
  /** No header row when unset. */
  title?: string;
  subtitle?: string;
  image?: ImageSource;
  sections: DockMenuItem[][];
  /** A heading per section (same index as sections), like the jump list's "Fixado" / "Tarefas". */
  sectionTitles?: (string | undefined)[];
  /**
   * Icons only, five per row, no header, like the Windows hidden-icons flyout. Clicks do not
   * close it; it closes when something else comes to the front, a press lands outside or Esc.
   */
  grid?: boolean;
  /** The grid's icon size in logical px, drawn on whole device pixels of the menu's monitor (20 when unset). */
  gridIconSize?: number;
  /** Names a live menu, so its owner can refresh it while open (updateDockMenu). */
  id?: string;
  /**
   * A click on the dock that dismisses it only dismisses it, whatever button it lands on, as the
   * taskbar's empty-area menu (DismissShield): the bar's own menu. A button's or widget's menu lets
   * that click act, as a jump list does.
   */
  dismissOnly?: boolean;
}

const MENU_TITLE = "WindowsBar Menu";
const PANEL_WIDTH = 288;
/** A command's row, at normal density; it grows with its text. */
const ROW_HEIGHT = 36;
/** The node holding the menu's content: its box is the window's size. */
const PANEL_ID = "menu-panel";

/** `scale`: the menu's monitor's, which the grid's icons are drawn at; `shielded`: the last press began on DismissShield. */
/** `leaving`: the menu just closed, drawn on while it goes back into the bar (a drop's close: createPopup.leave). */
const menu = store({ spec: null as DockMenuSpec | null, leaving: null as DockMenuSpec | null, scale: 1, shielded: false });

/** Beside the dock where the pointer was, on the monitor under it. */
const popup = createDockPopup(PANEL_ID, { fallback: 80 });
let handle: AppHandle | undefined;
/** Bumped on every open and close; a pending open whose number moved on is dropped. */
let opening = 0;
/** An open waits for the screen query and the new content's layout. */
let pending = false;

/** A character of Windows' icon font (Segoe Fluent Icons), as the shell's own menus and flyouts draw icons. */
export interface FluentIcon {
  fluent: number;
}
const fluent = (code: number): FluentIcon => ({ fluent: code });
const FLUENT_FONT = "Segoe Fluent Icons, Segoe MDL2 Assets";

/** Menu glyphs: the same Segoe Fluent Icons characters Windows uses for these actions. */
export const glyph = {
  pin: fluent(0xe718),
  unpin: fluent(0xe77a),
  window: fluent(0xe737),
  grid: fluent(0xe80a),
  activity: fluent(0xe9d9),
  eye: fluent(0xe7b3),
  bar: fluent(0xe7f4),
  /** "Encerrar tarefa": the circle with a slash the taskbar menu shows (Blocked). */
  endTask: fluent(0xe733),
  /** Settings sliders, as a menu entry. */
  settings: fluent(0xe9e9),
  /** Settings badge on widgets (an outline drawing: it reads at 12 px where a glyph blurs). */
  sliders: [
    ["path", { d: "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3" }],
    ["path", { d: "M14 2v4M8 10v4M16 18v4" }],
  ] as readonly SvgNode[],
};

/** The icon names the dock's menus use, as their Segoe Fluent Icons characters. */
const NAMED: Record<string, number> = {
  plus: 0xe710,
  folder: 0xe8b7,
  x: 0xe711,
  settings: 0xe713,
  bell: 0xea8f,
  search: 0xe721,
  star: 0xe734,
  info: 0xe946,
  play: 0xe768,
  pause: 0xe769,
  "chevron-right": 0xe76c,
  "chevron-left": 0xe76b,
  "skip-forward": 0xe893,
  "skip-back": 0xe892,
  download: 0xe896,
  check: 0xe73e,
};

/**
 * One Segoe Fluent Icons character, drawn as the shell draws its own buttons' glyphs (the preview's
 * close button, the tray arrow): use this instead of outline drawings anywhere Windows has a glyph.
 */
export function FluentGlyph(props: { code: number; size: number; color?: string }) {
  return (
    <View style={{ width: props.size, height: props.size, align: "center", justify: "center", shrink: 0 }}>
      <Text size={props.size} color={props.color ?? ui.text} style={{ fontFamily: FLUENT_FONT, lineHeight: 1 }}>
        {String.fromCharCode(props.code)}
      </Text>
    </View>
  );
}

function ItemIcon(props: { icon: DockMenuItem["icon"]; color: string; size?: number }) {
  const { icon } = props;
  const size = props.size ?? 16;
  if (!icon) return <View style={{ width: size, height: size }} />;
  if (typeof icon === "object" && "image" in icon) return <Image src={icon.image} width={size} height={size} fit="contain" style={{ radius: 0 }} />;
  const code = typeof icon === "object" && "fluent" in icon ? icon.fluent : typeof icon === "string" ? NAMED[icon] : undefined;
  if (code !== undefined) {
    return (
      <View style={{ width: size, height: size, align: "center", justify: "center" }}>
        <Text size={size} color={props.color} style={{ fontFamily: FLUENT_FONT, lineHeight: 1 }}>
          {String.fromCharCode(code)}
        </Text>
      </View>
    );
  }
  if (typeof icon === "string") return <Icon name={icon} size={size} color={props.color} strokeWidth={2} />;
  return <Icon iconNode={icon as readonly SvgNode[]} size={size} color={props.color} strokeWidth={2} />;
}

function MenuRow(props: { item: DockMenuItem }) {
  const { item } = props;
  const color = item.danger ? legible(onWhite() ? ui.danger : "#ff8a80") : ui.text;
  const trailing = item.trailing;
  if (trailing) {
    // The jump list's pin button: beside the row, not inside it, so its click is its own.
    return (
      <Row style={{ align: "center", gap: 2 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <MenuRow item={{ ...item, trailing: undefined }} />
        </View>
        <Pressable
          onClick={trailing.onSelect}
          style={{
            width: 30,
            minHeight: space(ROW_HEIGHT),
            align: "center",
            justify: "center",
            radius: corner(9),
            cursor: "pointer",
            ...popupHover(),
          }}
        >
          <FluentGlyph code={trailing.icon.fluent} size={14} color={ui.muted} />
        </Pressable>
      </Row>
    );
  }
  return (
    <Pressable
      // The action runs before the menu closes: while the menu is in front, this process may
      // still hand the foreground to the app the action opens.
      onClick={() => {
        item.onSelect();
        menuChose();
        closeDockMenu();
      }}
      onContextMenu={
        item.onContextMenu
          ? () => {
              item.onContextMenu!();
              menuChose();
              closeDockMenu();
            }
          : undefined
      }
      style={{
        direction: "row",
        align: "center",
        gap: 12,
        minHeight: space(ROW_HEIGHT),
        padding: { left: 11, right: 14 },
        radius: corner(9),
        cursor: "pointer",
        ...popupHover(),
        ...(item.danger ? { hover: { background: "linear-gradient(180deg, rgba(255,105,97,0.2), rgba(255,105,97,0.12))" } } : {}),
      }}
    >
      <ItemIcon icon={item.icon} color={item.danger ? color : legible(veil(0.78), MARK_CONTRAST)} />
      <Text size={textSize(13)} color={color} style={{ grow: 1, minWidth: 0, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
        {item.label}
      </Text>
    </Pressable>
  );
}

let lastGridClick: { item: DockMenuItem | null; at: number; x: number; y: number } = { item: null, at: 0, x: 0, y: 0 };

/**
 * The grid item under the pointer, by its place in the grid. Tarve drops the hover of a node that
 * goes away without a leave, so the menu gives the item its leave when it goes (leaveGridCell);
 * a tip or app popup it opened would otherwise stay up.
 */
let hoveredCell: { index: number; item: DockMenuItem } | null = null;

function hoverGridCell(index: number, item: DockMenuItem, hovered: boolean) {
  if (hovered) hoveredCell = { index, item };
  else if (hoveredCell?.index === index) hoveredCell = null;
  item.onHover?.(hovered);
}

function leaveGridCell() {
  const cell = hoveredCell;
  hoveredCell = null;
  cell?.item.onHover?.(false);
}

function GridCell(props: { item: DockMenuItem; iconSize: number; index: number }) {
  const { item } = props;
  return (
    <Pressable
      aria-label={item.label}
      onClick={() => {
        const click = { item, at: performance.now(), ...cursorPos() };
        const double = lastGridClick.item === item && isDoubleClick(lastGridClick, click);
        lastGridClick = double ? { ...click, item: null } : click;
        if (double && item.onDoubleSelect) item.onDoubleSelect();
        else item.onSelect();
      }}
      onContextMenu={item.onContextMenu}
      onHover={item.onHover ? (hovered) => hoverGridCell(props.index, item, hovered) : undefined}
      draggable={!!item.drag}
      onDragStart={item.drag?.start}
      onDragMove={item.drag?.move}
      onDragEnd={item.drag ? (event) => item.drag!.end(event.cancelled) : undefined}
      style={{
        width: GRID.cell,
        height: GRID.cell,
        radius: corner(9, GRID.cell / 2),
        align: "center",
        justify: "center",
        cursor: "pointer",
        ...popupHover(),
      }}
    >
      <ItemIcon icon={item.icon} color={legible(onWhite() ? ui.text : "#c7c7cc", MARK_CONTRAST)} size={props.iconSize} />
    </Pressable>
  );
}

export function GridPanel(props: { items: DockMenuItem[]; iconSize?: number }) {
  const iconSize = Math.round((props.iconSize ?? 20) * menu.scale) / menu.scale;
  const { padding, gap } = gridSpace();
  const rows: DockMenuItem[][] = [];
  for (let i = 0; i < props.items.length; i += GRID.columns) rows.push(props.items.slice(i, i + GRID.columns));
  return (
    <Column style={{ ...popupSurface({ padding, gap }), ...popup.shadow() }}>
      {rows.map((row, i) => (
        <Row key={i} style={{ gap }}>
          {row.map((item, j) => (
            <GridCell key={j} item={item} iconSize={iconSize} index={i * GRID.columns + j} />
          ))}
        </Row>
      ))}
    </Column>
  );
}

function MenuView() {
  const spec = menu.spec ?? menu.leaving;
  const width = textWidth(PANEL_WIDTH);
  return (
    <Window
      title={MENU_TITLE}
      width={width}
      height={420}
      frameless
      resizable={false}
      skipTaskbar
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      theme={popupTheme()}
      style={popup.frame()}
    >
      {popup.layer()}
      <View style={{ width, shrink: 0, align: "start", justify: "start" }}>
        <View id={PANEL_ID} onSize={popup.resized} style={{ shrink: 0, ...popup.surface(false) }}>
          {spec?.grid ? (
            <GridPanel items={spec.sections.flat()} iconSize={spec.gridIconSize} />
          ) : spec ? (
            <Column
              style={{
                ...popupSurface({
                  // A bare list of commands is as wide as its longest one, like Windows' own menus.
                  ...(spec.title ? { width } : { minWidth: textWidth(200), maxWidth: width }),
                  padding: space(5),
                }),
                ...popup.shadow(),
              }}
            >
              {spec.title ? (
                <Row style={{ align: "center", gap: 12, padding: { left: 11, right: 11, top: space(8), bottom: space(8) } }}>
                  {spec.image ? <Image src={spec.image} width={28} height={28} fit="contain" style={{ radius: 0 }} /> : null}
                  <Column style={{ flex: 1, gap: 1, minWidth: 0 }}>
                    <Text
                      size={textSize(13)}
                      weight={650}
                      color={ui.text}
                      style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}
                    >
                      {spec.title}
                    </Text>
                    {spec.subtitle ? (
                      <Text size={textSize(11)} color={ui.muted}>
                        {spec.subtitle}
                      </Text>
                    ) : null}
                  </Column>
                </Row>
              ) : null}
              {spec.sections
                .map((section, index) => ({ section, title: spec.sectionTitles?.[index] }))
                .filter((s) => s.section.length)
                .map(({ section, title }, index) => (
                  <Column key={index} style={{ gap: 0 }}>
                    {spec.title || index > 0 ? (
                      <View style={{ height: 1, margin: { left: 11, right: 11, top: space(5), bottom: space(5) }, background: veil(0.09) }} />
                    ) : null}
                    {title ? (
                      <Text size={textSize(11)} weight={600} color={ui.muted} style={{ padding: { left: 11, right: 11, top: space(4), bottom: space(4) } }}>
                        {title}
                      </Text>
                    ) : null}
                    {section.map((item, i) => (
                      <MenuRow key={i} item={item} />
                    ))}
                  </Column>
                ))}
            </Column>
          ) : null}
        </View>
      </View>
    </Window>
  );
}

/** GridPanel's layout: cell size and five cells per row (logical px); its padding and gap at the look's density (gridSpace). */
const GRID = { cell: 40, columns: 5 };
const gridSpace = () => ({ padding: space(9), gap: space(4) });

/**
 * The physical screen box of item `index` of open grid menu `id` (a hidden-icons flyout icon), for
 * popups that point at it; null when that menu is not up.
 */
export function gridCellRect(id: string, index: number) {
  const bounds = popup.bounds;
  if (!popup.shown || !bounds || !menu.spec?.grid || menu.spec.id !== id || index < 0) return null;
  const { scale } = menu;
  const { padding, gap } = gridSpace();
  const step = GRID.cell + gap;
  const col = index % GRID.columns;
  const row = Math.floor(index / GRID.columns);
  return {
    x: Math.round(bounds.x + (padding + col * step) * scale),
    y: Math.round(bounds.y + (padding + row * step) * scale),
    width: Math.round(GRID.cell * scale),
    height: Math.round(GRID.cell * scale),
  };
}

/** Whether the point (physical screen px) is over open menu `id`. */
export function pointOnDockMenu(id: string, p: { x: number; y: number }) {
  const bounds = popup.bounds;
  if (!popup.shown || !bounds || menu.spec?.id !== id) return false;
  return p.x >= bounds.x && p.x < bounds.x + bounds.width && p.y >= bounds.y && p.y < bounds.y + bounds.height;
}

/** Creates the menu window once, hidden, so right-clicks open it without delay. */
export async function initDockMenu(app: AppHandle) {
  handle = app.openWindow(MenuView, { id: "menu", renderer: POPUP_RENDERER, keyboardEvents: true, pointerEvents: true, closeBehavior: "hide" });
  await handle.ready;
  popup.attach(handle);
  handle.onEvent((event) => {
    if (event.type === "keyboard" && (event as { key?: string }).key === "Escape") closeDockMenu();
    if (event.type === "pointer" && event.phase === "up" && event.button === 2) releaseTrayIcon();
  });
  // Light dismiss: the menu is activated when it opens, so a click anywhere else (another app,
  // the desktop, the dock itself) takes the focus from it, and that click goes on to what it lands
  // on, as with the taskbar's jump lists: another button activates, the clock opens its flyout. A
  // press on the dock button that opened it with toggleDockMenu leaves it open: that click puts it
  // away. The bar's own menu (dismissOnly) lets no click on the dock through (DismissShield). An
  // open still pending ignores the blur of the menu it replaces.
  handle.onFocusChange((focused, change) => {
    if (focused || pending || hold) return;
    if (change.to === "main" && menuAnchor && DockWindow.pressedOn(menuAnchor, change.pointerTarget)) return;
    closeDockMenu();
  });
}

/** Opens the dock's popup menu above the pointer. */
let hold: { owner: number; seen: boolean; menus: Set<number>; until: number; stop: () => void } | null = null;

function stopHold() {
  if (!hold) return;
  hold.stop();
  hold = null;
}

/**
 * Keeps the menu open while an app answers a right-click on one of its items with its own
 * context menu, as the Windows tray overflow does. The menu loses the focus to that context
 * menu, so the light dismiss waits until the context menu is gone and the foreground has moved
 * on to something other than the owner's hidden menu window (or back to the dock).
 */
export function holdDockMenu(ownerPid: number) {
  stopHold();
  if (!menu.spec) return;
  let settle: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (!menu.spec || hold !== state) return stopHold();
    if (popupMenuVisible()) {
      state.seen = true;
      return;
    }
    // No standard menu yet: the app may still be building it, or draws a custom one.
    if (!state.seen && Date.now() < state.until) return;
    const fg = foregroundWindow();
    const pid = fg ? windowPid(fg) : 0;
    if (pid === process.pid) {
      stopHold();
      handle?.activate();
      return;
    }
    // Another class that announced itself as a menu popup and has not announced its end: a WinForms
    // ContextMenuStrip is one, and its app's own visible window in front must not read as a choice
    // made. Checked after the dock's own foreground, so a popup whose end never came cannot hold the
    // menu once the user is back on it.
    if ([...state.menus].some((popup) => isWindowVisible(popup as HWND))) {
      state.seen = true;
      return;
    }
    if (fg && pid === state.owner && (!state.seen || !isWindowVisible(fg))) {
      // Menu dismissed without a choice (or a custom menu still up): stay open.
    } else {
      closeDockMenu();
    }
  };
  // A menu closing and the foreground moving on arrive as a burst: decide once it settles.
  const soon = () => {
    clearTimeout(settle);
    settle = setTimeout(check, 50);
  };
  // EVENT_SYSTEM_MENUPOPUPSTART/END and EVENT_SYSTEM_FOREGROUND from the shell-events worker, plus one
  // timer at the end of the grace period an app gets to show its menu.
  const releaseMenus = watchMenuPopups();
  const off = onShellEvent((event) => {
    if (event.type === "menuPopup") {
      if (event.start) {
        state.seen = true;
        state.menus.add(event.hwnd);
      } else state.menus.delete(event.hwnd);
      soon();
    } else if (event.type === "foreground") soon();
  });
  const grace = setTimeout(check, 1500);
  const state = {
    owner: ownerPid,
    seen: false,
    /** The popups that announced their opening and not their closing yet. */
    menus: new Set<number>(),
    until: Date.now() + 1500,
    stop: () => {
      clearTimeout(settle);
      clearTimeout(grace);
      off();
      releaseMenus();
    },
  };
  hold = state;
}

/**
 * Opens menu `spec` beside the dock where the pointer is, or at `options.at` (physical screen px):
 * the point it was asked at, when it opens a while later (the pointer may have moved on).
 */
export function showDockMenu(spec: DockMenuSpec, options: { activate?: boolean; at?: { x: number; y: number } } = {}) {
  if (!handle) return;
  stopHold();
  menuAnchor = null;
  const ticket = ++opening;
  pending = true;
  leaveGridCell();
  // A menu going back into the bar goes at once for another one: it never shows the next one's items.
  if (menu.leaving && menu.leaving.id !== spec.id) popup.hide();
  menu.spec = spec;
  menu.leaving = null;
  surfaceChanged();
  void (async () => {
    const still = () => ticket === opening;
    if (!(await popup.locate(still, options.at))) return;
    // The grid's icons are drawn at the menu's scale, so it is set before the content is measured.
    menu.scale = popup.scale;
    if (!(await popup.measure(still))) return;
    pending = false;
    // Opened under a drag (an icon brought over the tray's arrow): not activated, since a
    // window coming to the front ends the drag's mouse capture; activateDockMenu() hands it the
    // focus after the drop. The dragged icon's copy stays above it.
    if (options.activate === false) {
      popup.show({ activate: false });
      surfaceOpened(spec.grid ? "hidden" : "menu");
      return void raiseDragGhost();
    }
    popup.show();
    surfaceOpened(spec.grid ? "hidden" : "menu");
  })();
}

/**
 * Replaces the open menu's content when it is still menu `id` (its items changed while open, e.g.
 * a tray icon whose app quit); null closes it. Does nothing when another menu, or none, is open.
 * A function is only built when menu `id` is still open.
 */
export function updateDockMenu(id: string, spec: DockMenuSpec | null | (() => DockMenuSpec | null)) {
  if (!menu.spec || menu.spec.id !== id) return;
  const next = typeof spec === "function" ? spec() : spec;
  if (!next) return closeDockMenu();
  const cell = hoveredCell;
  const item = cell && next.grid ? next.sections.flat()[cell.index] : undefined;
  if (cell && item?.key !== undefined && item.key === cell.item.key) hoveredCell = { index: cell.index, item };
  else leaveGridCell();
  menu.spec = { ...next, id };
}

/** Gives an open menu the focus it did not take when opened under a drag, for its light dismiss. */
export function activateDockMenu(id: string) {
  if (!popup.shown || menu.spec?.id !== id) return;
  handle?.activate();
}

export function menuOpen() {
  return !!menu.spec;
}

/**
 * Over the whole dock while a dismissOnly menu (the bar's own) is up, and through the press that
 * dismisses it: as with the taskbar's empty-area menu, that press only dismisses the menu, whatever
 * button or widget it lands on. Only a press that began here does: Tarve asks for the context menu
 * while the right button or the finger is still down, so the press that opened the menu ends here
 * too. Past the menu it stays only while a button is held as the system reads it (a release outside
 * the dock, in a window that took the focus or on the secure desktop reaches no event of ours),
 * checked again on whatever reaches the dock's windows next and on each render.
 */
export function DismissShield() {
  const pressing = menu.shielded && mouseButtonDown();
  if (menu.shielded && !pressing) queueMicrotask(settleShield);
  if (!menu.spec?.dismissOnly && !pressing) return null;
  return (
    <Pressable
      aria-hidden
      focusable={false}
      onPointerDown={() => {
        menu.shielded = true;
        if (menu.spec?.dismissOnly) closeDockMenu();
      }}
      onPointerUp={settleShield}
      onPointerCancel={settleShield}
      onPointerMove={settleShield}
      onPointerLeave={settleShield}
      onWheel={settleShield}
      onContextMenu={() => {}}
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, zIndex: 10000, radius: 0, cursor: "default" }}
    />
  );
}

/** The press the shield holds is over once no button is held, as the system reads it. */
function settleShield() {
  if (menu.shielded && !mouseButtonDown()) menu.shielded = false;
}
// A press anywhere is another press: the one the shield held is over. The shield's own press marks
// it again (the dock's events come before its nodes').
onPress(() => {
  if (menu.shielded) menu.shielded = false;
});
onInput(settleShield);

// Coming counts too: nothing opens on hover under a menu about to show.
registerSurface("menu", { shown: () => !!menu.spec && !menu.spec.grid, clicked: () => true, close: closeDockMenu });
registerSurface("hidden", { shown: () => !!menu.spec?.grid, clicked: () => true, close: closeDockMenu });

/** The dock node (id) whose press opened the menu that is open, for the light dismiss. */
let menuAnchor: string | null = null;

/**
 * Opens menu `spec.id` from dock button `anchor` (its node id), or closes it when it is open: a
 * second press of that button puts it away, as the taskbar's flyouts do.
 */
export function toggleDockMenu(spec: DockMenuSpec & { id: string }, anchor: string, options: { activate?: boolean } = {}) {
  if (menu.spec?.id === spec.id) return closeDockMenu();
  showDockMenu(spec, options);
  menuAnchor = anchor;
}

export function closeDockMenu() {
  stopHold();
  opening++;
  pending = false;
  menuAnchor = null;
  if (!menu.spec) return;
  leaveGridCell();
  menu.leaving = menu.spec;
  menu.spec = null;
  popup.leave(() => {
    menu.leaving = null;
  });
  surfaceChanged();
}
