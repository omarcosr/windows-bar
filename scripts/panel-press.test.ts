import { expect, test } from "bun:test";
import { pressGate, pressPlace } from "../src/menu/panel-press";

/** A pointer click on the current page: its press (`clickCount` its place in the run), then whether the click acts. */
const click = (gate: ReturnType<typeof pressGate>, clickCount: number) => {
  gate.pressed(clickCount);
  return gate.takes(clickCount);
};

test("the second click of the double click that opened a page acts on nothing there; a new click does", () => {
  const gate = pressGate();
  gate.pageCame();
  // Restart: the first click opens the confirmation page under the pointer.
  expect(click(gate, 1)).toBe(true);
  gate.pageCame();
  // Its second click lands on "Restart" there, and a third on "Restart anyway".
  expect(click(gate, 2)).toBe(false);
  expect(click(gate, 3)).toBe(false);
  // A deliberate click (a new run: after the double-click time, or elsewhere) acts at once.
  expect(click(gate, 1)).toBe(true);
  // A double click begun on this page acts as before.
  expect(click(gate, 2)).toBe(true);
});

test("a page no press brought in (Esc came back to it) takes the repeat of a run begun before: the second click on Home's date after Esc", () => {
  const gate = pressGate();
  gate.pageCame(true);
  // The date's click opens the calendar; Esc comes back before the double-click time is out.
  expect(click(gate, 1)).toBe(true);
  gate.pageCame();
  gate.pageCame();
  expect(gate.pressTakes(2)).toBe(true);
  expect(click(gate, 2)).toBe(true);
  // A click on the calendar, then Esc: that click may have been what left it, its run's repeat acts on nothing.
  gate.pageCame();
  expect(click(gate, 1)).toBe(true);
  gate.pageCame();
  expect(click(gate, 2)).toBe(false);
});

test("the repeat of the double click on the tile that opened the panel acts on nothing in it", () => {
  const gate = pressGate();
  gate.pageCame(true);
  expect(gate.pressTakes(2)).toBe(false);
  expect(click(gate, 2)).toBe(false);
  expect(click(gate, 1)).toBe(true);
});

test("a press that went down before the page came in does not act on its release", () => {
  const gate = pressGate();
  gate.pressed(1);
  gate.pageCame();
  expect(gate.takes(1)).toBe(false);
});

test("a slider pressed by the repeat of the double click that opened its page does not move", () => {
  const gate = pressGate();
  gate.pressed(1);
  gate.pageCame();
  expect(gate.pressTakes(2)).toBe(false);
  gate.pressed(2);
  expect(gate.pressTakes(1)).toBe(true);
  gate.pressed(1);
  // The second press of a run begun on this page drags as usual.
  expect(gate.pressTakes(2)).toBe(true);
});

test("a key held since before the page came in does not activate through it by auto-repeat; pressed anew it does", () => {
  const gate = pressGate();
  gate.key("Enter", true, false);
  expect(gate.takes(0)).toBe(true);
  gate.pageCame();
  gate.key("Enter", true, true);
  expect(gate.takes(0)).toBe(false);
  gate.key("Enter", false, false);
  gate.key("Enter", true, false);
  expect(gate.takes(0)).toBe(true);
});

test("a key already repeating when the window got the keyboard counts as held from before", () => {
  const gate = pressGate();
  gate.pageCame();
  gate.key("Space", true, true);
  expect(gate.takes(0)).toBe(false);
  gate.key("Space", false, false);
  expect(gate.takes(0)).toBe(true);
});

test("a key whose release went to another window holds nothing once the panel lost the keyboard: the next Enter and assistive technology act", () => {
  const gate = pressGate();
  gate.pageCame();
  // Enter on Customise: the settings window comes up and takes the keyboard, and with it Enter's release.
  gate.key("Enter", true, false);
  gate.keysLost();
  // The panel opened again.
  gate.keysLost();
  gate.pageCame();
  expect(gate.takes(0)).toBe(true);
  gate.key("Enter", true, false);
  expect(gate.takes(0)).toBe(true);
});

test("assistive technology (no key, no press) acts on a page that came in", () => {
  const gate = pressGate();
  gate.pageCame();
  expect(gate.takes(0)).toBe(true);
});

test("the place of the press that changed the page refuses destructive presses until the pointer left it, past the double-click rectangle; no time lets it", () => {
  const place = pressPlace(() => ({ width: 4, height: 4 }));
  expect(place.refuses({ x: 100, y: 200 })).toBe(false);
  place.pressedAt({ x: 100, y: 200 });
  // Within the rectangle and the few px past it: the same place, however long it stays.
  for (const p of [{ x: 100, y: 200 }, { x: 106, y: 194 }, { x: 94, y: 206 }]) {
    expect(place.moved(p)).toBe(false);
    expect(place.refuses(p)).toBe(true);
  }
  expect(place.held).toBe(true);
  // Off it: let go at once, and a press back at the same place acts.
  expect(place.moved({ x: 107, y: 200 })).toBe(true);
  expect(place.held).toBe(false);
  expect(place.refuses({ x: 100, y: 200 })).toBe(false);
  // Leaving the surface leaves the place too.
  place.pressedAt({ x: 10, y: 10 });
  expect(place.moved(null)).toBe(true);
  expect(place.refuses({ x: 10, y: 10 })).toBe(false);
});

test("a finger's or a pen's place is a touch target's (48 logical px), past which a tap elsewhere acts and lets it go", () => {
  const place = pressPlace(() => ({ width: 4, height: 4 }));
  for (const pointerType of ["touch", "pen"]) {
    place.pressedAt({ x: 100, y: 200 }, pointerType);
    for (const p of [{ x: 120, y: 200 }, { x: 80, y: 220 }, { x: 128, y: 172 }]) {
      expect(place.moved(p)).toBe(false);
      expect(place.refuses(p)).toBe(true);
    }
    expect(place.refuses({ x: 100, y: 229 })).toBe(false);
    expect(place.moved({ x: 100, y: 229 })).toBe(true);
  }
  // A mouse's stays the double-click rectangle's.
  place.pressedAt({ x: 100, y: 200 }, "mouse");
  expect(place.refuses({ x: 107, y: 200 })).toBe(false);
});
