import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";

/**
 * In a bar's own process (`bar`: "main", or another display's origin), with a sandbox APPDATA: whether
 * the tray icons have a place on it, and whether acquiring the taskbar host (what the tray and the
 * apps' badges do) starts hosting Explorer's tray messages. Its input stays open, as the main bar
 * holds another bar's (runtime/bar-channel.ts).
 */
async function tray(bar: string): Promise<{ trayIcons: boolean; clock: boolean; hosted: boolean }> {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-bar-tray-"));
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
        import { mock } from "bun:test";
        ${bar === "main" ? "" : `process.argv.push("--bar", ${JSON.stringify(bar)});`}
        const host = await import("./src/native/tray-host.ts");
        let hosted = false;
        mock.module("./src/native/tray-host.ts", () => ({ ...host, startTrayHost: () => void (hosted = true), stopTrayHost() {}, broadcastTaskbarButtonCreated() {}, broadcastTaskbarCreated() {} }));
        const { registerWidget } = await import("./src/widgets/registry.ts");
        registerWidget((await import("./src/widgets/builtin/tray.tsx")).default);
        const { onThisBar } = await import("./src/widgets/host.ts");
        const { acquireTaskbarHost } = await import("./src/services/taskbar-host.ts");
        acquireTaskbarHost()();
        console.log(JSON.stringify({ trayIcons: onThisBar("tray"), clock: onThisBar("tray-clock"), hosted }));
        process.exit(0);`,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    child.stdin.end();
    if (!out) throw new Error(err);
    return JSON.parse(out);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("the tray icons and Explorer's tray messages are the main bar's: another bar neither draws the tray nor hosts it, and keeps its clock", async () => {
  expect(await tray("main")).toEqual({ trayIcons: true, clock: true, hosted: true });
  expect(await tray("1920,0")).toEqual({ trayIcons: false, clock: true, hosted: false });
}, 60_000);
