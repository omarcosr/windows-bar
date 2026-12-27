import { expect, mock, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Image, View, Window, createTestRenderer, readPngRgba } from "@tarve/core";
import { ownProcess } from "./own-process";

const own = ownProcess(import.meta.path);

test.if(own)("the app's icon is still drawn, and nothing logged, once the file the built exe extracted it to is gone", async () => {
  const dir = mkdtempSync(join(process.env.TEMP ?? ".", "app-icon-"));
  try {
    // The built exe's icon, as Tarve extracts it (%TEMP%\tarve-assets\<sha256>\icon-<hash>.png).
    const extracted = join(dir, "icon-rwbj7rz7.png");
    copyFileSync(join(import.meta.dir, "..", "assets", "icon.png"), extracted);
    mock.module("../assets/icon.png", () => ({ default: extracted }));
    const { appIcon } = await import("../src/app-icon");
    // A temp cleanup while the bar runs.
    rmSync(extracted);
    const errors: string[] = [];
    const r = await createTestRenderer(
      () => (
        <Window title="app icon" width={40} height={40}>
          <View style={{ width: 40, height: 40, padding: 10, background: "#000000" }}>
            <Image src={appIcon} width={20} height={20} fit="contain" />
          </View>
        </Window>
      ),
      { headless: true, renderer: "cpu", renderAfterHandlers: false, onError: ({ error }) => void errors.push(error.message) },
    );
    try {
      await r.waitForIdle();
      await Bun.sleep(300);
      await r.waitForIdle();
      const shot = join(dir, "shot.png");
      await r.capture(shot);
      const { rgba } = await readPngRgba(shot);
      // The icon's blue, on the black around it; an image that failed draws a grey placeholder there.
      let blue = 0;
      for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 2]! > rgba[i]! + 60) blue++;
      expect({ errors, drawn: blue > 50 }).toEqual({ errors: [], drawn: true });
    } finally {
      r.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
