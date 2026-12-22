/** The one colour of an icon or a cover, for the light it casts on the bar. */
export type RGB = [number, number, number];

const HUES = 24;

/**
 * The colour most of the picture's colourful pixels share, made bright enough to be a light; null
 * for a picture in greys. `rgba` is not premultiplied, or `premultiplied`.
 */
export function mainColour(rgba: ArrayLike<number>, premultiplied = false): RGB | null {
  const sums = Array.from({ length: HUES }, () => [0, 0, 0, 0]);
  let opaque = 0;
  let coloured = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3]! / 255;
    if (alpha < 0.5) continue;
    opaque += alpha;
    const [r, g, b] = [0, 1, 2].map((c) => (premultiplied ? rgba[i + c]! / alpha : rgba[i + c]!)) as RGB;
    const most = Math.max(r, g, b);
    const range = most - Math.min(r, g, b);
    if (most < 50 || range / most < 0.25) continue;
    const hue = most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
    const weight = (range / 255) * alpha;
    coloured += alpha;
    const sum = sums[Math.min(HUES - 1, Math.floor((hue / 6) * HUES))]!;
    [r, g, b].forEach((v, c) => (sum[c]! += v * weight));
    sum[3]! += weight;
  }
  if (!opaque || coloured / opaque < 0.06) return null;
  // A colour on the border of two hues counts whole: each one is weighed with its neighbours.
  const around = (h: number) => [sums[(h + HUES - 1) % HUES]!, sums[h]!, sums[(h + 1) % HUES]!];
  const weightOf = (h: number) => around(h).reduce((total, s) => total + s[3]!, 0);
  const best = sums.reduce((top, _, h) => (weightOf(h) > weightOf(top) ? h : top), 0);
  const total = weightOf(best);
  const mean = [0, 1, 2].map((c) => around(best).reduce((sum, s) => sum + s[c]!, 0) / total);
  const [low, high] = [Math.min(...mean), Math.max(...mean)];
  const floor = Math.max(56, (low / high) * 255);
  return mean.map((v) => Math.round(floor + ((v - low) / Math.max(1, high - low)) * (255 - floor))) as RGB;
}

/** What is drawn in the picture (not premultiplied) is white or a light grey, nearly all of it. */
export function allWhite(rgba: ArrayLike<number>) {
  let drawn = 0;
  let white = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3]! / 255;
    if (alpha < 0.25) continue;
    drawn += alpha;
    const [r, g, b] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
    if (Math.min(r, g, b) > 190 && Math.max(r, g, b) - Math.min(r, g, b) < 24) white += alpha;
  }
  return drawn > 0 && white / drawn > 0.92;
}
