import { expect, mock, test } from "bun:test";
import { ownProcess } from "./own-process";

/**
 * The strip's colour is the app's right above the bar, also with the pointer's crest drawn over it in
 * the colour before (dock/wave-window.tsx waveRise): read back, that colour would keep the bar on the
 * app that was in front.
 */
const own = ownProcess(import.meta.path, { walls: "walls" });

const BAR_TOP = 1392;
const APP = 0x20;

test.if(own)("another app in front gives the bar its colour, with the edge straight or wavy", async () => {
  const { Wave, crestTop } = await import("../src/dock/wave");
  const { waveCrest } = await import("../src/widgets/magnify");
  let app: [number, number, number] = [0, 0, 0];
  let bar: [number, number, number] = [250, 0, 0];
  let rise = (_x: number) => 0;
  const read: { x: number; y: number }[] = [];
  const win32 = await import("../src/native/win32");
  mock.module("../src/native/win32", () => ({
    ...win32,
    foregroundWindow: () => APP,
    isWindowVisible: () => true,
    windowClass: () => "App",
    windowPid: () => 1,
    exePathOf: () => "C:\\app.exe",
    windowRect: (hwnd: number) => (hwnd === APP ? { left: 0, top: 0, right: 2560, bottom: BAR_TOP } : { left: 0, top: BAR_TOP, right: 2560, bottom: 1440 }),
    monitorOf: () => ({ work: { left: 0, top: 0, right: 2560, bottom: BAR_TOP } }),
    // The screen: the app, and over it the wave in the bar's colour.
    screenPixels: async (points: { x: number; y: number }[]) => (read.push(...points), points.map(({ x, y }) => (y >= BAR_TOP - rise(x) ? bar : app))),
  }));
  const windows = await import("../src/services/windows");
  mock.module("../src/services/windows", () => ({ ...windows, foregroundApp: () => APP }));
  const events = await import("../src/native/shell-events");
  let emit = (_event: unknown) => {};
  mock.module("../src/native/shell-events", () => ({ ...events, watchScrolled: () => () => {}, onShellEvent: (fn: typeof emit) => ((emit = fn), () => {}) }));
  const { appColor, watchAppColor } = await import("../src/services/app-color");

  const front = async (colour: typeof app) => {
    app = colour;
    emit({ type: "foreground" });
    await new Promise((done) => setTimeout(done, 400));
  };
  const watch = () => watchAppColor(() => 0x10 as never, () => true, () => false, (x) => rise(x));

  watch();
  await front([0, 122, 204]);
  expect(appColor.color).toBe("rgb(0,122,204)");
  expect(new Set(read.map((p) => p.y))).toEqual(new Set([BAR_TOP - 6]));

  for (const height of [6, 12, 24]) {
    const settings = { height, ...waveCrest(), still: false };
    const wave = new Wave(settings);
    wave.pointer(1280);
    for (let i = 0; i < 60; i++) wave.step(1 / 240);
    const span = { start: 0, length: 2560, corner: 0 };
    rise = (x) => Math.ceil(wave.heightAt(x, span));
    bar = [0, 122, 204];
    read.length = 0;
    watch();
    await front([30, 30, 30]);
    expect(appColor.color).toBe("rgb(30,30,30)");
    // Right past the crest, not further up than it goes.
    for (const p of read) expect(p.y).toBeGreaterThanOrEqual(BAR_TOP - Math.ceil(crestTop(settings)) - 7);
    bar = [30, 30, 30];
    await front([0, 122, 204]);
    expect(appColor.color).toBe("rgb(0,122,204)");
  }
});
