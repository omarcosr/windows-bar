import { afterAll, beforeAll, expect, test } from "bun:test";
import { View, Window, createTestRenderer, type TestRenderer } from "@tarve/core";
import { barTheme } from "../src/menu/popup";
import { ui } from "../src/theme";
import { Tile } from "../src/widgets/ui";
import { ownProcess } from "./own-process";

/**
 * A dock tile's hover (its tip and a panel that opens on hover) as Tarve delivers it: the tile's card
 * and its HitReach, the bar's whole height around the card, are one place to the pointer.
 */
const own = ownProcess(import.meta.path);
const calls: boolean[] = [];
let r: TestRenderer;

beforeAll(async () => {
  if (!own) return;
  r = await createTestRenderer(
    () => (
      <Window title="tile hover" width={320} height={200} theme={barTheme()} style={{ padding: 60, gap: 80, direction: "row", align: "center" }}>
        <Tile onClick={() => {}} tip={{ id: "tip:tile", lines: () => ["Tile"] }} panelHover={(on) => calls.push(on)}>
          <View style={{ width: 60 }} />
        </Tile>
        <View id="away" style={{ width: 60, height: 20 }} />
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false },
  );
  await r.waitForIdle();
}, 30_000);
afterAll(() => r?.close());

test.if(own)("the hover lasts while the pointer crosses between the tile's card and its HitReach, and ends off both", async () => {
  const tile = await r.getById("tip:tile").node();
  const reach = (ui.dock.height - ui.tile.height) / 2;
  expect(reach).toBeGreaterThan(2);
  const at = async (y: number) => {
    await r.getById("tip:tile").hover({ x: tile.width / 2, y });
    await r.waitForIdle();
    return calls.at(-1);
  };
  const states = [await at(-reach / 2), await at(tile.height / 2), await at(tile.height + reach / 2), await at(tile.height / 2), await at(-reach / 2)];
  expect(states).toEqual([true, true, true, true, true]);
  await r.getById("away").hover({ x: 30, y: 10 });
  await r.waitForIdle();
  // No leave while it crossed: every "off" comes after the last "on".
  expect(calls.indexOf(false)).toBeGreaterThan(calls.lastIndexOf(true));
});
