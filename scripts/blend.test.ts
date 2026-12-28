import { expect, test } from "bun:test";
import { layOver } from "../src/dock/blend";

const lin = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
/** `colour` at alpha `a` (0-255) over `ground`, laid as the screen lays it. */
const laid = (colour: number[], a: number, ground: number[], linear: boolean) => {
  const to = [...ground, 255];
  layOver(to, (colour[0]! * a) / 255, (colour[1]! * a) / 255, (colour[2]! * a) / 255, a, linear);
  return to;
};

test("without HDR a see-through colour is laid in the screen's own values", () => {
  expect(laid([255, 255, 255], 51, [0, 100, 200], false)).toEqual([51, 131, 211, 255]);
});

test("with HDR it is laid as Windows was measured to lay it: how much of white, black and grey shows at each alpha", () => {
  const alphas = [16, 32, 64, 96, 128, 192, 240];
  const white = [3.4, 8.3, 22.6, 43.7, null, null, null];
  const black = [31.0, 59.6, 107.5, 150, 184.1, 232.8, 251.7];
  const grey = [29, 48.5, 91.6, 129, 162, 215, 247];
  for (const [i, a] of alphas.entries()) {
    const share = (got: number, own: number, under: number) => (255 * (lin(got) - lin(under))) / (lin(own) - lin(under));
    if (white[i]) expect(Math.abs(share(laid([255, 255, 255], a, [0, 0, 0], true)[0]!, 255, 0) - white[i]!)).toBeLessThan(1.5);
    expect(Math.abs(share(laid([0, 0, 0], a, [120, 120, 120], true)[0]!, 0, 120) - black[i]!)).toBeLessThan(5);
    expect(Math.abs(share(laid([120, 120, 120], a, [0, 0, 0], true)[0]!, 120, 0) - grey[i]!)).toBeLessThan(5);
  }
});

test("a colour of no alpha changes nothing, and a whole one takes the place of what is under it", () => {
  for (const linear of [false, true]) {
    expect(laid([200, 10, 10], 0, [30, 60, 90], linear)).toEqual([30, 60, 90, 255]);
    for (const [c, v] of laid([200, 10, 40], 255, [30, 60, 90], linear).entries()) expect(Math.abs(v - [200, 10, 40, 255][c]!)).toBeLessThanOrEqual(1);
  }
});
