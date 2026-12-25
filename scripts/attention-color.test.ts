import { expect, test } from "bun:test";
import { parseHexColor } from "../src/widgets/builtin/apps/attention";

test("a hand-edited attention colour that is not text reads as no colour instead of throwing", () => {
  expect(parseHexColor(123)).toBeUndefined();
  expect(parseHexColor(null)).toBeUndefined();
  expect(parseHexColor(" #F9A ")).toBe("#ff99aa");
  expect(parseHexColor("#ff99a4")).toBe("#ff99a4");
  expect(parseHexColor("rosa")).toBeUndefined();
});
