import { afterAll, beforeAll, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pressable, View, Window, createTestRenderer, readPngRgba, store, type TestRenderer } from "@tarve/core";
import { PanelSlider, SliderKeys } from "../src/menu/panel-kit";
import { barTheme } from "../src/menu/popup";
import { ownProcess } from "./own-process";

/**
 * Keys through Tarve's own key path (focus, then a key event), one native app for the file: the gap
 * SliderKeys works around (docs/tarve-gaps.md), PanelSlider's keys, and a slider whose value moves
 * by itself (Home's song position).
 */
const own = ownProcess(import.meta.path);
const level = store({ value: 30 });
let applies = true;
const asked: number[] = [];
const heard: string[] = [];
/** A playing track: `sample` the position its last sample drew, `now` where it plays now. */
const track = store({ sample: 0, now: 0 });
const seeks: number[] = [];
let landing: (() => void)[] = [];
const spoken: number[] = [];
let r: TestRenderer;

beforeAll(async () => {
  if (!own) return;
  const theme = barTheme();
  r = await createTestRenderer(
    () => (
      <Window title="slider keys" width={340} height={220} theme={theme} style={{ padding: 20, gap: 12, background: "#202020" }}>
        <PanelSlider
          id="slider"
          label="Level"
          glyph={0xe767}
          value={level.value}
          onChange={(value) => {
            asked.push(value);
            if (applies) level.value = value;
          }}
        />
        <Pressable id="pressable" onKeyDown={(key) => heard.push(`pressable ${key}`)} style={{ height: 30 }} />
        <View id="view" focusable onKeyDown={(key) => heard.push(`view ${key}`)} style={{ height: 30 }} />
        <SliderKeys
          id="seek"
          label="Seek"
          value={track.sample}
          min={0}
          max={300}
          step={5}
          now={() => track.now}
          valueText={(position) => (spoken.push(position), `${position} s`)}
          onStep={(position) => {
            seeks.push(position);
            // A seek lands a while later; its new sample is drawn only if the position differs.
            return new Promise<void>((done) =>
              landing.push(() => {
                track.now = position;
                done();
              }),
            );
          }}
        >
          <View style={{ height: 20 }} />
        </SliderKeys>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false },
  );
  await r.waitForIdle();
}, 30_000);
afterAll(() => r?.close());

const land = async () => {
  for (const go of landing.splice(0)) go();
  await r.waitForIdle();
};

test.if(own)("Tarve hands keys to a focusable View, not to a Pressable", async () => {
  await r.getById("pressable").press("ArrowRight");
  await r.getById("view").press("ArrowRight");
  await r.waitForIdle();
  expect(heard).toEqual(["view ArrowRight"]);
});

test.if(own)("PanelSlider takes the arrows, Page Up/Down, Home and End, shows its ring, and a held key steps on", async () => {
  const slider = r.getById("slider");
  const press = async (key: string) => {
    await slider.press(key);
    await r.waitForIdle();
    return level.value;
  };
  const box = await slider.node();
  const scale = (await r.inspect()).scale;
  /** The pixel just above the slider, where its focus ring draws. */
  const above = async () => {
    const path = join(tmpdir(), `slider-keys-${process.pid}-${Math.random().toString(16).slice(2)}.png`);
    await r.capture(path);
    const image = await readPngRgba(path);
    const i = (Math.round((box.y - 3) * scale) * image.width + Math.round((box.x + box.width / 2) * scale)) * 4;
    return [image.rgba[i]!, image.rgba[i + 1]!, image.rgba[i + 2]!].join(",");
  };
  const unfocused = await above();
  expect(await press("ArrowRight")).toBe(31);
  expect(await above()).not.toBe(unfocused);
  expect(await press("ArrowUp")).toBe(32);
  expect(await press("ArrowLeft")).toBe(31);
  expect(await press("ArrowDown")).toBe(30);
  expect(await press("PageUp")).toBe(40);
  expect(await press("PageDown")).toBe(30);
  expect(await press("End")).toBe(100);
  expect(await press("Home")).toBe(0);
  // Held while the service has not applied the steps yet: each repeat asks one step further.
  level.value = 50;
  await r.waitForIdle();
  applies = false;
  asked.length = 0;
  for (let i = 0; i < 5; i++) await slider.press("ArrowRight");
  await r.waitForIdle();
  expect(asked).toEqual([51, 52, 53, 54, 55]);
}, 60_000);

test.if(own)("PanelSlider: a step after the value was moved back starts from it", async () => {
  const slider = r.getById("slider");
  applies = true;
  level.value = 40;
  await r.waitForIdle();
  level.value = 50;
  await r.waitForIdle();
  await slider.press("ArrowRight");
  await r.waitForIdle();
  expect(level.value).toBe(51);
  // A drag back to 50.
  level.value = 50;
  await r.waitForIdle();
  await slider.press("ArrowLeft");
  await r.waitForIdle();
  expect(level.value).toBe(49);
});

test.if(own)("a slider whose value moves by itself steps from the value now, and on from steps not yet answered", async () => {
  const seek = r.getById("seek");
  const press = async (key: string) => {
    await seek.press(key);
    await r.waitForIdle();
  };
  // At 0:05 of a track sampled at 0:00: Left seeks to 0:00, a sample the same as the one drawn.
  track.now = 5;
  await press("ArrowLeft");
  await land();
  // At 1:00, still drawn from the sample at 0:00: Right seeks to 1:05.
  track.now = 60;
  await press("ArrowRight");
  await land();
  expect(seeks).toEqual([0, 65]);
  // A slow seek: a held key steps on from the positions asked.
  track.now = 30;
  seeks.length = 0;
  for (let i = 0; i < 3; i++) await seek.press("ArrowLeft");
  await r.waitForIdle();
  expect(seeks).toEqual([25, 20, 15]);
  await land();
  await press("ArrowRight");
  await land();
  expect(seeks.at(-1)).toBe(20);
});

test.if(own)("a slider whose value moves by itself tells assistive technology the value now", async () => {
  track.now = 42;
  await r.waitForIdle();
  expect(spoken.at(-1)).toBe(42);
  track.now = 43;
  await r.waitForIdle();
  expect(spoken.at(-1)).toBe(43);
});
