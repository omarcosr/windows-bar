/**
 * See-through colours laid over an opaque one as DWM lays windows over each other: in the screen's own
 * values, or in linear light on a display with HDR or automatic colour management on
 * (native/colour-mode.ts), where a light over a dark bar shows some twice as bright.
 */

const LIN = Float32Array.from({ length: 1021 }, (_, i) => {
  const v = i / 1020;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
/** By the root of the light: as fine in the dark as the eye. */
const SHOWN = Float32Array.from({ length: 4096 }, (_, i) => {
  const l = (i / 4095) ** 2;
  return 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
});
/** The light a value of the screen (0-255) gives, 0-1, and the value that gives it. */
export const light = (v: number) => LIN[v <= 0 ? 0 : v >= 255 ? 1020 : (v * 4 + 0.5) | 0]!;
export const shown = (l: number) => SHOWN[l >= 1 ? 4095 : (Math.sqrt(l) * 4095 + 0.5) | 0]!;

/**
 * How much of a colour DWM lays in linear light for its alpha `x`: less than that of a pale one, more of
 * a dark one, as they would show laid in the screen's own values. For white `eased(x)`, for black what
 * that leaves turned around, and between them by its luminance. Measured on black, white and grey at 12
 * alphas each over three grounds (Windows 11 26200, HDR, its SDR white at 288 nits): within 0.012 of it.
 */
const eased = (x: number) => x * x + (0.165 - 0.09 * x) * (x - x * x);
export const laidShare = (x: number, luminance: number) => luminance * eased(x) + (1 - luminance) * (1 - eased(1 - x));

/** The alpha DWM lays `share` of a colour of that luminance for: laidShare turned around. */
export function alphaFor(share: number, luminance: number) {
  if (share <= 0 || share >= 1) return Math.max(0, Math.min(1, share));
  let [lo, hi] = [0, 1];
  for (let i = 0; i < 11; i++) {
    const mid = (lo + hi) / 2;
    if (laidShare(mid, luminance) < share) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Lays premultiplied (r, g, b, a) over `to`, into it (0-255); `linear` only over an opaque one: what else lies under it is not known. */
export function layOver(to: number[], r: number, g: number, b: number, a: number, linear: boolean) {
  if (a <= 0) return;
  if (linear && to[3]! >= 254.5) {
    const own = 255 / a;
    const [lr, lg, lb] = [light(r * own), light(g * own), light(b * own)];
    const share = laidShare(Math.min(1, a / 255), 0.2126 * lr + 0.7152 * lg + 0.0722 * lb);
    to[0] = shown(lr * share + light(to[0]!) * (1 - share));
    to[1] = shown(lg * share + light(to[1]!) * (1 - share));
    to[2] = shown(lb * share + light(to[2]!) * (1 - share));
    return;
  }
  const keep = 1 - a / 255;
  to[0] = r + to[0]! * keep;
  to[1] = g + to[1]! * keep;
  to[2] = b + to[2]! * keep;
  to[3] = a + to[3]! * keep;
}
