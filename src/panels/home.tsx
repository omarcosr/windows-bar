import { Image, Row, Scroll, Text, batch, component, computed, createRef, effect, memo, onMount, openPluginLibrary, signal, store, toRaw, untrack, viewport, type Child, type Gradient, type MotionTransition, type MotionTransitions } from "@tarve/core";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { Pressable, View } from "../menu/page-controls";
import { backPage, closePanel, pageAct, panelDepth, panelHover, panelLookNow, panelOnDock, panelOpen, panelPage, panelProxy, panelState, showPage, togglePanel, type PanelSpec } from "../menu/panel";
import { Card, EmptyState, Glyph, IconButton, PanelButton, PanelHeader, PanelSlider, RowItem, SectionTitle, SliderKeys, Switch, accent, corner, fade as colourFade, space, textSize, tone } from "../menu/panel-kit";
import { onConfigSaved } from "../config";
import { openBarSettings } from "../dock/widget-menu";
import { firstDayOfWeek } from "../native/clocks-zones";
import { openNotificationCenter, openUri } from "../native/desktop";
import { dlopen } from "../native/ffi";
import { clockShowsSeconds, formatNamedDate, formatNarrowWeekday, formatTime, formatWeekday } from "../native/locale-format";
import { timeText } from "../widgets/builtin/clocks/time-text";
import { lookMove, openPanelSettings, panelLook, panelOfWidget, panelValues, setValue, updatePanel, visibleIds } from "./options";
import { DockWindow } from "../native/dock-window";
import { systemScale } from "../native/shell-icon";
import { monitorOf, worker, type HWND } from "../native/win32";
import { mixer, mixerPoller, selectOutput } from "../services/audio-mixer";
import { every, onClock, type ClockSubscription } from "../services/clock";
import { iconFor } from "../services/icons";
import { media, mediaControls, mediaPosition, mediaSeek, openPlayer, playerIcon, playerPath, refreshSeekable, seekMedia, selectSource, sourceName, useMedia } from "../services/media";
import { clearNotifications, dismissNotification, notifications, notificationsPoller, openNotification, type NotificationItem } from "../services/notifications";
import { sharedCalendar, type CalendarEvent } from "../services/online-ical";
import { coverColour, coverPicture, iconColour, inkedIcon, wantCoverSize } from "../services/picture-color";
import { quiet, quietPoller, setDnd } from "../services/quiet";
import { changeVolume, status, statusPoller, toggleMute } from "../services/status";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { devicePx, legible, MARK_CONTRAST, numeric, onWhite, ui, veil } from "../theme";
import {
  blockGap,
  buttonsWithGreeting,
  clearPlan,
  clockText,
  coverTint,
  createAimGuard,
  createClickGuard,
  createInFlight,
  dayPart,
  dndShown,
  eventsOn,
  firstDayOf,
  firstName,
  greetingNameOf,
  groupToasts,
  homeNeeds,
  hourFormatOf,
  listCapOf,
  markedDays,
  monthGrid,
  nextListChange,
  nextWholeSecond,
  panelCap,
  relativeTime,
  rowHeight,
  secondsOf,
  seekAt,
  shiftMonth,
  shownToasts,
  staggerDelay,
  startPageOf,
  swipeOutcome,
  unitsToDraw,
  type RGB,
  type Tint,
  type ToastUnit,
} from "./home-logic";

import { language, t } from "../i18n";

/**
 * The Home panel, opened by the clocks and the notifications tile: a greeting with the time and the
 * date, what is playing (tinted by its cover, with a timeline that seeks, the transport buttons, the
 * players and the sound output), and Windows' notifications as Action Center holds them (opened by a
 * click, dismissed by their X or a swipe, cleared all at once), with Do not disturb; a month calendar
 * with the iCal widgets' events is a page away. Nothing runs while it is closed; while it is open the
 * clock wakes when the time it shows changes, the relative times when theirs do, and the timeline's
 * fill moves on one native transition per sample of the session. Its blocks, their order, the music
 * card's parts and every value are the user's (panels/options.ts), followed live while it is open;
 * it reads only for the blocks it shows.
 */

const WIDTH = 432;
/** The rows drawn at first and added by "show more": the list stays light at a hundred toasts and more. */
const PAGE = 20;
/**
 * The rows drawn while the panel opens (what a 1080p screen shows under the header and the music
 * card): each one adds about 0.2 ms to the render the entrance makes when it starts.
 */
const OPEN_ROWS = 6;
const ART = 72;

/** The user's values for the panel (panels/options.ts); read in a view, the view follows them. */
const options = () => panelValues("home");
/** A toast row's height, the gap under it included, at the panel's lines, text size and density. */
const rowFull = (body: boolean) => rowHeight(body, options().lines, textSize, space);
/** A transition of `ms` (or a spring of `springMs`) in the panel's motion and speed. */
const lm = (ms: number, springMs: number, share = 1): MotionTransition => lookMove(panelLookNow(), ms, springMs, share);
/** `ms` at the panel's speed. */
const ms = (n: number) => Math.round(n / panelLookNow().speed);

type Start = "home" | "calendar";

/** Local midnight of the day `at` is in. */
const today0 = (at = Date.now()) => {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** What the panel shows and remembers, each surface its own (menu/panel.tsx panelState: the dock's popup, the settings preview). */
const localNow = panelState(() =>
  store({
    /** The first page: Home, or the calendar (a date widget). */
    start: "home" as Start,
    /** The entrance is over: heights animate, covers are read. */
    settled: false,
    /** Rows drawn. */
    shown: PAGE,
    clearing: false,
    /** Bumped once a removal has been drawn: the toasts it moved up into the page join then (NotificationsBody). */
    topUp: 0,
    /** The apps whose group of toasts is open (groupKey). */
    openGroups: [] as string[],
    /** The toast whose menu (its right click) is open, else 0. */
    menuFor: 0,
    /** Today (local midnight): followed by the header's clock, so the calendar moves on at midnight. */
    today: today0(),
    /** The month shown in the calendar. */
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
    /** The month (year * 12 + month) the calendar's strip is drawn around, and a bump once its neighbours are ready to draw (MonthStrip). */
    base: 0,
    strip: 0,
    selected: today0(),
    /** The user's first name, once read. */
    name: "",
    /** The seek bar's width, for its fill. */
    track: 0,
    /** Bumped when the music card has closed and lets its last track go. */
    cardGen: 0,
  }),
);
const local = panelProxy(localNow);

// ---------- system lookups ----------

const secur32 = worker(
  () => openPluginLibrary("secur32.dll", { GetUserNameExW: { args: ["u32", "buffer", "buffer"], returns: "i32", async: true } }, "windows-bar").symbols,
);

/** The account's first name, read once for every surface. */
let nameRead: Promise<string> | undefined;

/**
 * The first word of the account's display name (GetUserNameExW NameDisplay, as Start shows it), else
 * the login name; read on a native worker, as a domain account may ask its controller.
 */
async function readName() {
  let name = "";
  try {
    const size = new Uint32Array([256]);
    const chars = new Uint16Array(256);
    const ok = (await secur32().GetUserNameExW(3 /* NameDisplay */, chars, size)) & 0xff;
    if (ok) name = firstName(Buffer.from(chars.buffer, 0, size[0]! * 2).toString("utf16le"));
  } catch (error) {
    console.error("[home] user name", error);
  }
  return name || loginName();
}

/** The account's first name in the greeting of surface `l`, once read. */
function readFirstName(l = localNow()) {
  nameRead ??= readName();
  void nameRead.then((name) => {
    if (!name || l.name === name) return;
    l.name = name;
    tickHeader(undefined, l);
  });
}

function loginName() {
  try {
    return userInfo().username;
  } catch {
    return process.env.USERNAME ?? "";
  }
}

let doubleClick = 0;
/** Windows' double-click time (GetDoubleClickTime). */
function doubleClickMs() {
  if (!doubleClick) {
    try {
      doubleClick = Number(dlopen("user32.dll", { GetDoubleClickTime: { args: [], returns: "u32" } }).symbols.GetDoubleClickTime()) || 500;
    } catch {
      doubleClick = 500;
    }
  }
  return doubleClick;
}

// ---------- live text (bound signals: they change without a render) ----------

const clockSig = signal("");
const dateSig = signal("");
const greetSig = signal("");
/** The moment relative times are read at. */
const relNow = signal(Date.now());

function greeting(now: Date, l = localNow()) {
  const part = t(`panels.home.${dayPart(now.getHours())}`);
  const o = options();
  const name = greetingNameOf(o.greetingName, o.customName, l.name);
  return name ? t("panels.home.withName", { greeting: part, name }) : part;
}

/** The music card's timeline is shown: its time moves on each second while something plays. */
const isTimelineShown = () => homeNeeds(visibleIds("home", "blocks"), visibleIds("home", "music"), false).position;

/** The clock shows seconds (and wakes each second): only while it is shown, as Windows' clock or the user's choice. */
const clockSeconds = () => visibleIds("home", "blocks").includes("clock") && secondsOf(options().seconds, clockShowsSeconds());

/** The header's text at `now`, and surface `l`'s today. */
function tickHeader(now = Date.now(), l = localNow()) {
  const d = new Date(now);
  clockSig.value = timeText(d, hourFormatOf(options().hours), { seconds: clockSeconds() });
  dateSig.value = formatNamedDate(d, "long", language);
  greetSig.value = greeting(d, l);
  const day = today0(now);
  if (l.today !== day) l.today = day;
}

function relativeLabel(at: number, now: number) {
  const r = relativeTime(at, now);
  switch (r.kind) {
    case "now":
      return t("panels.home.now");
    case "minutes":
      return t("panels.home.minutes", { n: r.n });
    case "hours":
      return t("panels.home.hours", { n: r.n });
    case "yesterday":
      return t("panels.home.yesterday");
    case "weekday":
      return formatWeekday(new Date(r.at), language);
    default:
      return formatNamedDate(new Date(r.at), "shortMonthDay", language);
  }
}

/**
 * What a surface's open panel holds: what it shows needs (homeNeeds), taken and let go as the user
 * switches blocks on and off, the output page's pollers, and the clocks that move its texts on.
 */
interface Held {
  media?: () => void;
  notes?: () => void;
  mixer?: () => void;
  status?: () => void;
  header?: ClockSubscription;
  rel?: ClockSubscription;
  position?: ClockSubscription;
}
const heldNow = panelState((): Held => ({}));

/** What the music card shows: the session now, or the last one while the card closes. */
interface Track {
  title: string;
  artist: string;
  app: string;
  art: string;
  playing: boolean;
  duration: number;
}

/**
 * A surface's toast list and timeline (panelState: the dock's popup, the settings preview), made
 * while that surface draws or its acquire runs: the rows and their exits, the aim of presses on
 * them, Clear all, the scroll and the heights measured, the card's last track and the timeline's
 * drag. A handler acts on the surface it was drawn on, read while drawing (outside a drawing a call
 * is the popup's). Only the dock's popup reaches Action Center and the player: a preview shows them.
 */
function newList() {
  const work = signal(900);
  const topHeight = signal(0);
  const sizesRev = signal(0);
  const capHeight = computed(() => {
    const own = panelLook("home").maxHeight;
    return own ? Math.min(own, work.value) : panelCap(work.value);
  });
  const L = {
    /** The surface's own state (localNow). */
    l: localNow(),
    real: panelOnDock(),
    /** The rows' state, by toast id, made the first time a row is drawn: clear all sends each away in turn. */
    rows: new Map<number, RowParts & RowApi>(),
    /** What a click on the list acts on: the row that was under the pointer, still, when it went down. */
    aim: createAimGuard(),
    clickGuard: createClickGuard(500),
    /** Toasts leaving (their swipe or X) that Action Center still holds. */
    outgoing: new Set<number>(),
    /** Toasts being opened as the panel closes: the list (their targets) is held until each is open and dismissed. */
    opening: createInFlight(),
    topUpTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    clearCall: null as (() => Promise<boolean>) | null,
    scrolled: { offset: 0, viewport: 0, content: 0 },
    topFade: signal<Gradient | undefined>(undefined),
    bottomFade: signal<Gradient | undefined>(undefined),
    /** The work area's height of the dock's screen, set as it opens. */
    work,
    aroundList: { above: 0, below: 0 },
    topHeight,
    rowSizes: new Map<number, number>(),
    drawnOrder: [] as number[],
    sizesRev,
    sizesQueued: false,
    /** The list's height bound: the panel's height at most (panelCap from the work area, or the user's maximum) less the page around the list, or the user's number of rows. */
    listHeight: undefined as unknown as ReturnType<typeof computed<number>>,
    /** Each Grow's content height as last measured, by its id. */
    grown: new Map<string, number>(),
    lastTrack: null as Track | null,
    fillRun: { key: "", from: 0, ms: 0 },
    /** The seek bar's thumb while dragged (0–1), else -1. */
    scrub: signal(-1),
    positionSig: signal("0:00"),
  };
  L.listHeight = computed(() => {
    const room = Math.max(LIST_MIN, capHeight.value - SURFACE - topHeight.value - 2);
    const items = options().maxItems;
    if (!items) return room;
    void sizesRev.value;
    return listCapOf(items, room, (n) => firstRows(L, n));
  });
  return L;
}
type List = ReturnType<typeof newList>;
const listNow = panelState(newList);

/** The toasts listed and counted: none from a muted app. */
const shownItems = () => shownToasts(notifications.items, options().mutedApps);

/** The times shown: the first `shown` rows'. */
const drawnTimes = (shown = local.shown) => toRaw(shownItems()).slice(0, shown).map((item) => item.at);

function samplePosition(L = listNow()) {
  if (L.scrub.peek() < 0) L.positionSig.value = clockText(mediaPosition());
}

/** A press on the player's controls: only on the dock's popup (a preview shows the player). */
const onPlayer = (L: List, run: () => void) => () => {
  if (L.real) run();
};

// ---------- notifications ----------

interface RowApi {
  leave(delay: number, done: () => void): void;
  restore(): void;
}

const animates = () => !viewport().reducedMotion && panelLookNow().motion !== "none";
const out = (): MotionTransitions => ({ transform: { duration: ms(210), easing: "easeIn" }, opacity: { duration: ms(210), easing: "easeIn" } });
const HELD: MotionTransitions = {};
const back = (): MotionTransitions => ({ transform: lm(220, 380, 0.5), opacity: { duration: ms(160), easing: "easeOut" } });
const collapse = (): MotionTransitions => ({ height: lm(200, 340, 0) });

/** What reaches Action Center (services/notifications.ts); the screenshot harness puts its demo store's in their place. */
const actionCenter = { dismiss: dismissNotification, clear: clearNotifications, open: openNotification };
/** What a preview's list asks of Action Center: nothing changes there (it only shows the toasts). */
const shownOnly = { dismiss: async (_id: number) => false, clear: async () => false, open: async (_id: number) => false };
/** What surface `L`'s list reaches: Action Center from the dock's popup, nothing from a preview. */
const centerOf = (L: List) => (L.real ? actionCenter : shownOnly);

/** How long the rows take to settle once they move: a row closing (collapse's spring), a group opening, a toast arriving. */
const MOVE_MS = 380;
/** A scroll's rows count as moving until this long after its last step. */
const SCROLL_STILL_MS = 150;

/** Surface `L`'s rows under the pointer move: a click on one counts only if aimed before (its aim), and Clear all waits a double-click time. */
function listMoves(L: List, ms: number) {
  L.aim.moves(performance.now(), ms);
  L.clickGuard.moved(Date.now());
}

/** A click from the keyboard or assistive technology acts on its item; one from the pointer, only on the row of surface `L` it was aimed at. */
const aimed = (L: List, key: string, clickCount: number) => clickCount === 0 || L.aim.accepts(key);

/** Toasts swiped or closed (a closed group's all at once): away from Action Center once the row slid out and closed; the row back in place if Windows kept its own. */
async function finishDismiss(L: List, ids: readonly number[], api: RowApi) {
  const gone = await Promise.all(ids.map((id) => centerOf(L).dismiss(id).catch(() => false)));
  L.clickGuard.moved(Date.now());
  for (const id of ids) L.outgoing.delete(id);
  if (!gone[0]) api.restore();
}

/** How long after a removal the toasts it moved up into the page are drawn: the frame that removes one builds no new row. */
const TOP_UP_MS = 300;

function topUpSoon(L: List) {
  L.topUpTimer ??= setTimeout(() => {
    L.topUpTimer = undefined;
    L.l.topUp++;
  }, TOP_UP_MS);
}

/** What Clear all asks of Action Center once its rows have left (clearPlan), taken once: by its last row, or by the panel closing first. */
const takeClear = (L: List) => {
  const call = L.clearCall;
  L.clearCall = null;
  return call ? call().catch(() => false) : null;
};

/** The toasts listed when it was clicked go; a muted app's, and any toast that arrived meanwhile, stay (clearPlan). */
function clearAll(L: List) {
  const l = L.l;
  const shown = toRaw(shownItems());
  if (l.clearing || notifications.status !== "ok" || !shown.length) return;
  const ids = shown.map((item) => item.id);
  // Decided once its rows have left: what Action Center holds then.
  L.clearCall = () => {
    const plan = clearPlan(ids, toRaw(notifications.items), options().mutedApps);
    const center = centerOf(L);
    if (plan.all) return center.clear();
    return Promise.all(plan.ids.map((id) => center.dismiss(id).catch(() => false))).then((gone) => gone.every(Boolean));
  };
  l.clearing = true;
  const drawn = shown.map((item) => L.rows.get(item.id)).filter((api) => api !== undefined);
  let left = drawn.length;
  const done = async () => {
    if (--left > 0) return;
    const cleared = (await takeClear(L)) ?? false;
    if (!cleared) for (const api of drawn) api.restore();
    l.clearing = false;
    l.shown = PAGE;
    L.clickGuard.moved(Date.now());
  };
  if (!drawn.length) {
    left = 1;
    void done();
    return;
  }
  // One restyle for all the rows, not one per signal.
  batch(() => drawn.forEach((api, i) => api.leave(staggerDelay(i, drawn.length), () => void done())));
}

type Icon = ReturnType<typeof iconFor>;

/** A sender of Windows' own (Storage settings, Security, …): no app of its own to take an icon from. */
const systemSender = (aumid: string) => /^(Windows\.SystemToast\.|Microsoft\.Windows\.)/i.test(aumid);

let regGet: ((root: bigint, key: Uint8Array, value: Uint8Array, flags: number, type: null, data: Uint16Array | null, size: Uint32Array) => number) | undefined;
const registeredIcons = new Map<string, string>();

/**
 * The picture Windows draws on a sender's toasts when the sender registered one (HKCR\AppUserModelId\<id>
 * IconUri: Windows' own senders, as Storage settings), when it is a file; else "".
 */
function registeredIcon(aumid: string): string {
  let path = registeredIcons.get(aumid);
  if (path !== undefined) return path;
  path = "";
  try {
    regGet ??= dlopen("advapi32.dll", { RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" } }).symbols.RegGetValueW as never;
    const key = Buffer.from(`AppUserModelId\\${aumid}\0`, "utf16le");
    const name = Buffer.from("IconUri\0", "utf16le");
    const size = new Uint32Array([1024]);
    const data = new Uint16Array(512);
    // RRF_RT_REG_SZ: a REG_EXPAND_SZ comes back expanded (%SystemRoot%).
    if (regGet!(0x80000000n, key, name, 0x2, null, data, size) === 0) {
      // The size an expanded value reports can be the unexpanded one's: the string ends at its null.
      const value = Buffer.from(data.buffer, 0, size[0]!).toString("utf16le").split("\0")[0]!;
      if (/^[a-z]:\\/i.test(value) && existsSync(value)) path = value;
    }
  } catch (error) {
    console.error("[home] sender icon", error);
  }
  registeredIcons.set(aumid, path);
  return path;
}

/**
 * A toast's sender's icon: the one it registered for its toasts (a white glyph Windows draws on a
 * dark tile: inked for the white material), else its app's.
 */
function senderIcon(item: NotificationItem): Icon {
  const registered = item.aumid && !item.aumid.includes("!") ? registeredIcon(item.aumid) : "";
  if (registered) return onWhite() ? (inkedIcon(registered) ?? registered) : registered;
  return item.icon ? iconFor(item.icon, 28) : undefined;
}

/** The icon's tile; a closed group's has another tile behind it, as a stack. */
function AppIcon(props: { item: NotificationItem; icon: Icon; stacked: boolean; picture: boolean }) {
  const px = devicePx(28, true);
  const icon = props.icon;
  const face = props.picture && props.item.image ? (
    <View style={{ width: 40, height: 40, shrink: 0, position: "relative" }}>
      <Image src={props.item.image} width={40} height={40} fit="cover" style={{ radius: corner(10, 20) }} />
      {icon ? (
        <View style={{ position: "absolute", right: -3, bottom: -3, width: 20, height: 20, radius: corner(6, 10), background: onWhite() ? "#ffffff" : "#24262d", align: "center", justify: "center" }}>
          <Image src={icon} width={devicePx(14, true)} height={devicePx(14, true)} fit="contain" style={{ radius: 0 }} />
        </View>
      ) : null}
    </View>
  ) : (
    <View style={{ width: 40, height: 40, shrink: 0, radius: corner(10, 20), background: props.stacked ? (onWhite() ? "#eef1f6" : "#303238") : veil(0.06), align: "center", justify: "center" }}>
      {icon ? (
        <Image src={icon} width={px} height={px} fit="contain" style={{ radius: 0 }} />
      ) : systemSender(props.item.aumid) ? (
        <Glyph code={0xe770 /* System */} size={18} color={ui.muted} />
      ) : (
        <Text size={textSize(15)} weight={700} color={ui.muted}>
          {(props.item.app || "?").slice(0, 1).toUpperCase()}
        </Text>
      )}
    </View>
  );
  if (!props.stacked) return face;
  return (
    <View style={{ width: 40, height: 40, shrink: 0 }}>
      <View style={{ position: "absolute", left: 4, top: 4, width: 40, height: 40, radius: corner(10, 20), background: onWhite() ? "rgba(40,52,96,0.12)" : veil(0.12) }} />
      {face}
    </View>
  );
}

const line = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 } as const;

/** What a row moves with and answers: made once per row, so the drawn row is the same while its toast is. */
interface RowParts {
  /** undefined: as tall as its content, until measured. */
  height: ReturnType<typeof signal<number | undefined>>;
  shrink: ReturnType<typeof signal<MotionTransitions>>;
  motion: ReturnType<typeof signal<MotionTransitions>>;
  transform: ReturnType<typeof computed<{ x: number }>>;
  opacity: ReturnType<typeof computed<number>>;
  age: ReturnType<typeof computed<string>>;
  /** Toasts its closed group holds besides it, and the group (set as it is drawn). */
  more: number;
  group: string;
  closed(): void;
  /** Its content laid out `height` tall (the gap under it included). */
  measured(height: number): void;
  sized(width: number): void;
  /** A press on the row (or its X): what a click then acts on. */
  down(windowX: number): void;
  dragStart(): void;
  dragMove(x: number): void;
  dragEnd(x: number, cancelled: boolean): void;
  slid(): void;
  open(clickCount: number): void;
  dismiss(clickCount: number): void;
}

/** A toast's group: its sender; each toast its own while the user keeps them apart (grouping off). */
const groupKey = (item: NotificationItem) => (options().grouping ? item.aumid || item.app : `#${item.id}`);

/** Every toast of `group` listed, `first` first: what X or a swipe on a closed group sends away. */
function groupIds(group: string, first: number) {
  return [first, ...toRaw(shownItems()).flatMap((item) => (item.id !== first && groupKey(item) === group ? [item.id] : []))];
}

function openRowMenu(L: List, id: number) {
  L.l.menuFor = id;
}

function closeRowMenu(L: List) {
  if (L.l.menuFor) L.l.menuFor = 0;
}

/** "Mute this app": its toasts leave the list and the count (options' mutedApps); the settings' Panels page lets them back. */
function muteApp(L: List, aumid: string) {
  closeRowMenu(L);
  listMoves(L, MOVE_MS);
  updatePanel("home", (o) => (o.values.mutedApps.includes(aumid) ? o : setValue("home", o, "mutedApps", [...o.values.mutedApps, aumid])));
}

function openGroup(L: List, group: string) {
  closeRowMenu(L);
  if (!L.l.openGroups.includes(group)) L.l.openGroups = [...L.l.openGroups, group];
  listMoves(L, MOVE_MS);
}

function closeGroup(L: List, group: string) {
  L.l.openGroups = L.l.openGroups.filter((g) => g !== group);
  listMoves(L, MOVE_MS);
}

/** A row's X: its press is the row's (aim), so a click acts only on the row it was aimed at. */
function CloseButton(props: { label: string; onDown: (windowX: number) => void; onClick: (clickCount: number) => void }) {
  return (
    <Pressable
      aria-label={props.label}
      onPointerDown={(e) => props.onDown(e.windowX)}
      onClick={(e) => props.onClick(e.clickCount)}
      style={{
        width: 26,
        height: 26,
        radius: 13,
        align: "center",
        justify: "center",
        shrink: 0,
        cursor: "pointer",
        background: veil(0),
        hover: { background: veil(0.08) },
        active: { background: veil(0.05) },
        transition: { background: colourFade(130) },
      }}
    >
      <Glyph code={0xe711 /* Cancel */} size={11} color={ui.muted} />
    </Pressable>
  );
}

/**
 * A row's menu, from its right click: over the row (no window of its own, so the panel keeps the
 * focus), "Mute <app>" and a way out. Its press is aimed like the row's.
 */
function RowMenu(props: { item: NotificationItem }) {
  const item = props.item;
  const key = `mute:${item.id}`;
  const L = listNow();
  return (
    <Pressable
      aria-label={t("panels.home.closeMenu")}
      onClick={() => closeRowMenu(L)}
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: space(4), radius: corner(12, 22), direction: "row", align: "center", justify: "end", gap: 6, padding: { left: 10, right: 6 }, background: veil(0.04) }}
    >
      <Pressable
        id={`hp-mute-${item.id}`}
        aria-label={t("panels.home.muteApp", { app: item.app })}
        onPointerDown={() => L.aim.down(key, performance.now())}
        onClick={(e) => {
          if (aimed(L, key, e.clickCount)) muteApp(L, item.aumid);
        }}
        style={{ direction: "row", align: "center", gap: 6, height: 30, padding: { left: 10, right: 12 }, radius: 15, shrink: 1, minWidth: 0, cursor: "pointer", background: veil(0.08), hover: { background: veil(0.14) } }}
      >
        <Glyph code={0xe7ed /* RingerSilent */} size={14} color={ui.text} />
        <Text size={textSize(12.5)} weight={600} color={ui.text} style={line}>
          {t("panels.home.muteApp", { app: item.app })}
        </Text>
      </Pressable>
      <CloseButton label={t("panels.home.closeMenu")} onDown={() => {}} onClick={() => closeRowMenu(L)} />
    </Pressable>
  );
}

/** A group's rows coming in as it opens: each a little after the one above. */
const enterMotion = (delay: number): MotionTransitions => ({ opacity: { duration: ms(200), delay, easing: "easeOut" }, transform: { ...lm(220, 360, 0.3), delay } });

/**
 * One toast: icon or picture, its app and age, title and two lines; a click opens it, the X or a
 * sideways swipe sends it away. A closed group's newest stands for it, with "+N": a click opens
 * the group, the X or a swipe sends all of it away. Drawn from its props (memo), with its moving
 * parts kept by id (rowFor): a render of the panel for something else, or another row leaving, reuses it.
 */
const NoteRow = memo((p: { item: NotificationItem; icon: Icon; light: boolean; more: number; group: string; enter: number; look: string; lines: number; picture: boolean; menu: boolean }) => {
  const item = p.item;
  const L = listNow();
  const parts = rowFor(L, item);
  parts.more = p.more;
  parts.group = p.group;
  const text = `${item.title}${item.body ? `, ${item.body}` : ""}`;
  const count = p.more + 1;
  return (
    // As tall as its text (measured: `parts.height`, which a dismissal closes to 0).
    <View
      style={{ height: parts.height as never, overflow: "hidden", shrink: 0, position: "relative", transition: parts.shrink }}
      onTransitionEnd={(e) => {
        if (e.property === "height") parts.closed();
      }}
    >
      <View
        motionFrom={p.enter >= 0 && animates() ? { opacity: 0, transform: { y: -10 } } : undefined}
        onSize={(e) => parts.measured(e.borderBox.height)}
        style={{ opacity: 1, transform: { y: 0 }, padding: { bottom: space(4) }, shrink: 0, transition: p.enter >= 0 ? enterMotion(p.enter) : undefined }}
      >
        <Pressable
          id={`hp-note-${item.id}`}
          aria-label={p.more ? t("panels.home.groupLabel", { app: item.app, count, text }) : `${item.app}, ${text}`}
          aria-expanded={p.more ? false : undefined}
          draggable
          onSize={(e) => parts.sized(e.borderBox.width)}
          onPointerDown={(e) => parts.down(e.windowX)}
          onDragStart={() => parts.dragStart()}
          onDragMove={(e) => parts.dragMove(e.x)}
          onDragEnd={(e) => parts.dragEnd(e.x, e.cancelled)}
          onTransitionEnd={(e) => {
            if (e.property === "transform") parts.slid();
          }}
          onClick={(e) => parts.open(e.clickCount)}
          onContextMenu={(e) => {
            if (!item.aumid) return;
            e.preventDefault();
            openRowMenu(L, item.id);
          }}
          style={{
            direction: "row",
            align: "start",
            gap: 10,
            padding: { left: 8, right: 4, top: space(8), bottom: space(8) },
            radius: corner(12, 22),
            cursor: "pointer",
            background: veil(0),
            hover: { background: tone.hover() },
            transform: parts.transform,
            // Under its menu the row steps back.
            opacity: p.menu ? 0.12 : parts.opacity,
            transition: parts.motion,
          }}
        >
          <AppIcon item={item} icon={p.icon} stacked={p.more > 0} picture={p.picture} />
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Row style={{ align: "center", gap: 6, height: Math.max(16, Math.ceil(textSize(11.5) * 1.35)) }}>
              <Text size={textSize(11.5)} color={ui.muted} style={{ ...line, shrink: 1 }}>
                {item.app}
              </Text>
              {p.more ? (
                <View style={{ height: 16, padding: { left: 6, right: 6 }, radius: 8, background: veil(0.1), justify: "center", shrink: 0 }}>
                  <Text size={textSize(10.5)} weight={600} color={ui.text} style={numeric}>
                    {t("panels.home.groupMore", { n: p.more })}
                  </Text>
                </View>
              ) : null}
              <View style={{ flex: 1 }} />
              <Text size={textSize(11.5)} color={ui.muted} style={{ ...numeric, whiteSpace: "nowrap", shrink: 0 }}>
                {parts.age}
              </Text>
            </Row>
            <Text size={textSize(13)} weight={600} color={ui.text} style={{ ...line, lineHeight: 1.25 }}>
              {item.title}
            </Text>
            {item.body ? (
              <Text size={textSize(12)} color={ui.muted} style={{ lineClamp: p.lines, textOverflow: "ellipsis", overflow: "hidden", minWidth: 0, lineHeight: 1.3 }}>
                {item.body}
              </Text>
            ) : null}
          </View>
          <CloseButton
            label={p.more ? t("panels.home.dismissGroupLabel", { app: item.app, count }) : t("panels.home.dismissLabel", { app: item.app })}
            onDown={(x) => parts.down(x)}
            onClick={(clicks) => parts.dismiss(clicks)}
          />
        </Pressable>
      </View>
      {p.menu ? <RowMenu item={item} /> : null}
    </View>
  );
});

/** A row's signals and answers on surface `L`, made once per toast id while it is drawn there. */
function rowFor(L: List, first: NotificationItem): RowParts & RowApi {
  const known = L.rows.get(first.id);
  if (known) return known;
  const item = first;
  const key = String(item.id);
  /** Its height as laid out, the gap under it included (0 until measured). */
  let natural = 0;
  const dx = signal(0);
  let width = panelLookNow().width;
  let downX = 0;
  let downAt = 0;
  let leaving = false;
  /** The drag began on this row, aimed (aim): only then does it move it. */
  let dragging = false;
  /** What runs once the row has closed: the dismissal, or clear all's count. */
  let after: (() => void) | null = null;
  const runAfter = () => {
    const run = after;
    after = null;
    run?.();
  };
  const closeUp = () => {
    listMoves(L, MOVE_MS);
    row.shrink.value = animates() ? collapse() : {};
    row.height.value = 0;
    if (!animates()) runAfter();
  };
  const dismiss = (direction: number) => {
    if (leaving) return;
    const ids = row.more ? groupIds(row.group, item.id) : [item.id];
    for (const id of ids) L.outgoing.add(id);
    leaving = true;
    after = () => void finishDismiss(L, ids, row);
    if (!animates()) return closeUp();
    row.motion.value = out();
    dx.value = direction * (width + 24);
  };
  const row: RowParts & RowApi = {
    height: signal<number | undefined>(undefined),
    shrink: signal<MotionTransitions>({}),
    motion: signal<MotionTransitions>(HELD),
    transform: computed(() => ({ x: dx.value })),
    opacity: computed(() => Math.max(0, 1 - Math.abs(dx.value) / Math.max(1, width))),
    age: computed(() => relativeLabel(item.at, relNow.value)),
    more: 0,
    group: "",
    closed() {
      if (row.height.peek() === 0) runAfter();
    },
    measured(h) {
      natural = h;
      rowSized(L, item.id, h);
      // Lines, text size or density changed while it is open: the row takes its new height at once.
      if (leaving || row.height.peek() === h) return;
      row.shrink.value = {};
      row.height.value = h;
    },
    sized: (w) => (width = w),
    down(windowX) {
      downX = windowX;
      downAt = performance.now();
      L.aim.down(key, downAt);
    },
    dragStart() {
      dragging = !leaving && L.aim.accepts(key);
      if (dragging) row.motion.value = HELD;
    },
    dragMove(x) {
      if (dragging && !leaving) dx.value = x - downX;
    },
    dragEnd(x, cancelled) {
      if (!dragging || leaving) return;
      dragging = false;
      const moved = x - downX;
      if (!cancelled && swipeOutcome(moved, performance.now() - downAt, width) === "dismiss") return dismiss(Math.sign(moved) || 1);
      row.motion.value = back();
      dx.value = 0;
    },
    slid() {
      if (leaving && Math.abs(dx.peek()) > 0) closeUp();
    },
    open(clickCount) {
      if (leaving || !aimed(L, key, clickCount)) return;
      if (row.more) return openGroup(L, row.group);
      // A preview's toast opens nothing, and closes no panel.
      if (!L.real) return;
      // Asked before the close lets go of the list, which its target is read from.
      void L.opening.add(actionCenter.open(item.id).catch(() => false));
      closePanel();
    },
    dismiss(clickCount) {
      if (aimed(L, key, clickCount)) dismiss(1);
    },
    leave(delay, done) {
      if (leaving) return;
      leaving = true;
      after = done;
      if (!animates()) return closeUp();
      const o = out();
      row.motion.value = { transform: { ...o.transform!, delay }, opacity: { ...o.opacity!, delay } };
      dx.value = width + 24;
    },
    restore() {
      leaving = false;
      after = null;
      // Back to its height at once, as Grow grows: only its slide moves.
      row.shrink.value = {};
      row.height.value = natural || undefined;
      row.motion.value = animates() ? back() : HELD;
      dx.value = 0;
    },
  };
  L.rows.set(item.id, row);
  return row;
}

/** A small text button in a section's title row (Clear all): only a single click counts (its surface's createClickGuard). */
function TextButton(props: { id: string; label: string; aria: string; onClick: () => void; disabled?: boolean }) {
  const L = listNow();
  return (
    <Pressable
      id={props.id}
      aria-label={props.aria}
      disabled={props.disabled}
      onClick={(e) => {
        if (L.clickGuard.accepts(Date.now(), e.clickCount)) props.onClick();
      }}
      style={{
        height: 26,
        padding: { left: 10, right: 10 },
        radius: 13,
        justify: "center",
        cursor: "pointer",
        background: veil(0),
        hover: { background: veil(0.08) },
        active: { background: veil(0.05) },
        transition: { background: colourFade(130) },
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <Text size={textSize(12)} weight={600} color={legible(accent().fill)} style={{ whiteSpace: "nowrap" }}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** Where Do not disturb is read from (services/quiet.ts); the screenshot harness holds its demo store instead. */
const dndSource = { hold: () => quietPoller.acquire() };

/**
 * Do not disturb, while it shows: Windows keeps it in a WNF state that tells a program like this one
 * of no change, so it is read again each second (quietPoller), only while this switch is drawn.
 */
const DndSwitch = component(() => {
  onMount(() => dndSource.hold());
  return () => (
    <Row style={{ align: "center", gap: 6 }}>
      <Glyph code={0xe708 /* QuietHours */} size={14} color={quiet.dnd ? legible(accent().fill, MARK_CONTRAST) : ui.muted} />
      <Switch id="hp-dnd" label={t("panels.home.dnd")} checked={!!quiet.dnd} onChange={(on) => void setDnd(on)} />
    </Row>
  );
});

function NotificationsHeader() {
  // A muted app's toasts are neither listed nor counted.
  const count = shownItems().length;
  const ok = notifications.status === "ok";
  const L = listNow();
  return (
    <Row style={{ align: "center", gap: 8, minHeight: 30, padding: { left: 2 } }}>
      <Text size={textSize(14)} weight={600} color={ui.text} role="heading" aria-level={2}>
        {t("panels.home.notifications")}
      </Text>
      {ok && count ? (
        <View style={{ minWidth: 22, height: 20, radius: 10, padding: { left: 7, right: 7 }, background: veil(0.1), align: "center", justify: "center" }}>
          <Text size={textSize(11.5)} weight={600} color={ui.text} style={numeric}>
            {count > 999 ? "999+" : String(count)}
          </Text>
        </View>
      ) : null}
      <View style={{ flex: 1 }} />
      {dndShown(options().dndSwitch, quiet.canSetDnd, quiet.dnd) ? <DndSwitch /> : null}
      {ok && count ? <TextButton id="hp-clear" label={t("panels.home.clearAll")} aria={t("panels.home.clearAllLabel", { count })} disabled={local.clearing} onClick={() => clearAll(L)} /> : null}
    </Row>
  );
}

/** The ids a unit draws a row for: an open group's every toast, else its newest. */
const unitIds = (unit: ToastUnit<NotificationItem>) => (unit.open ? unit.items : unit.items.slice(0, 1)).map((item) => item.id);

function NotificationsBody() {
  const L = listNow();
  const s = notifications.status;
  const items = s === "ok" || s === "loading" ? shownItems() : [];
  const units = groupToasts(toRaw(items), groupKey, new Set(local.openGroups));
  // During the entrance only what fills a panel's first screen: the rest of the page joins once it has opened.
  let drawn = units.slice(0, unitsToDraw(units, local.settled ? local.shown : Math.min(local.shown, OPEN_ROWS)));
  // A row no longer drawn lets go of its state.
  const hadRows = L.rows.size > 0;
  const kept = new Set(drawn.flatMap(unitIds));
  let dropped = false;
  for (const id of L.rows.keys())
    if (!kept.has(id)) {
      L.rows.delete(id);
      L.rowSizes.delete(id);
      dropped = true;
    }
  // Its bump draws the rows a removal held back: building them (~2 ms) waits until the removal is drawn.
  void local.topUp;
  if (dropped) {
    let end = drawn.length;
    while (end > 0 && !unitIds(drawn[end - 1]!).some((id) => L.rows.has(id))) end--;
    if (end > 0 && end < drawn.length) {
      drawn = drawn.slice(0, end);
      topUpSoon(L);
    }
  }
  // A toast arriving (or a group's newest changing) moves the rows under the pointer.
  if (hadRows && drawn.some((unit) => !L.rows.has(unit.items[0]!.id))) listMoves(L, MOVE_MS);
  if (s === "denied")
    return (
      <Card>
        <EmptyState
          glyph={0xe72e /* Lock */}
          title={t("panels.home.denied")}
          text={t("panels.home.deniedText")}
          action={<PanelButton id="hp-privacy" label={t("panels.home.deniedButton")} glyph={0xe713} onClick={() => (closePanel(), void openUri("ms-settings:privacy-notifications"))} />}
        />
      </Card>
    );
  if (s === "unavailable")
    return (
      <Card>
        <EmptyState
          glyph={0xe7ba /* Warning */}
          title={t("panels.home.unavailable")}
          text={t("panels.home.unavailableText")}
          action={<PanelButton id="hp-center" label={t("panels.home.unavailableButton")} glyph={0xea8f} onClick={() => (closePanel(), openNotificationCenter())} />}
        />
      </Card>
    );
  if (!items.length) {
    if (s !== "ok")
      return (
        <View style={{ height: 64, align: "center", justify: "center" }}>
          <Text size={textSize(12)} color={ui.muted}>
            {t("panels.home.loading")}
          </Text>
        </View>
      );
    return (
      <Card>
        <EmptyState glyph={0xea8f /* Ringer */} title={t("panels.home.empty")} text={t("panels.home.emptyText")} />
      </Card>
    );
  }
  const o = options();
  // What the rows' size follows: their lines, the text size and the density.
  const look = `${o.lines}|${textSize(12)}|${space(8)}`;
  const toast = (item: NotificationItem, more: number, group: string, enter: number): ListRow => ({
    kind: "toast",
    item,
    icon: senderIcon(item),
    more,
    group,
    enter,
    look,
    lines: o.lines,
    picture: o.pictures,
    menu: local.menuFor === item.id,
  });
  const list: ListRow[] = [];
  for (const unit of drawn) {
    const newest = unit.items[0]!;
    if (!unit.open) {
      list.push(toast(newest, unit.items.length - 1, unit.key, -1));
      continue;
    }
    list.push({ kind: "head", group: unit.key, app: newest.app, n: unit.items.length });
    unit.items.forEach((item, i) => list.push(toast(item, 0, unit.key, i ? Math.min(i, 8) * 30 : -1)));
  }
  const order = list.map((row) => (row.kind === "head" ? -1 : row.item.id));
  if (order.length !== L.drawnOrder.length || order.some((id, i) => id !== L.drawnOrder[i])) {
    L.drawnOrder = order;
    sizesChanged(L);
  }
  const shownCount = drawn.reduce((n, unit) => n + unit.items.length, 0);
  return <NotificationList rows={list} restUnits={units.length - drawn.length} restItems={items.length - shownCount} more={!local.clearing && local.settled} light={onWhite()} />;
}

/** What the list draws, in order: toasts (a closed group's newest with how many more), and an open group's title row. */
type ListRow =
  | { kind: "toast"; item: NotificationItem; icon: Icon; more: number; group: string; enter: number; look: string; lines: number; picture: boolean; menu: boolean }
  | { kind: "head"; group: string; app: string; n: number };

const sameRow = (a: ListRow, b: ListRow) => {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return Object.keys(x).every((k) => x[k] === y[k]);
};
const sameRows = (a: readonly ListRow[], b: readonly ListRow[]) => a.length === b.length && a.every((row, i) => sameRow(row, b[i]!));

/** An open group's title row: its app and "Show less". */
function GroupHead(p: { group: string; app: string; n: number }) {
  const key = `group:${p.group}`;
  const a = accent();
  const L = listNow();
  return (
    <Row style={{ align: "center", gap: 8, minHeight: 32, padding: { left: 10, right: 2 }, shrink: 0 }}>
      <Text size={textSize(12.5)} weight={600} color={ui.text} style={{ ...line, flex: 1 }} role="heading" aria-level={3}>
        {p.app}
      </Text>
      <Pressable
        aria-label={t("panels.home.showLessLabel", { app: p.app })}
        aria-expanded
        onPointerDown={() => L.aim.down(key, performance.now())}
        onClick={(e) => {
          if (aimed(L, key, e.clickCount)) closeGroup(L, p.group);
        }}
        style={{
          direction: "row",
          align: "center",
          gap: 5,
          height: 24,
          padding: { left: 9, right: 9 },
          radius: 12,
          cursor: "pointer",
          background: veil(0),
          hover: { background: veil(0.08) },
          active: { background: veil(0.05) },
          transition: { background: colourFade(130) },
        }}
      >
        <Text size={textSize(11.5)} weight={600} color={legible(a.fill)} style={{ whiteSpace: "nowrap" }}>
          {t("panels.home.showLess")}
        </Text>
        <Glyph code={0xe70e /* ChevronUp */} size={9} color={legible(a.fill, MARK_CONTRAST)} />
      </Pressable>
    </Row>
  );
}

/** The list's edges fade where there is more to scroll to (a mask on each edge: the CPU renderer's masks take one ramp each). */
const FADE_PX = "18px" as const;
const TOP_FADE: Gradient = { type: "linear", to: "bottom", stops: [{ color: "transparent", offset: "0px" }, { color: "black", offset: FADE_PX }] };
const BOTTOM_FADE: Gradient = { type: "linear", to: "top", stops: [{ color: "transparent", offset: "0px" }, { color: "black", offset: FADE_PX }] };

function fadeEdges(L: List) {
  const s = L.scrolled;
  const top = s.offset > 1 ? TOP_FADE : undefined;
  const bottom = s.content - s.viewport - s.offset > 1 ? BOTTOM_FADE : undefined;
  if (L.topFade.peek() !== top) L.topFade.value = top;
  if (L.bottomFade.peek() !== bottom) L.bottomFade.value = bottom;
}

/** The panel's surface around its page: menu/panel.tsx's padding (14 above and below) and border. */
const SURFACE = 30;
const LIST_MIN = 150;

/** Surface `L`'s drawn rows' heights or order changed (an open group's title row as -1): a list of `maxItems` items is as tall as its first ones. */
function sizesChanged(L: List) {
  if (L.sizesQueued || !options().maxItems) return;
  L.sizesQueued = true;
  queueMicrotask(() => {
    L.sizesQueued = false;
    L.sizesRev.value++;
  });
}
function rowSized(L: List, id: number, height: number) {
  if (L.rowSizes.get(id) === height) return;
  L.rowSizes.set(id, height);
  sizesChanged(L);
}
const GROUP_HEAD = 32;
function firstRows(L: List, items: number) {
  let sum = 0;
  let count = 0;
  for (const id of L.drawnOrder) {
    if (count >= items) break;
    if (id < 0) sum += GROUP_HEAD;
    else {
      sum += L.rowSizes.get(id) ?? rowFull(true);
      count++;
    }
  }
  return sum;
}

/** The work area's height (logical px) of the screen the dock is on. */
function workHeight() {
  const { work } = monitorOf(DockWindow.handle() ?? (0 as unknown as HWND));
  return (work.bottom - work.top) / systemScale();
}

/** Surface `L`'s page above or below the list was measured (`part`): the list keeps what is left. */
function aroundSized(L: List, part: "above" | "below", height: number) {
  L.aroundList[part] = height;
  const total = L.aroundList.above + L.aroundList.below;
  // The music card came or went: the list moved under the pointer.
  if (L.topHeight.peek() && total !== L.topHeight.peek()) listMoves(L, MOVE_MS);
  L.topHeight.value = total;
}

/** The list's scroll area: its height bound (listHeight), its edges faded while there is more beyond them. */
function ListScroll(props: { children?: Child }) {
  const L = listNow();
  const s = L.scrolled;
  return (
    // undefined: no mask (the style's type has no \"none\" for a bound value).
    <View style={{ maskImage: L.topFade as never }}>
      <View style={{ maskImage: L.bottomFade as never }}>
        <Scroll
          id="hp-list"
          style={{ maxHeight: L.listHeight }}
          onSize={(e) => {
            s.viewport = e.borderBox.height;
            fadeEdges(L);
          }}
          onScroll={(offset) => {
            if (offset !== s.offset) {
              listMoves(L, SCROLL_STILL_MS);
              closeRowMenu(L);
            }
            s.offset = offset;
            fadeEdges(L);
          }}
        >
          <View
            onSize={(e) => {
              s.content = e.borderBox.height;
              fadeEdges(L);
            }}
            style={{ padding: 4, shrink: 0 }}
          >
            {props.children}
          </View>
        </Scroll>
      </View>
    </View>
  );
}

/** The rows drawn and "show more": reused while the toasts, their icons and the material are the same (a clock or the header changing draws none of it). */
const NotificationList = memo(
  (p: { rows: ListRow[]; restUnits: number; restItems: number; more: boolean; light: boolean }) => {
    const l = localNow();
    const h = heldNow();
    return (
      <Card padding={0} gap={0}>
        <ListScroll>
          {p.rows.map((row) =>
            row.kind === "head" ? (
              <GroupHead key={`group:${row.group}`} group={row.group} app={row.app} n={row.n} />
            ) : (
              <NoteRow
                key={row.item.id}
                item={row.item}
                icon={row.icon}
                light={p.light}
                more={row.more}
                group={row.group}
                enter={row.enter}
                look={row.look}
                lines={row.lines}
                picture={row.picture}
                menu={row.menu}
              />
            ),
          )}
          {p.restUnits > 0 && p.more ? (
            <RowItem
              id="hp-more"
              icon={0xe70d /* ChevronDown */}
              title={t("panels.home.showMore", { count: Math.min(PAGE, p.restUnits) })}
              subtitle={t("panels.home.moreLeft", { count: p.restItems })}
              onClick={() => {
                l.shown = l.shown + PAGE;
                h.rel?.update();
              }}
            />
          ) : null}
        </ListScroll>
      </Card>
    );
  },
  (a, b) => sameRows(a.rows, b.rows) && a.restUnits === b.restUnits && a.restItems === b.restItems && a.more === b.more && a.light === b.light,
);

// ---------- height that follows its content ----------

const fade = (): MotionTransitions => ({ opacity: { duration: ms(180), easing: "easeOut" } });
const shrinkMotion = (): MotionTransitions => ({ height: lm(220, 380, 0.15), ...fade() });

/**
 * A box whose height follows its content's once the entrance is over (a toast arriving or leaving,
 * the music card coming and going); `open: false` closes it to nothing, and `onClosed` runs once it
 * is closed: at the end of its shrink, or at once when nothing moves (reduced motion, animation
 * "None", the entrance, no height to shrink from, closed from the start). It grows at once and only a
 * shrink moves: the panel's window follows a height moving upward on every frame (menu/panel.tsx).
 * Until the entrance is over it takes its content's height as is. That height is kept for its
 * surface and id (newList's grown): an opening draws the surface again over the native nodes Tarve
 * keeps by id, and a content laid out as before sends the new box no size event.
 */
const Grow = component<{ id: string; open: boolean; children?: Child; onClosed?: () => void }>((first) => {
  const L = listNow();
  const known = L.grown.get(first.id);
  const height = signal(known ?? 0);
  const measured = signal(known !== undefined);
  const motion = signal<MotionTransitions>(fade());
  const sized = (h: number) =>
    batch(() => {
      motion.value = h < height.peek() ? shrinkMotion() : fade();
      height.value = h;
      measured.value = true;
      L.grown.set(first.id, h);
    });
  let wasOpen = first.open;
  if (!wasOpen) queueMicrotask(() => first.onClosed?.());
  return (props) => {
    const follows = local.settled;
    const moves = follows && animates();
    if (wasOpen && !props.open && !(moves && measured.peek() && height.peek() > 0)) queueMicrotask(() => props.onClosed?.());
    wasOpen = props.open;
    return (
      <View
        id={props.id}
        onTransitionEnd={(e) => {
          if (e.property === "height" && !props.open) props.onClosed?.();
        }}
        style={{
          // Unmeasured: its content's height as is, until a size event comes.
          height: !props.open ? 0 : follows && measured.value ? height : undefined,
          opacity: props.open ? 1 : 0,
          overflow: "hidden",
          shrink: 0,
          transition: moves ? (props.open ? motion : shrinkMotion()) : undefined,
        }}
      >
        <View onSize={(e) => sized(e.borderBox.height)} style={{ shrink: 0 }}>
          {props.children}
        </View>
      </View>
    );
  };
});

// ---------- music ----------

const asked = new Set<string>();
// Each new track's cover is made at the card's size when it arrives (picture-color.ts), not when the panel opens.
wantCoverSize(ART);

/**
 * The cover's colour (only for a card in the cover's colour) and picture, read once the entrance is
 * over: a cover still being made would draw the panel again as each part lands.
 */
function cover(url: string, tinted: boolean) {
  if (!url) return { colour: null as RGB | null, picture: undefined };
  if (!local.settled && !asked.has(url)) return { colour: null, picture: undefined };
  asked.add(url);
  return { colour: tinted ? coverColour(url) : null, picture: coverPicture(url, ART) };
}

function accentRgb(): RGB {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(panelLookNow().accent ?? taskbarPrefs.accent);
  return hex ? (hex.slice(1).map((h) => parseInt(h, 16)) as RGB) : [0, 120, 212];
}

/** The card in the panel's own tones, for a user who keeps it out of the cover's colour (coverTint off). */
function plainTint(): Tint {
  const a = accent();
  return {
    from: [0, 0, 0],
    to: [0, 0, 0],
    background: tone.card(),
    ink: ui.text,
    muted: ui.muted,
    rail: veil(0.16),
    fill: a.fill,
    disc: a.fill,
    discInk: a.ink,
    hover: veil(0.1),
  };
}

const playing = () => media.active && !!media.title;

function TransportButton(props: { id: string; glyph: number; label: string; onClick: () => void; ink: string; hover: string; size?: number; disabled?: boolean }) {
  const size = props.size ?? 36;
  return (
    <Pressable
      id={props.id}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={pageAct(() => props.onClick())}
      style={{
        width: size,
        height: size,
        radius: size / 2,
        align: "center",
        justify: "center",
        shrink: 0,
        cursor: props.disabled ? "default" : "pointer",
        opacity: props.disabled ? 0.4 : 1,
        background: "rgba(0,0,0,0)",
        hover: props.disabled ? undefined : { background: props.hover },
        active: props.disabled ? undefined : { transform: { scale: 0.92 } },
        transition: { background: colourFade(130), transform: lm(90, 260, 0.4) },
      }}
    >
      <Glyph code={props.glyph} size={Math.round(size * 0.42)} color={props.ink} />
    </Pressable>
  );
}

/** The timeline: its fill runs on one linear animation from each sample of the session to the end of the track; a click or a drag seeks where the session allows it (on the dock's popup). */
function Timeline(props: { rail: string; fill: string; ink: string; muted: string }) {
  const duration = media.duration;
  if (!duration) return <View style={{ height: 6 }} />;
  const seekable = mediaSeek.enabled && mediaSeek.app === media.app;
  const L = listNow();
  const l = L.l;
  const { scrub, positionSig } = L;
  const seek = (seconds: number) => (L.real ? seekMedia(seconds) : Promise.resolve(false));
  const width = l.track;
  const now = Date.now();
  const at = Math.min(duration, media.position + (media.playing ? (now - media.sampledAt) / 1000 : 0));
  const px = width ? (at / duration) * width : 0;
  const key = `${media.app}|${media.title}|${media.sampledAt}|${media.playing}|${width}|${duration}`;
  // The fill's run from the last sample of the session: kept while the sample is the same, so a render meanwhile lets it run on.
  if (L.fillRun.key !== key) L.fillRun = { key, from: px, ms: Math.max(0, (duration - at) * 1000) };
  const fillRun = L.fillRun;
  const run = media.playing && width > 0 && fillRun.ms > 0;
  const thumbX = computed(() => (scrub.value >= 0 ? scrub.value * width : -100));
  const scrubbing = computed(() => (scrub.value >= 0 ? 1 : 0));
  const playedOpacity = computed(() => (scrub.value >= 0 ? 0 : 1));
  const scrubWidth = computed(() => Math.max(0, scrub.value) * width);
  let offset = 0;
  let dragged = false;
  const pick = (x: number) => Math.max(0, Math.min(1, width ? x / width : 0));
  const keys = createRef();
  return (
    <View style={{ gap: 3 }}>
      <SliderKeys
        id="hp-seek"
        keys={keys}
        label={t("panels.home.seek")}
        value={Math.round(at)}
        min={0}
        max={Math.round(duration)}
        step={5}
        valueText={(position) => t("panels.home.seekText", { position: clockText(position), duration: clockText(duration) })}
        disabled={!seekable}
        now={mediaPosition}
        onStep={seek}
        radius={7}
      >
        <Pressable
          focusable={false}
          aria-hidden
          disabled={!seekable}
          draggable={seekable}
          onSize={(e) => {
            if (Math.abs(l.track - e.borderBox.width) > 0.5) l.track = e.borderBox.width;
          }}
          onPointerDown={(e) => {
            if (!seekable || e.button !== 0) return;
            keys.current?.focus();
            offset = e.windowX - e.x;
            scrub.value = pick(e.x);
            positionSig.value = clockText(scrub.peek() * duration);
          }}
          onDragStart={() => (dragged = true)}
          onDragMove={(e) => {
            scrub.value = pick(e.x - offset);
            positionSig.value = clockText(scrub.peek() * duration);
          }}
          onDragEnd={(e) => {
            const f = scrub.peek();
            scrub.value = -1;
            if (!e.cancelled && f >= 0) void seek(f * duration);
            samplePosition(L);
          }}
          onClick={(e) => {
            scrub.value = -1;
            if (dragged) {
              dragged = false;
              return;
            }
            if (seekable && e.clickCount > 0) void seek(seekAt(e.x, width, duration));
            samplePosition(L);
          }}
          style={{ height: 14, justify: "center", cursor: seekable ? "pointer" : "default", position: "relative" }}
        >
          <View style={{ height: 4, radius: 2, background: props.rail, overflow: "hidden", position: "relative" }}>
            <View
              id="hp-fill"
              style={{
                width: run ? width : px,
                height: 4,
                radius: 2,
                background: props.fill,
                opacity: playedOpacity,
                animation: run ? { from: { width: fillRun.from }, to: { width }, duration: fillRun.ms, easing: "linear" } : undefined,
              }}
            />
            <View style={{ position: "absolute", left: 0, top: 0, height: 4, radius: 2, width: scrubWidth, background: props.fill, opacity: scrubbing }} />
          </View>
          {seekable ? (
            <View style={{ position: "absolute", top: 2, left: thumbX, width: 10, height: 10, radius: 5, margin: { left: -5 }, background: props.ink, opacity: scrubbing }} />
          ) : null}
        </Pressable>
      </SliderKeys>
      <Row style={{ justify: "between" }}>
        <Text id="hp-position" size={textSize(11)} color={props.muted} style={numeric}>
          {positionSig}
        </Text>
        <Text size={textSize(11)} color={props.muted} style={numeric}>
          {clockText(duration)}
        </Text>
      </Row>
    </View>
  );
}

/** The card's state as one key: the drawn card (MusicCardView) is reused while it is the same. */
function MusicCard() {
  const L = listNow();
  const live = playing();
  if (live) L.lastTrack = { title: media.title, artist: media.artist, app: media.app, art: media.art, playing: media.playing, duration: media.duration };
  const track = L.lastTrack;
  if (!track) return null;
  if (live) {
    // A new player or track: whether it seeks, and its time now.
    const h = heldNow();
    queueMicrotask(() => {
      refreshSeekable();
      h.position?.update();
      samplePosition(L);
    });
  }
  const tinted = options().coverTint;
  const { colour, picture } = cover(track.art, tinted);
  const base = !tinted ? null : (colour ?? (track.art ? null : iconColour(playerPath(track.app), 32)));
  const icon = playerIcon(track.app, 16);
  const big = track.art ? undefined : playerIcon(track.app, 40);
  // "" until Start's name is read (off the thread): the card shows it once it is in, in a row of its own height.
  const name = sourceName(track.app);
  const v = [
    tinted,
    visibleIds("home", "music").join(","),
    textSize(15),
    space(12),
    panelLookNow().accent,
    track.title,
    track.artist,
    track.app,
    name,
    track.art.length,
    live,
    media.playing,
    media.position,
    media.sampledAt,
    media.duration,
    media.sources.length,
    mediaSeek.enabled,
    mediaSeek.app,
    local.track,
    base?.join(","),
    onWhite(),
    taskbarPrefs.accent,
  ].join("|");
  return <MusicCardView v={v} track={track} name={name} live={live} picture={picture} base={base} icon={icon} big={big} />;
}

const MusicCardView = memo(
  (p: { v: string; track: Track; name: string; live: boolean; picture: ReturnType<typeof coverPicture>; base: RGB | null; icon: Icon; big: Icon }) => {
  const { track, name, live, picture, icon } = p;
  const tint = options().coverTint ? coverTint(p.base ?? accentRgb(), onWhite()) : plainTint();
  const many = media.sources.length > 1;
  const parts = visibleIds("home", "music");
  const L = listNow();
  const toPlayer = onPlayer(L, () => (closePanel(), openPlayer()));
  // A part left out keeps its room: the transport buttons stay in the middle.
  const slot = <View style={{ width: 32, shrink: 0 }} />;
  return (
    <View
      id="hp-music"
      style={{
        radius: corner(16, 24),
        padding: space(12),
        gap: space(8),
        background: tint.background,
        borderWidth: 1,
        borderColor: onWhite() ? "rgba(255,255,255,0.7)" : veil(0.06),
        transition: { background: colourFade(320) },
      }}
    >
      <Row style={{ gap: 12, align: "center" }}>
        <Pressable id="hp-art" aria-label={t("panels.home.openPlayer", { name })} onClick={pageAct(toPlayer)} style={{ cursor: "pointer", radius: corner(10, ART / 2), shrink: 0 }}>
          {picture ? (
            <Image src={picture} width={ART} height={ART} fit="cover" style={{ radius: corner(10, ART / 2) }} motionFrom={{ opacity: 0 }} />
          ) : (
            <View style={{ width: ART, height: ART, radius: corner(10, ART / 2), background: tint.hover, align: "center", justify: "center" }}>
              {p.big ? <Image src={p.big} width={40} height={40} fit="contain" style={{ radius: 0 }} /> : <Glyph code={0xe8d6 /* MusicNote */} size={28} color={tint.muted} />}
            </View>
          )}
        </Pressable>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={textSize(15)} weight={650} color={tint.ink} style={line}>
            {track.title}
          </Text>
          {track.artist ? (
            <Text size={textSize(12.5)} color={tint.muted} style={line}>
              {track.artist}
            </Text>
          ) : null}
          {parts.includes("player") ? (
            <Pressable
              id="hp-players"
              aria-label={many ? t("panels.home.choosePlayer") : name}
              onClick={pageAct(() => (many ? showPage("players") : toPlayer()))}
              style={{ direction: "row", align: "center", gap: 6, minHeight: 22, alignSelf: "start", padding: { left: 6, right: 6 }, margin: { left: -6, top: 2 }, radius: 11, cursor: "pointer", background: "rgba(0,0,0,0)", hover: { background: tint.hover }, maxWidth: "100%" }}
            >
              {icon ? <Image src={icon} width={devicePx(14, true)} height={devicePx(14, true)} fit="contain" style={{ radius: 0 }} /> : null}
              <Text size={textSize(11.5)} color={tint.muted} style={line}>
                {name}
              </Text>
              {many ? <Glyph code={0xe70d /* ChevronDown */} size={10} color={tint.muted} /> : null}
            </Pressable>
          ) : null}
        </View>
      </Row>
      {parts.includes("timeline") ? <Timeline rail={tint.rail} fill={tint.ink} ink={tint.ink} muted={tint.muted} /> : null}
      <Row style={{ align: "center", justify: "between" }}>
        {parts.includes("output") ? (
          <TransportButton id="hp-output" glyph={0xe7f5 /* Speakers */} label={t("panels.home.output")} ink={tint.ink} hover={tint.hover} size={32} onClick={pageAct(openOutputPage)} />
        ) : (
          slot
        )}
        <Row style={{ align: "center", gap: 10 }}>
          <TransportButton id="hp-prev" glyph={0xe892 /* Previous */} label={t("panels.home.previous")} ink={tint.ink} hover={tint.hover} disabled={!live} onClick={onPlayer(L, () => mediaControls.previous())} />
          <Pressable
            id="hp-play"
            aria-label={media.playing ? t("panels.home.pause") : t("panels.home.play")}
            disabled={!live}
            onClick={onPlayer(L, () => mediaControls.playPause())}
            style={{
              width: 44,
              height: 44,
              radius: 22,
              align: "center",
              justify: "center",
              cursor: "pointer",
              background: tint.disc,
              hover: { transform: { scale: 1.05 } },
              active: { transform: { scale: 0.93 } },
              transition: { transform: lm(110, 280, 0.5), background: colourFade(320) },
            }}
          >
            <Glyph code={media.playing && live ? 0xe769 /* Pause */ : 0xe768 /* Play */} size={18} color={tint.discInk} />
          </Pressable>
          <TransportButton id="hp-next" glyph={0xe893 /* Next */} label={t("panels.home.next")} ink={tint.ink} hover={tint.hover} disabled={!live} onClick={onPlayer(L, () => mediaControls.next())} />
        </Row>
        {parts.includes("openPlayer") ? (
          <TransportButton id="hp-open-player" glyph={0xe8a7 /* OpenInNewWindow */} label={t("panels.home.openPlayer", { name })} ink={tint.ink} hover={tint.hover} size={32} onClick={toPlayer} />
        ) : (
          slot
        )}
      </Row>
    </View>
  );
  },
  (a, b) => a.v === b.v && a.picture === b.picture && a.icon === b.icon && a.big === b.big,
);

function openOutputPage() {
  const h = heldNow();
  h.mixer ??= mixerPoller.acquire();
  h.status ??= statusPoller.acquire();
  showPage("output");
}

// ---------- pages ----------

/** The header's buttons: the calendar (unless it is on this page), the bar's settings, and this panel's own (Customise), always within reach. */
function HeaderButtons() {
  const calendarHere = visibleIds("home", "blocks").includes("calendar");
  return (
    <>
      {calendarHere ? null : <IconButton id="hp-calendar" glyph={0xe787 /* Calendar */} label={t("panels.home.openCalendar")} size={30} onClick={toCalendar} />}
      <IconButton id="hp-settings" glyph={0xe713 /* Settings */} label={t("panels.home.settings")} size={30} onClick={openSettings} />
      <IconButton id="hp-customise" glyph={0xe70f /* Edit */} label={t("panels.options.customise")} size={30} onClick={() => openPanelSettings("home")} />
    </>
  );
}

/** The greeting (bound text), with the buttons while it comes first. */
function Greeting(p: { buttons: boolean }) {
  return (
    <Row style={{ align: "center", gap: 6, minHeight: 28, padding: { left: 2 } }}>
      <Text size={textSize(13)} color={ui.muted} style={{ ...line, flex: 1 }}>
        {greetSig}
      </Text>
      {p.buttons ? <HeaderButtons /> : null}
    </Row>
  );
}

function ClockLine() {
  return (
    <Text size={textSize(40)} weight={600} color={ui.text} style={{ ...numeric, lineHeight: 1.1, padding: { left: 2 } }} aria-live="off">
      {clockSig}
    </Text>
  );
}

/** The date: a way to the calendar's page, unless the calendar is on this one. */
function DateLine() {
  const text = (
    <Text size={textSize(13.5)} weight={500} color={ui.text}>
      {dateSig}
    </Text>
  );
  if (visibleIds("home", "blocks").includes("calendar")) return <View style={{ alignSelf: "start", padding: { left: 2 } }}>{text}</View>;
  return (
    <Pressable id="hp-date" aria-label={t("panels.home.openCalendar")} onClick={pageAct(toCalendar)} style={{ alignSelf: "start", radius: corner(6, 10), margin: { left: 2 }, cursor: "pointer", hover: { opacity: 0.8 } }}>
      {text}
    </Pressable>
  );
}

function openSettings() {
  closePanel();
  openBarSettings();
}

/** To the calendar: back to it when Home was opened over it, else a page over Home. */
function toCalendar() {
  if (local.start === "calendar" && panelDepth() > 1) backPage();
  else showPage("calendar");
}

function toHome() {
  if (local.start === "home" && panelDepth() > 1) backPage();
  else showPage("home");
}

/**
 * The blocks the user shows, in their order (panels/options.ts); the buttons in a row of their own
 * when the greeting is not first. What is above and below the list is measured: the list keeps the
 * rest of the panel's height.
 */
function HomePage() {
  const L = listNow();
  const blocks = visibleIds("home", "blocks");
  const withGreeting = buttonsWithGreeting(blocks);
  const at = blocks.indexOf("notifications");
  const above = at < 0 ? blocks : blocks.slice(0, at);
  const below = at < 0 ? [] : blocks.slice(at + 1);
  // The buttons' own row counts as the head of the page.
  const gapOf = (i: number) => space(blockGap(i ? blocks[i - 1] : withGreeting ? undefined : "greeting", blocks[i]!));
  const block = (id: (typeof blocks)[number]) => {
    const gap = gapOf(blocks.indexOf(id));
    if (id === "music") {
      const live = playing();
      // Its bump draws the card's box again once it has let its last track go.
      void local.cardGen;
      return (
        <Grow
          key={id}
          id="hp-music-box"
          open={live}
          onClosed={() => {
            if (!playing() && L.lastTrack) {
              L.lastTrack = null;
              L.l.cardGen++;
            }
          }}
        >
          {L.lastTrack || live ? (
            <View style={{ padding: { top: gap } }}>
              <MusicCard />
            </View>
          ) : null}
        </Grow>
      );
    }
    const body = id === "greeting" ? <Greeting buttons={withGreeting} /> : id === "clock" ? <ClockLine /> : id === "date" ? <DateLine /> : id === "calendar" ? <CalendarBlock /> : null;
    return (
      <View key={id} id={`hp-block-${id}`} style={{ padding: { top: gap }, gap: space(8), shrink: 0 }}>
        {body}
      </View>
    );
  };
  return (
    <View style={{ gap: 0 }}>
      <View onSize={(e) => aroundSized(L, "above", e.borderBox.height)} style={{ shrink: 0 }}>
        {withGreeting ? null : (
          <Row style={{ align: "center", justify: "end", gap: 6, minHeight: 28 }}>
            <HeaderButtons />
          </Row>
        )}
        {above.map(block)}
        {at >= 0 ? (
          <View id="hp-block-notifications" style={{ padding: { top: gapOf(at), bottom: space(6) }, shrink: 0 }}>
            <NotificationsHeader />
          </View>
        ) : null}
      </View>
      {at >= 0 ? (
        <Grow id="hp-list-box" open>
          <NotificationsBody />
        </Grow>
      ) : null}
      <View onSize={(e) => aroundSized(L, "below", e.borderBox.height)} style={{ shrink: 0 }}>
        {below.map(block)}
      </View>
    </View>
  );
}

function PlayersPage() {
  const L = listNow();
  return (
    <>
      <PanelHeader title={t("panels.home.players")} />
      <Card padding={4} gap={0}>
        {media.sources.map((s, i) => {
          const icon = playerIcon(s.appId, 24);
          const selected = s.appId === media.app;
          return (
            <RowItem
              key={`${s.appId}#${i}`}
              id={`hp-player-${i}`}
              icon={
                <View style={{ width: 32, height: 32, align: "center", justify: "center", shrink: 0 }}>
                  {icon ? <Image src={icon} width={devicePx(24, true)} height={devicePx(24, true)} fit="contain" style={{ radius: 0 }} /> : <Glyph code={0xe8d6} size={18} color={ui.muted} />}
                </View>
              }
              title={sourceName(s.appId)}
              subtitle={s.title ? `${s.title}${s.artist ? ` · ${s.artist}` : ""}` : undefined}
              trailing={selected ? <Glyph code={0xe73e /* CheckMark */} size={14} color={legible(accent().fill, MARK_CONTRAST)} /> : s.playing ? <Glyph code={0xe768} size={11} color={ui.muted} /> : undefined}
              onClick={() => {
                if (L.real) selectSource(s.appId);
                backPage();
              }}
            />
          );
        })}
      </Card>
    </>
  );
}

/** Volume0-3 (E992-E995) or Mute (E74F), as quick settings' speaker. */
const volumeGlyph = (v: number) => (status.muted || v === 0 ? 0xe74f : v <= 33 ? 0xe993 : v <= 66 ? 0xe994 : 0xe995);

function OutputPage() {
  return (
    <>
      <PanelHeader title={t("panels.home.output")} trailing={<IconButton id="hp-sound-settings" glyph={0xe713} label={t("panels.home.soundSettings")} onClick={() => (closePanel(), void openUri("ms-settings:sound"))} />} />
      {status.hasAudio ? (
        <Row style={{ align: "center", gap: 8 }}>
          <IconButton id="hp-mute" glyph={volumeGlyph(status.volume)} label={t("panels.home.mute")} onClick={toggleMute} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <PanelSlider id="hp-volume" label={t("panels.home.volume")} value={status.volume} glyph={volumeGlyph} valueText={(v) => `${v}`} onChange={changeVolume} />
          </View>
        </Row>
      ) : null}
      <SectionTitle title={t("panels.home.outputs")} />
      {mixer.outputs.length ? (
        <Card padding={4} gap={0}>
          {mixer.outputs.map((o) => (
            <RowItem
              key={o.id}
              id={`hp-out-${o.id}`}
              icon={o.headphones ? 0xe7f6 /* Headphone */ : 0xe7f5 /* Speakers */}
              title={o.name}
              trailing={o.active ? <Glyph code={0xe73e} size={14} color={legible(accent().fill, MARK_CONTRAST)} /> : undefined}
              onClick={() => void selectOutput(o.id)}
            />
          ))}
        </Card>
      ) : (
        <Card>
          <EmptyState glyph={0xe7f5} title={mixer.ready ? t("panels.home.noOutputs") : t("panels.home.loadingOutputs")} />
        </Card>
      )}
    </>
  );
}

// ---------- calendar ----------

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function monthIndex(year: number, month: number) {
  return year * 12 + month;
}

/**
 * How long the calendar waits, after it shows or changes month, before building the months beside
 * the one shown (MonthStrip): the page's slide and the strip's (380 ms as springs) are over by then.
 * One month is built per step (a few ms each), a frame or two apart.
 */
const STILL_MS = 400;
const STEP_MS = 50;
/**
 * Each surface's strip: the wait before it builds, the month each of its three slots drew last (NaN:
 * none; one that changed month jumps into place instead of sliding), and the neighbour its next
 * draw builds.
 */
const stripNow = panelState(() => ({ timer: undefined as ReturnType<typeof setTimeout> | undefined, slots: [NaN, NaN, NaN], building: NaN }));

function prepareSoon(ms = STILL_MS, c = stripNow(), l = localNow()) {
  clearTimeout(c.timer);
  c.timer = setTimeout(() => {
    c.timer = undefined;
    if (!l.settled) return prepareSoon(STILL_MS, c, l);
    const shown = monthIndex(l.year, l.month);
    l.base = shown;
    const missing = [shown + 1, shown - 1].find((m) => !c.slots.includes(m));
    if (missing === undefined) return;
    c.building = missing;
    l.strip++;
    prepareSoon(STEP_MS, c, l);
  }, ms);
}

function showMonth(year: number, month: number) {
  local.year = year;
  local.month = month;
  prepareSoon();
}

function goMonth(by: number) {
  const next = shiftMonth(local.year, local.month, by);
  showMonth(next.year, next.month);
}

function goToday() {
  const now = new Date();
  local.selected = today0();
  showMonth(now.getFullYear(), now.getMonth());
}

function pickDay(start: number, inMonth: boolean) {
  local.selected = start;
  if (!inMonth) goMonth(start < new Date(local.year, local.month, 1).getTime() ? -1 : 1);
}

/** The weekdays' initials over the strip, from the locale's first day of the week. */
const Weekdays = memo((p: { first: number; tone: string }) => (
  <Row style={{ height: 24 }}>
    {monthGrid(2000, 0, p.first)
      .slice(0, 7)
      .map((d) => (
        <View key={d.start} style={{ flex: 1, align: "center", justify: "center" }}>
          <Text size={textSize(11.5)} weight={600} color={ui.muted}>
            {formatNarrowWeekday(new Date(d.start), language)}
          </Text>
        </View>
      ))}
  </Row>
));

/** One day (memo): a selection or a month change draws again only the days whose look changed. */
const DayCell = memo((p: { start: number; year: number; month: number; day: number; inMonth: boolean; today: boolean; selected: boolean; marked: boolean; tone: string }) => {
  const a = accent();
  return (
    <Pressable
      // The days around the month are also their own month's: only that one names itself.
      id={p.inMonth ? `hp-day-${p.year}-${p.month + 1}-${p.day}` : undefined}
      aria-label={formatNamedDate(new Date(p.start), "long", language)}
      aria-selected={p.selected}
      onClick={pageAct(() => pickDay(p.start, p.inMonth))}
      style={{ flex: 1, height: WEEK_H, align: "center", justify: "center", cursor: "pointer" }}
    >
      <View
        style={{
          width: 34,
          height: 34,
          radius: 17,
          align: "center",
          justify: "center",
          background: p.today ? a.fill : p.selected ? veil(0.1) : veil(0),
          hover: p.today ? undefined : { background: veil(0.07) },
          transition: { background: colourFade(140) },
        }}
      >
        <Text size={textSize(13)} weight={p.today ? 700 : 500} color={p.today ? a.ink : p.inMonth ? ui.text : ui.muted} style={{ ...numeric, opacity: p.inMonth || p.today ? 1 : 0.6 }}>
          {String(p.day)}
        </Text>
        {p.marked ? <View style={{ position: "absolute", bottom: 4, width: 4, height: 4, radius: 2, background: p.today ? a.ink : a.fill }} /> : null}
      </View>
    </Pressable>
  );
});

const WEEK_H = 38;
const STRIP_H = 6 * WEEK_H + 5 * 2;

/** A month's six weeks (memo): built once, then slid in and out of view without being drawn again. */
const MonthCells = memo((p: { year: number; month: number; first: number; today: number; selected: number; events: readonly CalendarEvent[]; tone: string }) => {
  const days = monthGrid(p.year, p.month, p.first);
  const marked = markedDays(p.events, days.map((d) => d.start));
  return (
    <View style={{ gap: 2 }}>
      {[0, 1, 2, 3, 4, 5].map((week) => (
        <Row key={week} style={{ height: WEEK_H }}>
          {days.slice(week * 7, week * 7 + 7).map((d) => (
            <DayCell
              key={d.start}
              start={d.start}
              year={d.year}
              month={d.month}
              day={d.day}
              inMonth={d.inMonth}
              today={d.start === p.today}
              selected={d.start === p.selected}
              marked={marked.has(d.start)}
              tone={p.tone}
            />
          ))}
        </Row>
      ))}
    </View>
  );
});

/**
 * The month shown and the months beside it, each in one of three fixed slots (by month index mod 3)
 * moved by a transform: a change to a built neighbour slides the strip and builds nothing; the
 * neighbours are built while the calendar is still (prepareSoon), one per step.
 */
const MonthStrip = component(() => {
  const c = stripNow();
  onMount(() => () => {
    clearTimeout(c.timer);
    c.timer = undefined;
    c.slots = [NaN, NaN, NaN];
    c.building = NaN;
  });
  return () => {
    void local.strip;
    const shown = monthIndex(local.year, local.month);
    // A jump past the neighbours: the strip starts again around the month shown.
    const base = Math.abs(local.base - shown) <= 1 ? local.base : shown;
    const first = firstDayOf(options().firstDay, firstDayOfWeek());
    const today = local.today;
    const events = toRaw(sharedCalendar.events);
    const a = accent();
    // What the cells' look follows: the material, the accent and the text size.
    const tone = `${onWhite()}|${a.fill}|${a.ink}|${textSize(13)}`;
    const glide = animates() ? { transform: lm(220, 380, 0.3) } : undefined;
    const slots = [0, 1, 2].map((slot) => {
      const m = base - 1 + ((((slot - base + 1) % 3) + 3) % 3);
      const slides = c.slots[slot] === m;
      const drawn = m === shown || slides || m === c.building;
      c.slots[slot] = drawn ? m : NaN;
      return (
        <View
          key={slot}
          inert={m !== shown}
          style={{ position: "absolute", left: 0, top: 0, width: "100%", transform: { xPercent: (m - shown) * 100 }, transition: slides ? glide : undefined }}
        >
          {drawn ? <MonthCells year={Math.floor(m / 12)} month={m % 12} first={first} today={today} selected={local.selected} events={events} tone={tone} /> : null}
        </View>
      );
    });
    c.building = NaN;
    if (local.settled && c.timer === undefined && [shown + 1, shown - 1].some((m) => !c.slots.includes(m))) prepareSoon(STILL_MS, c);
    return (
      <View style={{ gap: 2 }}>
        <Weekdays first={first} tone={tone} />
        <View style={{ height: STRIP_H, overflow: "hidden" }}>{slots}</View>
      </View>
    );
  };
});

function DayEvents() {
  if (!sharedCalendar.sources) return null;
  const day = local.selected;
  const title = capital(formatNamedDate(new Date(day), "weekdayMonthDay", language));
  const known = day >= sharedCalendar.from && day < sharedCalendar.to;
  const events: CalendarEvent[] = known ? eventsOn(sharedCalendar.events, day) : [];
  return (
    <>
      <SectionTitle title={title} />
      {!known ? (
        <Text size={textSize(12)} color={ui.muted} style={{ padding: { left: 2, right: 2 } }}>
          {t("panels.home.eventsNotLoaded")}
        </Text>
      ) : events.length ? (
        <Card padding={4} gap={0}>
          {events.map((e) => (
            <RowItem
              key={`${e.uid}|${e.start}`}
              icon={
                <View style={{ width: 4, height: 30, radius: 2, background: accent().fill, margin: { left: 6, right: 4 } }} />
              }
              title={e.title}
              subtitle={`${e.allDay ? t("panels.home.allDay") : `${formatTime(new Date(e.start))} – ${formatTime(new Date(e.end))}`}${e.location ? ` · ${e.location}` : ""}`}
            />
          ))}
        </Card>
      ) : (
        <Text size={textSize(12)} color={ui.muted} style={{ padding: { left: 2, right: 2 } }}>
          {t("panels.home.noEvents")}
        </Text>
      )}
    </>
  );
}

/** The month shown, and Today (when away from it) with the month buttons. */
function monthHeading() {
  const title = capital(formatNamedDate(new Date(local.year, local.month, 1), "monthYear", language));
  const now = new Date(local.today);
  const away = local.year !== now.getFullYear() || local.month !== now.getMonth() || local.selected !== local.today;
  const buttons = (
    <>
      {away ? <PanelButton id="hp-today" label={t("panels.home.today")} onClick={goToday} /> : null}
      <IconButton id="hp-month-prev" glyph={0xe76b} label={t("panels.home.previousMonth")} onClick={() => goMonth(-1)} />
      <IconButton id="hp-month-next" glyph={0xe76c} label={t("panels.home.nextMonth")} onClick={() => goMonth(1)} />
    </>
  );
  return { title, buttons };
}

function CalendarPage(props: { root: boolean }) {
  const { title, buttons } = monthHeading();
  return (
    <>
      <PanelHeader
        title={title}
        back={!props.root}
        trailing={
          <>
            {buttons}
            {props.root ? <IconButton id="hp-home" glyph={0xea8f /* Ringer */} label={t("panels.home.notifications")} onClick={toHome} /> : null}
          </>
        }
      />
      <MonthStrip />
      <DayEvents />
    </>
  );
}

/** The calendar on the first page (its block on): the same month strip and day, under a heading of its own. */
function CalendarBlock() {
  const { title, buttons } = monthHeading();
  return (
    <>
      <Row style={{ align: "center", gap: 4, minHeight: 32 }}>
        <Text size={textSize(14)} weight={600} color={ui.text} style={{ ...line, flex: 1, padding: { left: 2 } }} role="heading" aria-level={2}>
          {title}
        </Text>
        {buttons}
      </Row>
      <MonthStrip />
      <DayEvents />
    </>
  );
}

// ---------- the panel ----------

/** Surface `L`'s toast list let go (`h` what it holds): toasts swiped, cleared or opened meanwhile go from Action Center first. */
function letGoNotes(h: Held, L: List) {
  const off = h.notes;
  h.notes = undefined;
  if (!off) return;
  const call = L.l.clearing ? takeClear(L) : null;
  const center = centerOf(L);
  L.opening.release([...[...L.outgoing].map((id) => center.dismiss(id)), ...(call ? [call] : [])], off);
}

function follow(need: ReturnType<typeof homeNeeds>, h: Held, L: List) {
  if (need.media && !h.media) h.media = useMedia();
  else if (!need.media && h.media) {
    h.media();
    h.media = undefined;
  }
  if (need.notifications && !h.notes) h.notes = notificationsPoller.acquire();
  else if (!need.notifications) letGoNotes(h, L);
  // Read once whether the switch can show; while it shows, it reads on (DndSwitch).
  if (need.quiet && (!quiet.canSetDnd || quiet.dnd === null)) dndSource.hold()();
}

export const homePanel: PanelSpec = {
  id: "home",
  width: WIDTH,
  acquire() {
    // The surface it opens on: its clocks and effect run later, outside that surface's calls.
    const l = localNow();
    const h = heldNow();
    const L = listNow();
    l.settled = false;
    L.rows.clear();
    l.shown = PAGE;
    L.outgoing.clear();
    l.clearing = false;
    l.openGroups = [];
    l.menuFor = 0;
    l.today = today0();
    l.base = monthIndex(l.year, l.month);
    L.work.value = workHeight();
    L.clickGuard = createClickGuard(doubleClickMs());
    L.clickGuard.moved(Date.now());
    relNow.value = Date.now();
    h.header = onClock(every(() => (clockSeconds() ? "second" : "minute")), (now) => tickHeader(now, l));
    h.rel = onClock((now, covered) => (covered || !h.notes ? null : nextListChange(drawnTimes(l.shown), now)), (now) => (relNow.value = now));
    h.position = onClock(
      (now, covered) => (covered || !h.media || !isTimelineShown() ? null : nextWholeSecond(media.position, media.sampledAt, now, media.duration, media.playing && playing())),
      () => samplePosition(L),
    );
    // The options as they are now, and again each time the user changes them while it is open.
    const offOptions = effect(() => {
      const blocks = visibleIds("home", "blocks");
      const o = options();
      const need = homeNeeds(blocks, visibleIds("home", "music"), o.dndSwitch);
      const name = blocks.includes("greeting") && o.greetingName === "account";
      void [o.seconds, o.hours, o.customName];
      untrack(() => {
        follow(need, h, L);
        if (name) readFirstName(l);
        tickHeader(undefined, l);
        h.header?.update();
        h.rel?.update();
        h.position?.update();
      });
    });
    return () => {
      offOptions();
      clearTimeout(L.topUpTimer);
      L.topUpTimer = undefined;
      h.header?.cancel();
      h.rel?.cancel();
      h.position?.cancel();
      h.header = h.rel = h.position = undefined;
      follow({ media: false, notifications: false, quiet: false, position: false }, h, L);
      h.mixer?.();
      h.status?.();
      h.mixer = h.status = undefined;
      L.scrub.value = -1;
    };
  },
  // Until its entrance has settled the panel only draws what it has: no cover read, no height moving, the first rows.
  onOpened() {
    local.settled = true;
  },
  View() {
    const page = panelPage();
    // A toast arrived or left: the relative times' next wake follows the rows drawn.
    void notifications.items;
    const h = heldNow();
    queueMicrotask(() => h.rel?.update());
    if (page === "players") return <PlayersPage />;
    if (page === "output") return <OutputPage />;
    if (page === "calendar") return <CalendarPage root={local.start === "calendar"} />;
    return <HomePage />;
  },
};

let lastAnchor = "";

/** Opens the Home panel above `anchor` (a tile's id) on Home or on the calendar, or closes it when open from there. */
export function toggleHome(anchor: string, asked: Start = "home") {
  // The calendar on the first page: the panel opens there.
  const start = startPageOf(asked, visibleIds("home", "blocks"));
  // A second click on the same tile closes it (togglePanel): what it shows stays as it was.
  if (!(panelOpen(homePanel.id) && lastAnchor === anchor)) {
    local.start = start;
    const now = new Date();
    local.year = now.getFullYear();
    local.month = now.getMonth();
    local.selected = today0();
  }
  lastAnchor = anchor;
  togglePanel(homePanel, anchor, { page: start });
}

// ---------- the widgets' click ----------

/** "On click" of the clocks and the notifications tile: the Home panel (default) or Windows' notification center. */
export const homeClickSetting = {
  kind: "choice" as const,
  key: "click" as const,
  label: t("panels.home.onClick"),
  options: [
    { value: "panel", label: t("panels.home.clickPanel") },
    { value: "windows", label: t("panels.home.clickWindows") },
  ],
};

const toWindows = (config: { click?: unknown }) => config.click === "windows";

/** A clock's or the bell's click, by its "On click": the panel above `anchor` on `start`, or the notification center. */
export function homeClick(config: { click?: unknown }, anchor: string, start: Start = "home") {
  return () => (toWindows(config) ? openNotificationCenter() : toggleHome(anchor, start));
}

/**
 * From the bar's start, with `widgets()` on it, and again each time the config is saved (a tile
 * added or gone, its click or Home's blocks changed): while one opens Home and Home lists the toasts,
 * they are read and followed (notificationsPoller.prime), so its first opening shows them from its
 * first frame; let go when that no longer holds. Returns the function that stops following.
 */
export function prepareHome(widgets: () => readonly { type: string; config: { click?: unknown } }[]): () => void {
  let release: (() => void) | undefined;
  const sync = () => {
    const lists = homeNeeds(visibleIds("home", "blocks"), visibleIds("home", "music"), options().dndSwitch).notifications;
    const wanted = lists && widgets().some((w) => panelOfWidget(w.type) === "home" && !toWindows(w.config));
    if (wanted && !release) release = notificationsPoller.prime();
    else if (!wanted && release) {
      release();
      release = undefined;
    }
  };
  sync();
  const off = onConfigSaved(sync);
  return () => {
    off();
    release?.();
  };
}

/** Its hover: the panel as the click opens it, when the click opens it and the panel opens on hover (panelHover). */
export const homeHover = (config: { click?: unknown }, anchor: string, start: Start = "home") => (toWindows(config) ? undefined : panelHover("home", anchor, () => toggleHome(anchor, start)));

/** The tip's last line: what the click opens. */
export const homeClickTip = (config: { click?: unknown }) => (toWindows(config) ? t("panels.home.tipWindows") : t("panels.home.tipPanel"));

/** For the screenshot harness: the panel's state, its live text, and the Action Center calls its demo store answers. */
export const homeHarness = { state: local, actionCenter, dndSource, tick: tickHeader, samplePosition, relNow };