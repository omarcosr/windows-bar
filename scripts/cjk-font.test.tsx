import { afterAll, beforeAll, expect, test } from "bun:test";
import { Column, Text, View, Window, createTestRenderer, type TestRenderer } from "@tarve/core";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownProcess } from "./own-process";
import { readPng } from "./panel-harness";

/**
 * Han characters Japanese and Chinese share are drawn in the forms of the interface's language, the
 * renderer walking the font list glyph by glyph: in Japanese the same as Yu Gothic UI draws them, in
 * Chinese as Microsoft YaHei UI does (直骨角与 differ between the two), in regular and semibold,
 * while Latin letters and digits stay Segoe UI Variable Text's.
 */
const own = ownProcess(import.meta.path);

const HAN = "直骨角与";
const LATIN = "Ag12";
const ROW = { height: 60, width: 300 };
let uiFont: typeof import("../src/i18n").uiFont;
let rows: { id: string; family: string; weight: number; text: string }[] = [];
let r: TestRenderer;
let png: ReturnType<typeof readPng>;

beforeAll(async () => {
  if (!own) return;
  uiFont = (await import("../src/i18n")).uiFont;
  const families = { ja: uiFont("ja-JP"), zh: uiFont("zh-CN"), yu: "Yu Gothic UI", yahei: "Microsoft YaHei UI", segoe: "Segoe UI Variable Text" };
  rows = Object.entries(families).flatMap(([name, family]) =>
    [400, 600].flatMap((weight) => [
      { id: `${name}-${weight}-han`, family, weight, text: HAN },
      { id: `${name}-${weight}-latin`, family, weight, text: LATIN },
    ]),
  );
  r = await createTestRenderer(
    () => (
      <Window title="cjk font" width={ROW.width} height={rows.length * ROW.height}>
        <Column>
          {rows.map((row) => (
            <View key={row.id} id={row.id} style={{ ...ROW, padding: { left: 10 } }}>
              <Text size={40} weight={row.weight} style={{ fontFamily: row.family, lineHeight: 1.2 }}>
                {row.text}
              </Text>
            </View>
          ))}
        </Column>
      </Window>
    ),
    { headless: true, renderer: "cpu" },
  );
  await r.waitForIdle();
  const path = join(mkdtempSync(join(tmpdir(), "cjk-font-")), "rows.png");
  await r.capture(path);
  png = readPng(path);
}, 60_000);
afterAll(() => r?.close());

/** A row's ink (darkness per device pixel) cropped to its bounding box: the glyphs' shapes wherever the line puts them. */
async function ink(id: string) {
  const box = (await r.getById(id).node())!;
  const scale = png.width / ROW.width;
  const top = Math.round(box.y * scale);
  const [w, h] = [Math.round(ROW.width * scale), Math.round(ROW.height * scale)];
  const dark = (x: number, y: number) => 255 - Math.min(...png.at(x, top + y));
  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (dark(x, y) > 40) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  return { w: x1 - x0 + 1, h: y1 - y0 + 1, at: (x: number, y: number) => dark(x0 + x, y0 + y) };
}

/** The mean difference per pixel between two rows' ink, over the larger box: 0 for the same glyphs. */
async function apart(a: string, b: string) {
  const [ia, ib] = [await ink(a), await ink(b)];
  const [w, h] = [Math.max(ia.w, ib.w), Math.max(ia.h, ib.h)];
  const at = (i: typeof ia, x: number, y: number) => (x < i.w && y < i.h ? i.at(x, y) : 0);
  let sum = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sum += Math.abs(at(ia, x, y) - at(ib, x, y));
  return sum / (w * h);
}

test.if(own)("Japanese draws shared Han characters as Yu Gothic UI, Chinese as Microsoft YaHei UI, Latin as Segoe UI Variable Text", async () => {
  for (const weight of [400, 600]) {
    // The same glyphs, up to a pixel's subpixel shade (a mean under 1 of 255).
    const same = {
      jaToYuGothic: (await apart(`ja-${weight}-han`, `yu-${weight}-han`)) < 1,
      zhToYaHei: (await apart(`zh-${weight}-han`, `yahei-${weight}-han`)) < 1,
      jaLatin: (await apart(`ja-${weight}-latin`, `segoe-${weight}-latin`)) < 1,
      zhLatin: (await apart(`zh-${weight}-latin`, `segoe-${weight}-latin`)) < 1,
    };
    expect({ weight, ...same }).toEqual({ weight, jaToYuGothic: true, zhToYaHei: true, jaLatin: true, zhLatin: true });
    // The sample tells the two apart: their forms differ.
    expect(await apart(`yu-${weight}-han`, `yahei-${weight}-han`)).toBeGreaterThan(20);
    expect(await apart(`ja-${weight}-han`, `zh-${weight}-han`)).toBeGreaterThan(20);
  }
});
