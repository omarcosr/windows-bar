import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA. */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-flyout-"));
  try {
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("the media flyout stays closed when the pointer leaves the tile while it is opening", () => {
  const after = run<{ shows: number; open: boolean }>(`
    import { MediaHover, initMediaFlyout, mediaFlyoutOpen } from "./src/menu/media-flyout.tsx";
    let answer;
    let shows = 0;
    const window = {
      ready: Promise.resolve(),
      nativeHandle: () => null,
      onEvent() {},
      screens: () => new Promise((resolve) => (answer = resolve)),
      update() {},
      layoutAsync: () => new Promise((resolve) => setTimeout(() => resolve({}), 2)),
      show: () => shows++,
      hide() {},
      setBounds() {},
      setOpacity() {},
      requestAnimationFrame() {},
    };
    await initMediaFlyout({ openWindow: () => window });
    const tile = MediaHover({ id: "media:test", delay: 0, children: null });
    tile.props.onPointerMove();
    while (!answer) await new Promise((r) => setTimeout(r, 1));
    answer({ screens: [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }], cursor: { x: 900, y: 1060 } });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    tile.props.onPointerLeave();
    await new Promise((r) => setTimeout(r, 400));
    console.log(JSON.stringify({ shows, open: mediaFlyoutOpen() }));
    process.exit(0);`);
  expect(after).toEqual({ shows: 0, open: false });
}, 30_000);
