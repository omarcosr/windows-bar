import { expect, test } from "bun:test";
import { unseenIn } from "../src/native/win32";

type Box = Parameters<typeof unseenIn>[0];

// Two screens side by side, the right one shorter: below it lies no screen at all.
const left: Box = [0, 0, 1920, 1080];
const right: Box = [1920, 0, 3200, 720];

test("a window is unseen when windows cover the parts of it on a screen; a gap between screens shows nothing", () => {
  // Over both screens and the gap below the right one.
  const frame: Box = [1500, 500, 2500, 1000];
  const overLeft: Box = [1400, 400, 1920, 1100];
  const overRight: Box = [1920, 400, 2600, 720];
  expect(unseenIn(frame, [left, right], [overLeft, overRight])).toBe(true);
  expect(unseenIn(frame, [left, right], [overLeft])).toBe(false);
  expect(unseenIn(frame, [left, right], [])).toBe(false);
  // Off every screen, in the gap or past them.
  expect(unseenIn([2000, 800, 2400, 1000], [left, right], [])).toBe(true);
  expect(unseenIn([3300, 0, 3400, 100], [left, right], [])).toBe(true);
});
