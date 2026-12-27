import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { Pressable, View, Window, createTestRenderer, type AppHandle, type TestRenderer } from "@tarve/core";
import { barTheme } from "../src/menu/popup";
import { ownProcess } from "./own-process";

/**
 * The bar's own menu as Tarve's input reaches the dock: its root answers a context request (a right
 * press, the Menu key) with the menu, a button sits beside empty bar, and the shield covers them
 * while the menu is up. The menu's window is a stand-in: only whether it is up matters, and no light
 * dismiss comes from it, so only the dock's own input closes it here. The system's button state is
 * the test's: held from a press until its release, wherever that release goes.
 */
const own = ownProcess(import.meta.path);
let r: TestRenderer;
let clicks = 0;
let buttonMenus = 0;
let held = false;
let menu: typeof import("../src/menu/dock-menu");

const openBarMenu = () => menu.showDockMenu({ dismissOnly: true, sections: [[{ label: "Entry", onSelect() {} }]] });

beforeAll(async () => {
  if (!own) return;
  const win32 = { ...(await import("../src/native/win32")) };
  mock.module("../src/native/win32", () => ({ ...win32, mouseButtonDown: () => held }));
  menu = await import("../src/menu/dock-menu");
  const { watchHoverBlocks } = await import("../src/menu/hover-blocks");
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
  await menu.initDockMenu({ openWindow: () => standIn } as unknown as AppHandle);
  const Shield = menu.DismissShield;
  r = await createTestRenderer(
    () => (
      <Window title="dismiss shield" width={320} height={120} theme={barTheme()}>
        <Pressable id="bar" onContextMenu={openBarMenu} style={{ flex: 1, direction: "row", align: "center", gap: 40, padding: 20, radius: 0 }}>
          <Pressable id="button" focusable={false} onClick={() => clicks++} onContextMenu={() => buttonMenus++} style={{ width: 80, height: 60, radius: 0 }} />
          <View id="empty" style={{ width: 80, height: 60 }} />
          <Shield />
        </Pressable>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false },
  );
  // As main.tsx does for the dock.
  watchHoverBlocks(r.app);
  await r.waitForIdle();
}, 30_000);
afterAll(() => r?.close());

type Input = { button?: number; clickCount?: number };

async function center(id: string) {
  const node = await r.getById(id).node();
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

async function move(at: { x: number; y: number }) {
  r.app.debug({ type: "input", action: "move", ...at });
  await r.waitForIdle();
}

async function press(id: string, how: Input = {}) {
  r.app.debug({ type: "input", action: "move", ...(await center(id)) });
  held = true;
  r.app.debug({ type: "input", action: "down", button: how.button ?? 0, ...(how.clickCount ? { clickCount: how.clickCount } : {}) });
  await r.waitForIdle();
}

async function release(how: Input = {}) {
  held = false;
  r.app.debug({ type: "input", action: "up", button: how.button ?? 0 });
  await r.waitForIdle();
}

async function click(id: string) {
  await press(id, { clickCount: 1 });
  await release();
}

/** With the menu up: a left click on the button only dismisses it; the next one is the button's. */
async function dismissThenAct() {
  const before = clicks;
  await click("button");
  const dismissed = !menu.menuOpen() && clicks === before;
  await click("button");
  return { dismissed, actsAfter: clicks === before + 1 };
}

/** Once something arrives (a move over the button), the pointer is the button's again: its hover, then its click. */
async function buttonsAgain() {
  const at = await center("button");
  await move(at);
  await move({ x: at.x + 2, y: at.y });
  const hovered = (await r.inspect()).hovered;
  const before = clicks;
  await click("button");
  return { hovered, acts: clicks === before + 1 };
}

/** What the pointer reaches over the button while a press holds the shield. */
async function overButton() {
  const at = await center("button");
  await move({ x: at.x - 2, y: at.y });
  return (await r.inspect()).hovered;
}

test.if(own)("right press held then released on the bar: the menu stays up; a click on a button then only dismisses it, and the next one acts", async () => {
  await press("empty", { button: 2 });
  // Held past a long press.
  await Bun.sleep(600);
  const upWhileHeld = menu.menuOpen();
  await release({ button: 2 });
  expect({ upWhileHeld, upAfterRelease: menu.menuOpen() }).toEqual({ upWhileHeld: true, upAfterRelease: true });
  expect(await dismissThenAct()).toEqual({ dismissed: true, actsAfter: true });
});

test.if(own)("the Menu key on the bar: the menu comes up; then a click only dismisses it", async () => {
  r.app.focus("bar");
  r.app.debug({ type: "input", action: "key", text: "ContextMenu" });
  await r.waitForIdle();
  expect(menu.menuOpen()).toBe(true);
  expect(await dismissThenAct()).toEqual({ dismissed: true, actsAfter: true });
});

test.if(own)("a right press on a button while the menu is up only dismisses it, and opens nothing", async () => {
  openBarMenu();
  await r.waitForIdle();
  const menus = buttonMenus;
  await press("button", { button: 2 });
  await release({ button: 2 });
  expect({ open: menu.menuOpen(), buttonMenus: buttonMenus - menus }).toEqual({ open: false, buttonMenus: 0 });
  menu.closeDockMenu();
});

test.if(own)("a press that dismissed the menu, released outside the dock: the shield goes with it", async () => {
  openBarMenu();
  await r.waitForIdle();
  await press("button");
  const whileHeld = await overButton();
  await move({ x: -30, y: (await center("button")).y });
  await release();
  expect(whileHeld).not.toBe("button");
  expect(await buttonsAgain()).toEqual({ hovered: "button", acts: true });
});

test.if(own)("a press that dismissed the menu, the focus lost meanwhile and the button released elsewhere: the next thing that arrives ends it", async () => {
  openBarMenu();
  await r.waitForIdle();
  await press("button");
  r.app.debug({ type: "input", action: "windowBlur" });
  await r.waitForIdle();
  const whileHeld = await overButton();
  // Released in the window that took the focus: nothing reaches the dock.
  held = false;
  expect(whileHeld).not.toBe("button");
  expect(await buttonsAgain()).toEqual({ hovered: "button", acts: true });
  r.app.debug({ type: "input", action: "windowFocus" });
  await r.waitForIdle();
});

test.if(own)("the menu closed by Esc while the press that opened it is held: nothing is left over the bar", async () => {
  await press("empty", { button: 2 });
  expect(menu.menuOpen()).toBe(true);
  r.app.focus("bar");
  r.app.debug({ type: "input", action: "key", text: "Escape" });
  menu.closeDockMenu();
  await r.waitForIdle();
  const whileHeld = await overButton();
  await release({ button: 2 });
  expect(whileHeld).toBe("button");
  expect(await buttonsAgain()).toEqual({ hovered: "button", acts: true });
});

test.if(own)("a press that dismissed the menu, then the lock screen or a UAC prompt: back with the button up, the first thing that arrives ends it", async () => {
  openBarMenu();
  await r.waitForIdle();
  await press("button");
  // The secure desktop took the press: no release ever reaches the dock, and the button reads up.
  held = false;
  r.app.debug({ type: "input", action: "windowBlur" });
  r.app.debug({ type: "input", action: "windowFocus" });
  await r.waitForIdle();
  expect(await buttonsAgain()).toEqual({ hovered: "button", acts: true });
});

// Tarve's snapshot carries no accessibility tree; its native tree leaves out what is aria-hidden.
test.if(own)("the shield is no control to a screen reader", async () => {
  openBarMenu();
  await r.waitForIdle();
  const shield = menu.DismissShield() as { props: Record<string, unknown> } | null;
  menu.closeDockMenu();
  expect(shield?.props["aria-hidden"]).toBe(true);
});
