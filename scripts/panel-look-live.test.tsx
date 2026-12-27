import { afterAll, beforeAll, expect, test } from "bun:test";
import { Text, TestRenderer, View, Window, createTestRenderer } from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * The look the four panels share, live: a view that reads it and a panel drawn with it follow the
 * bar's appearance (its corners and style, motion and elasticity) and the look as they change,
 * without the panel being opened again.
 */
const own = ownProcess(import.meta.path);

async function load() {
  const { config, defaultConfig } = await import("../src/config");
  const options = await import("../src/panels/options");
  const panel = await import("../src/menu/panel");
  const { barTheme } = await import("../src/menu/popup");
  const { disksPanel } = await import("../src/panels/disks");
  const demo = await import("./panel-demo");
  demo.demoDisks();
  return { config, defaultConfig, options, preview: panel.panelPreview(), barTheme, disks: demo.still(disksPanel) };
}

let m: Awaited<ReturnType<typeof load>>;
let r: TestRenderer;

/** What a view reads of each panel's look. */
function Probe() {
  const looks = m.options.PANEL_IDS.map((id) => {
    const look = m.options.panelLook(id);
    return [look.radius, look.motion, look.bounce, look.width];
  });
  return <Text id="probe">{JSON.stringify(looks)}</Text>;
}

beforeAll(async () => {
  if (!own) return;
  m = await load();
  m.config.panels = {};
  r = await createTestRenderer(
    () => (
      <Window title="panel look" width={760} height={900} theme={m.barTheme()}>
        <Probe />
        <View style={{ padding: 20, align: "start" }}>
          <m.preview.View />
        </View>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false },
  );
  m.preview.show(m.disks);
  await r.waitForIdle();
}, 30_000);
afterAll(() => r?.close());

test.if(own)("a view and the panel drawn follow the bar's corners, style, motion and elasticity and the look at once", async () => {
  const { config, options } = m;
  const { bounceOf } = await import("../src/motion");
  const base = m.defaultConfig();
  const read = async () => {
    await r.waitForIdle();
    return JSON.parse((await r.getById("probe").node()).text) as [number, string, number, number][];
  };
  const frame = async () => {
    await r.waitForIdle();
    return (await r.getById("pn-preview").node()).width;
  };
  const set = async (change: Partial<typeof config>) => {
    Object.assign(config, { mode: base.mode, cornerRadius: base.cornerRadius, motion: base.motion, elasticity: base.elasticity }, change);
    return read();
  };
  const widths = [384, 432, 368, 352];
  expect(await set({})).toEqual(widths.map((w) => [18, "smooth", bounceOf(60), w]));
  expect(await set({ cornerRadius: 6 })).toEqual(widths.map((w) => [6, "smooth", bounceOf(60), w]));
  expect(await set({ cornerRadius: 6, mode: "full" })).toEqual(widths.map((w) => [14, "smooth", bounceOf(60), w]));
  expect(await set({ motion: "elastic", elasticity: 10 })).toEqual(widths.map((w) => [18, "elastic", bounceOf(10), w]));
  expect(await set({ motion: "elastic", elasticity: 90 })).toEqual(widths.map((w) => [18, "elastic", bounceOf(90), w]));
  expect(await frame()).toBe(352);
  options.updateLook((l) => options.setLook(options.setLook(l, "width", "custom"), "widthScale", 145));
  expect((await read()).map((l) => l[3])).toEqual([556, 628, 532, 512]);
  expect(await frame()).toBe(512);
  options.updateLook((l) => options.setLook(options.setLook(l, "corners", "custom"), "radius", 0));
  expect((await read()).map((l) => l[0])).toEqual([0, 0, 0, 0]);
  options.resetLook();
  expect(await frame()).toBe(352);
  await set({});
});
