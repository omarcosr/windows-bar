import { afterAll, expect, mock, test } from "bun:test";
import * as native from "../src/native/status";

// The default speaker: takes a level or refuses it, as the test says.
const real = { ...native };
const speaker = { level: 40, muted: false, takes: true };
mock.module("../src/native/status", () => ({
  ...real,
  setVolume: (level: number) => {
    if (speaker.takes) speaker.level = level;
    return speaker.takes;
  },
  readVolume: () => ({ level: speaker.level, muted: speaker.muted, device: "Speakers" }),
}));
const { changeVolume, status } = await import("../src/services/status");
afterAll(() => mock.module("../src/native/status", () => real));

test("a volume the speaker takes is shown at once", () => {
  speaker.takes = true;
  changeVolume(70);
  expect(status.volume).toBe(70);
  expect(speaker.level).toBe(70);
});

test("a volume the speaker refuses gives way to its own, read again", () => {
  speaker.takes = false;
  changeVolume(20);
  expect(speaker.level).toBe(70);
  expect(status.volume).toBe(70);
});
