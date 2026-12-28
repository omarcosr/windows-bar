import { expect, spyOn, test } from "bun:test";
import type { AppHandle } from "@tarve/core";
import { LEAVE_MS, REST_MS, panelLife, type LifePanel } from "../src/menu/panel-life";
import { createPopup } from "../src/menu/popup";

/** A seeded generator: the same seed, the same run. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const FRAME_MS = 16;

/**
 * The panel's real open/close logic (panelLife) over the real popup window logic (createPopup:
 * cloak, fade in, fade out, turn around), on a fake window and clock: frames come only while the
 * window is shown (Tarve holds them while it is hidden), Windows reports each hide a little later,
 * and locate/measure answer after a while. Tiles that open on hover are rested on and left, the
 * pointer goes onto the panel and off it, a click in the panel pins it, and something else (a menu,
 * a drag) takes the pointer's attention now and then.
 */
async function world(seed: number) {
  const rand = random(seed);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  let now = 0;
  let seq = 0;
  let tasks: { at: number; seq: number; run: () => void }[] = [];
  const later = (ms: number, run: () => void) => {
    const task = { at: now + ms, seq: seq++, run };
    tasks.push(task);
    return () => void (tasks = tasks.filter((t) => t !== task));
  };
  const clock = spyOn(performance, "now").mockImplementation(() => now);

  const win = { visible: false, cloaked: false, opacity: 1, frames: [] as (() => void)[] };
  const life = (() => {
    let hiddenEvent: () => void = () => {};
    const handle = {
      nativeHandle: () => "7",
      onEvent: () => () => {},
      show: () => void (win.visible = true),
      hide: () => {
        if (!win.visible) return;
        win.visible = false;
        later(rand() * 20, () => hiddenEvent());
      },
      setOpacity: (v: number) => void (win.opacity = v),
      setBounds: () => {},
      requestAnimationFrame: (run: () => void) => void win.frames.push(run),
    };
    const popup = createPopup({ fade: true, cloak: (_hwnd, on) => void (win.cloaked = on) });
    popup.attach(handle as unknown as AppHandle);
    popup.place({ x: 0, y: 0, width: 100, height: 100 }, 1);
    let shown = false;
    const answer = (still: () => boolean) => new Promise<boolean>((resolve) => later(rand() * 40, () => resolve(still())));
    const made = panelLife<LifePanel, object>({
      window: {
        get shown() {
          return shown;
        },
        locate: answer,
        measure: answer,
        show(how, visible) {
          shown = true;
          lastShow = how;
          showAt = now;
          hoverComing = false;
          popup.show(how, visible);
          // Shown under a pointer that stays still, Windows sends its surface a move.
          if (overPanel) queueMicrotask(() => made.pointer(true));
        },
        close(done) {
          // One opened on hover closes by itself only once the pointer has been off its tile and it for LEAVE_MS.
          if (floatingSeen && !closing && (awayAt === null || now < Math.max(awayAt, showAt) + LEAVE_MS - 0.5)) fail("opened on hover, closed with the pointer on its tile or it, or on its way between them");
          shown = false;
          hoverComing = false;
          popup.close(done);
        },
        swap: async () => {},
      },
      schedule: (run, ms) => later(ms, run),
      afterInput: queueMicrotask,
      begin: (closing) => void (closing && (refusing = true)),
      point: () => (opensBegun++, undefined),
      mount: (next) => void ((content = next.id), (refusing = false)),
      unmount: () => void (content = ""),
      letGo: (_panel, release) => release(),
      regain: () => undefined,
      entering: (settleMs) => Math.max(settleMs, 420),
      changed: (open, focus) => void (focused = open && (focus || focused)),
      blocked: () => blocked,
    });
    hiddenEvent = () => made.hidden();
    return made;
  })();

  let content = "";
  /** The surface takes no input: from a close's start until a panel mounts in it again. */
  let refusing = false;
  let focused = false;
  let opensBegun = 0;
  let lastShow: { activate?: boolean } | undefined;
  /** The pointer: on a tile that opens on hover ("" when not), on the panel; something else holding it. */
  let onTile = "";
  let overPanel = false;
  let blocked = false;
  /** Since the pointer came onto `onTile`, something closed a panel or pressed: its rest may open nothing until it comes back. */
  let restSpent = false;
  /** Since the pointer came onto `onTile`, a click on it: no panel opens there on hover until it comes back. */
  let clickedHere = false;
  /** Since when the pointer is off the tiles and the panel (null while on one), and when the window was last shown. */
  let awayAt: number | null = 0;
  let showAt = 0;
  /** When the pointer came onto `onTile`, and whether one opened on hover was up or coming then (its panel opens without a rest). */
  let tileAt = 0;
  let quick = false;
  /** An opening on hover asked for and not yet shown, closed or replaced. */
  let hoverComing = false;
  /** Whether one opened on hover was up at the last check, and a close the test asks for runs. */
  let floatingSeen = false;
  let closing = false;
  const fired = new Map<LifePanel, number>();
  const closes: { settled: boolean; value?: boolean }[] = [];
  const failures: string[] = [];
  const fail = (what: string) => failures.push(`seed ${seed} at ${now.toFixed(1)} ms: ${what}`);

  const check = () => {
    const onScreen = win.visible && !win.cloaked && win.opacity > 0;
    if ((life.isOpen() || onScreen) && !content) fail("open but empty");
    if (life.isOpen() && refusing) fail("open, yet taking no input since a close");
    if (life.isFloating() && focused) fail("opened on hover but holds the keyboard");
    if (life.isFloating() && lastShow?.activate !== false) fail("opened on hover by a show that activates");
    if (life.isFloating() && awayAt !== null && now > Math.max(awayAt, showAt) + LEAVE_MS + 0.5) fail("opened on hover, still open after the pointer left its tile and it");
    floatingSeen = life.isFloating();
  };
  /** Runs what is due until `ms` from now: tasks in order, and a frame every FRAME_MS while shown. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const task = tasks.reduce<(typeof tasks)[number] | null>((a, b) => (!a || b.at < a.at || (b.at === a.at && b.seq < a.seq) ? b : a), null);
      const frameAt = win.visible && win.frames.length ? (Math.floor(now / FRAME_MS) + 1) * FRAME_MS : Infinity;
      const at = Math.min(task?.at ?? Infinity, frameAt);
      if (at > end) break;
      now = Math.max(now, at);
      if (task && task.at <= frameAt) {
        tasks = tasks.filter((t) => t !== task);
        task.run();
      } else for (const run of win.frames.splice(0)) run();
      await flush();
      check();
    }
    now = end;
  };
  /** Until nothing is due any more; then what must hold of a panel left alone. */
  const settle = async () => {
    await flush();
    for (let i = 0; i < 200 && (tasks.length || (win.visible && win.frames.length)); i++) await advance(250);
    if (tasks.length || (win.visible && win.frames.length)) fail("never settles");
    if (life.isOpen()) {
      if (win.cloaked || !win.visible) fail("open but cloaked or hidden");
      if (win.opacity !== 1) fail(`open at opacity ${win.opacity}`);
      if (fired.get(life.spec!) !== 1) fail(`open with onOpened ${fired.get(life.spec!) ?? 0} times`);
      if (life.isFloating()) {
        // Opened on hover: only while the pointer is on a hover tile or on the panel.
        if (!onTile && !overPanel) fail("opened on hover, left alone with the pointer away");
        if (onTile && onTile !== life.anchor && !overPanel && !blocked && !restSpent) fail(`opened on hover from ${life.anchor} with the pointer resting on ${onTile}`);
      }
      // Left open without the focus (a press on its tile that never clicked), a click elsewhere would no longer close it.
      else if (!focused) fail("open but unfocused");
    } else if (win.visible) fail("closed but still on screen");
    // Resting on a hover tile with nothing else in the way since: its panel, or a clicked one, is open.
    if (onTile && !blocked && !life.isOpen() && !restSpent) fail(`resting on ${onTile} with no panel open`);
    for (const c of closes) if (!c.settled) fail("a close promise never settled");
  };

  const panel = (id: string): LifePanel => {
    const spec: LifePanel = {
      id,
      onOpened: () => {
        fired.set(spec, (fired.get(spec) ?? 0) + 1);
        if (fired.get(spec)! > 1) fail(`onOpened twice for ${id}`);
        if (!life.isOpen() || life.spec !== spec) fail(`onOpened of ${id} after a close or another opening`);
      },
    };
    return spec;
  };
  const close = () => {
    const c: (typeof closes)[number] = { settled: false };
    const at = opensBegun;
    closes.push(c);
    if (onTile) restSpent = true;
    hoverComing = false;
    closing = true;
    void life.close().then((closed) => {
      if (c.settled) fail("a close promise settled twice");
      c.settled = true;
      c.value = closed;
      if (closed && win.visible) fail("close promise true while the window is on screen");
      if (!closed && opensBegun === at) fail("close promise false with no opening since");
    });
    closing = false;
  };
  /** A press on `tile` (a button of the dock) or elsewhere, released `ms` later, with its click or without one (another button, a drag). */
  const press = async (tile: string | null, ms: number, click: boolean) => {
    if (onTile) restSpent = true;
    if (focused) {
      focused = false;
      life.blurred(!!tile);
    }
    await flush();
    await advance(ms);
    life.released();
    if (tile && click) {
      if (tile === onTile) clickedHere = true;
      const pins = life.isFloating() && life.anchor === tile;
      life.toggle(panel(tile.slice(5)), tile, {});
      hoverComing = false;
      if (pins && (!life.isOpen() || life.isFloating() || !focused)) fail("a click on the tile of a panel opened on hover did not pin it");
    }
    await flush();
    check();
  };
  /** A click in the panel: Windows gives it the focus. */
  const clickInPanel = () => {
    if (!life.isOpen() || focused) return;
    focused = true;
    life.focused();
  };
  /** Notes when the pointer went off the tiles and the panel. */
  const away = () => {
    if (onTile || overPanel) awayAt = null;
    else awayAt ??= now;
  };
  /** The pointer onto tile `tile` (one that opens on hover), or off the tiles. */
  const pointTile = (tile: string) => {
    if (onTile === tile) return;
    if (onTile) life.hover(onTile, false, () => {});
    onTile = tile;
    restSpent = false;
    clickedHere = false;
    away();
    tileAt = now;
    quick = life.isFloating() || hoverComing;
    if (tile)
      life.hover(tile, true, () => {
        if (blocked) fail("opened on hover while something else holds the pointer");
        if (onTile !== tile) fail(`opened on hover for ${tile} with the pointer elsewhere`);
        if (clickedHere) fail(`opened on hover for ${tile} after a click on it, before the pointer left it`);
        if (!quick && now < tileAt + REST_MS - 0.5) fail(`opened on hover for ${tile} before the pointer rested on it`);
        hoverComing = true;
        void life.open(panel(tile.slice(5)), tile, {}, true);
      });
  };
  /** The pointer onto the panel, or off it. */
  const pointPanel = (on: boolean) => {
    if (overPanel === on) return;
    overPanel = on;
    away();
    life.pointer(on);
  };

  for (let step = 0; step < 60; step++) {
    const action = rand();
    if (action < 0.2) await press(pick(["tile-A", "tile-B"]), rand() * 200, true);
    else if (action < 0.26) await press(pick(["tile-A", "tile-B"]), rand() * 200, false);
    else if (action < 0.32) await press(null, rand() * 200, false);
    else if (action < 0.37) close();
    else if (action < 0.41) {
      hoverComing = false;
      void life.open(panel(pick(["A", "B"])), pick(["tile-A", "tile-B"]), {});
    } else if (action < 0.53) pointTile(pick(["tile-A", "tile-B", ""]));
    else if (action < 0.6) pointPanel(!overPanel && life.isOpen());
    else if (action < 0.63) clickInPanel();
    else if (action < 0.66) {
      // Something else holds the pointer, or lets it go: a rest it held starts again.
      blocked = !blocked;
      if (!blocked) life.unblocked();
    } else if (action < 0.69) {
      // Rests just long enough, and leaves while the panel comes.
      pointTile(pick(["tile-A", "tile-B"]));
      await advance(REST_MS + rand() * 80);
      pointTile("");
    } else if (action < 0.95) await advance(rand() * (rand() < 0.5 ? 40 : 400));
    else await settle();
    await flush();
    check();
  }
  // What held the pointer lets go, the pointer staying where it is.
  if (blocked) {
    blocked = false;
    life.unblocked();
  }
  await settle();
  // Left alone: the pointer leaves and nothing holds it.
  pointTile("");
  pointPanel(false);
  blocked = false;
  await settle();
  if (life.isFloating()) fail("opened on hover, still open after the pointer left");
  await settle();
  clock.mockRestore();
  return failures;
}

/** panelLife on a window that opens and closes at once, with a clock of its own; `onWay`: the pointer is on its way to it (LifeWindow.onWay). */
function bare(blocked: () => boolean = () => false, onWay?: () => boolean) {
  let now = 0;
  let tasks: { at: number; run: () => void }[] = [];
  const advance = async (ms: number) => {
    // What the input before asked for afterwards (afterInput) comes first.
    await flush();
    const end = now + ms;
    for (let next = tasks.sort((a, b) => a.at - b.at)[0]; next && next.at <= end; next = tasks.sort((a, b) => a.at - b.at)[0]) {
      tasks = tasks.filter((t) => t !== next);
      now = next.at;
      next.run();
      await flush();
    }
    now = end;
    await flush();
  };
  const win = {
    shown: false,
    locate: async () => true,
    measure: async () => true,
    show: (_how: unknown, visible: (settleMs: number) => void) => {
      win.shown = true;
      visible(0);
    },
    close: (done: () => void) => {
      win.shown = false;
      done();
    },
    swap: async () => {},
    onWay,
  };
  const life = panelLife<LifePanel, object>({
    window: win,
    schedule: (run, ms) => {
      const task = { at: now + ms, run };
      tasks.push(task);
      return () => void (tasks = tasks.filter((t) => t !== task));
    },
    afterInput: queueMicrotask,
    begin: () => {},
    point: () => undefined,
    mount: () => {},
    unmount: () => {},
    letGo: (_panel, release) => release(),
    regain: () => undefined,
    entering: (settleMs) => settleMs,
    changed: () => {},
    blocked,
  });
  return { life, advance };
}

test("one opened on hover goes once the pointer left its surface, whatever the box its window is placed in says", async () => {
  // The pointer goes up from the tile, across the panel while it still comes in (smaller, nearer the
  // bar), and out through its top: the box the window is placed in, where the panel ends up, still
  // holds the pointer at that leave, and no event comes after it.
  const { life, advance } = bare();
  life.hover("tile", true, () => void life.open({ id: "p" }, "tile", {}, true));
  await advance(REST_MS + 10);
  expect(life.isFloating()).toBe(true);
  life.hover("tile", false, () => {});
  life.pointer(true);
  await advance(60);
  life.pointer(false);
  await advance(LEAVE_MS + 10);
  expect(life.isOpen()).toBe(false);
});

test("one opened on hover, the pointer still on its way to it when the moment ends (the bar's wave makes that way longer), gets the moment once more", async () => {
  let way = true;
  const { life, advance } = bare(undefined, () => way);
  const opens = () => void life.open({ id: "p" }, "tile", {}, true);
  life.hover("tile", true, opens);
  await advance(REST_MS + 10);
  life.hover("tile", false, opens);
  await advance(LEAVE_MS + 10);
  expect(life.isFloating()).toBe(true);
  // Once only: resting on the way, it goes after the second moment.
  await advance(LEAVE_MS);
  expect(life.isOpen()).toBe(false);

  // On it within the second moment, it stays.
  life.hover("tile", true, opens);
  await advance(REST_MS + 10);
  life.hover("tile", false, opens);
  await advance(LEAVE_MS + 10);
  life.pointer(true);
  await advance(LEAVE_MS * 2);
  expect(life.isFloating()).toBe(true);

  // Not on its way (gone along the bar), it goes after the moment, as ever.
  life.pointer(false);
  way = false;
  await advance(LEAVE_MS + 10);
  expect(life.isOpen()).toBe(false);
});

test("a rest something else held opens after a fresh rest once that ends on the tile, never after a click that closed it", async () => {
  let blocked = true;
  const { life, advance } = bare(() => blocked);
  const panel = { id: "p" };
  const opens = () => void life.open(panel, "tile", {}, true);
  // A menu is open while the pointer rests on the tile.
  life.hover("tile", true, opens);
  await advance(REST_MS + 200);
  expect(life.isOpen()).toBe(false);
  blocked = false;
  life.unblocked();
  await advance(REST_MS - 10);
  expect(life.isOpen()).toBe(false);
  await advance(20);
  expect(life.isFloating()).toBe(true);

  // Away, back, and held: the button's release is a click on the tile, which opens it.
  life.hover("tile", false, opens);
  await advance(LEAVE_MS + 10);
  expect(life.isOpen()).toBe(false);
  life.hover("tile", true, opens);
  await advance(100);
  blocked = true;
  await advance(REST_MS);
  const click = async () => {
    blocked = false;
    life.released();
    life.unblocked();
    life.toggle(panel, "tile", {});
    await advance(REST_MS * 2);
  };
  await click();
  expect(life.isOpen()).toBe(true);
  expect(life.isFloating()).toBe(false);
  // A second click closes it, the pointer resting on the tile through it all.
  blocked = true;
  await advance(100);
  await click();
  expect(life.isOpen()).toBe(false);
});

test("one opened on hover that its tile's menu put away opens after a fresh rest once the menu closes without a choice; never after a choice; a click on the tile that dismisses the menu opens it at once", async () => {
  let menu = false;
  const { life, advance } = bare(() => menu);
  const panel = { id: "p" };
  const opens = () => void life.open(panel, "tile", {}, true);
  const rightClick = async () => {
    // Its press puts the panel away; its release opens the tile's menu.
    life.giveWay();
    menu = true;
    life.released();
    life.unblocked();
    await advance(REST_MS * 2);
    expect(life.isOpen()).toBe(false);
  };
  life.hover("tile", true, opens);
  await advance(REST_MS + 10);
  expect(life.isFloating()).toBe(true);

  // Esc.
  await rightClick();
  menu = false;
  life.unblocked();
  await advance(REST_MS - 10);
  expect(life.isOpen()).toBe(false);
  await advance(20);
  expect(life.isFloating()).toBe(true);

  // An entry chosen.
  await rightClick();
  life.chose();
  menu = false;
  life.unblocked();
  await advance(REST_MS * 3);
  expect(life.isOpen()).toBe(false);

  // Away and back, then a left click on the tile: as with the taskbar's jump lists, the click that
  // dismisses the menu goes on to the tile, whose panel opens at once, as a clicked one.
  life.hover("tile", false, opens);
  life.hover("tile", true, opens);
  await advance(REST_MS + 10);
  expect(life.isFloating()).toBe(true);
  await rightClick();
  menu = false;
  life.released();
  life.unblocked();
  life.toggle(panel, "tile", {});
  await advance(1);
  expect(life.isOpen()).toBe(true);
  expect(life.isFloating()).toBe(false);
});

test("panel open/close in any order: never open but empty or cloaked, onOpened once per opening that stays open, every close promise settles once", async () => {
  const failures: string[] = [];
  const seeds = Number(process.env.LIFE_SEEDS ?? 400);
  for (let seed = 1; seed <= seeds; seed++) failures.push(...(await world(seed)));
  expect(failures.slice(0, 10)).toEqual([]);
}, 120_000);
