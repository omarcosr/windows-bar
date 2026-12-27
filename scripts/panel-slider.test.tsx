import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window, createTestRenderer, memo, readPngRgba, store, waitFor } from "@tarve/core";
import { PanelSlider } from "../src/menu/panel-kit";
import { barTheme } from "../src/menu/popup";
import { ownProcess } from "./own-process";

const own = ownProcess(import.meta.path);

/**
 * PanelSlider against a service that takes a change, refuses it at once (sets the value asked and
 * puts the old one back in the same tick, as changeVolume does when Windows refuses), or holds the
 * value asked while it applies and refuses later (brightness over DDC). As in the panel window, a
 * handler renders nothing by itself (renderAfterHandlers: false) and the slider sits in a memo, as
 * in Quick Settings' Settled parts: a store that ends where it began renders nothing there.
 */
test.if(own)("PanelSlider shows the value the service holds: accepted, refused at once, refused later", async () => {
  const level = store({ value: 30 });
  let answer: "accept" | "refuse" | "ignore" | "later" = "accept";
  const pending: (() => void)[] = [];
  let asked = 0;
  const onChange = (value: number) => {
    asked++;
    if (answer === "ignore") return;
    const was = level.value;
    level.value = value;
    if (answer === "refuse") level.value = was;
    else if (answer === "later") pending.push(() => (level.value = was));
  };
  const Part = memo((p: { value: number }) => <PanelSlider id="slider" label="Level" glyph={0xe767} value={p.value} onChange={onChange} />);
  const theme = barTheme();
  const r = await createTestRenderer(
    () => (
      <Window title="slider" width={340} height={80} theme={theme} style={{ padding: 20, background: "#202020" }}>
        <Part value={level.value} />
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false },
  );
  try {
    await r.waitForIdle();
    const box = await r.getById("slider").node();
    const height = box.height;
    /** Clicks the slider where `fraction` of its travel is; once the slider has asked for the change. */
    const clickAt = async (fraction: number) => {
      const before = asked;
      const x = box.x + height / 2 + fraction * (box.width - height);
      r.app.debug({ type: "input", action: "move", x, y: box.y + height / 2 });
      r.app.debug({ type: "input", action: "down", clickCount: 1 });
      r.app.debug({ type: "input", action: "up" });
      await waitFor(() => asked > before);
    };
    let shot = 0;
    /** The fill's right edge, as a fraction of the slider's travel, once every movement has ended. */
    const fill = async () => {
      // On the test's motion clock: a transition the last step started may begin on the frame it draws.
      for (let i = 0; i < 4 && (i < 2 || (await r.inspect()).activeMotions); i++) await r.advanceMotion(1000);
      const scale = (await r.inspect()).scale;
      const path = join(tmpdir(), `panel-slider-${process.pid}-${shot++}.png`);
      await r.capture(path);
      const image = await readPngRgba(path);
      const y = Math.round((box.y + height / 2) * scale);
      const at = (x: number) => {
        const i = (y * image.width + Math.round(x * scale)) * 4;
        return [image.rgba[i]!, image.rgba[i + 1]!, image.rgba[i + 2]!];
      };
      const filled = at(box.x + height + 2);
      const track = at(box.x + box.width - 4);
      const near = (a: number[], b: number[]) => Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!) + Math.abs(a[2]! - b[2]!);
      let edge = box.x + box.width;
      for (let x = box.x + height + 2; x < box.x + box.width - 4; x += 0.5) {
        const p = at(x);
        if (near(p, track) < near(p, filled)) {
          edge = x;
          break;
        }
      }
      return (edge - box.x - height) / (box.width - height);
    };

    expect(await fill()).toBeCloseTo(0.3, 1);
    // Taken.
    await clickAt(0.6);
    expect(level.value).toBe(60);
    expect(await fill()).toBeCloseTo(0.6, 1);
    // Refused at once: the store ends where it began (changeVolume), or is never written (changeBrightness with no source).
    answer = "refuse";
    await clickAt(0.85);
    expect(level.value).toBe(60);
    expect(await fill()).toBeCloseTo(0.6, 1);
    answer = "ignore";
    await clickAt(0.9);
    expect(level.value).toBe(60);
    expect(await fill()).toBeCloseTo(0.6, 1);
    // Held while it applies: no jump back meanwhile; refused later, back to the value held before.
    answer = "later";
    await clickAt(0.2);
    expect(level.value).toBe(20);
    expect(await fill()).toBeCloseTo(0.2, 1);
    for (const refuse of pending.splice(0)) refuse();
    expect(await fill()).toBeCloseTo(0.6, 1);
  } finally {
    r.close();
  }
}, 60_000);
