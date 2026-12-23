import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "bun:test";

/**
 * The app marked after `steps`, in a process of its own with a sandbox APPDATA (a refresh saves the
 * order of the windows there). `at` is what Windows says: the window in front and the minimized one.
 */
function marked(steps: string): string[] {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-front-"));
  try {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `
        import { mock } from "bun:test";
        import * as win32 from "./src/native/win32.ts";
        import * as worker from "./src/services/shell-worker.ts";
        // No window has these handles.
        const EDITOR = 0x7fff0011, TERMINAL = 0x7fff0012;
        const at = { front: EDITOR, minimized: 0 };
        const window = (hwnd, exe) => ({ hwnd, title: exe, exe, pid: hwnd, minimized: hwnd === at.minimized });
        const known = { get: () => "", wait: async () => "", forget() {}, retain() {} };
        mock.module("./src/native/win32.ts", () => ({
          ...win32,
          foregroundWindow: () => at.front,
          listTaskbarWindows: () => [window(EDITOR, "editor.exe"), window(TERMINAL, "terminal.exe")],
          windowPid: (hwnd) => hwnd,
          ownerOf: () => null,
          isWindowVisible: () => true,
          isMinimized: (hwnd) => hwnd === at.minimized,
          packagedAppId: () => "",
        }));
        mock.module("./src/services/shell-worker.ts", () => ({ ...worker, Answers: class { constructor() { return known; } }, descriptions: known, programs: known }));
        const { desktop, noteForeground, refreshWindows } = await import("./src/services/windows.ts");
        const marks = [];
        const refresh = () => (refreshWindows(), marks.push(desktop.activeKey));
        refresh();
        ${steps}
        console.log(JSON.stringify(marks));
        process.exit(0);`,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    const out = new TextDecoder().decode(result.stdout);
    if (!out) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("an app that came to the front with no foreground event is the one marked at the next refresh", () => {
  expect(marked("at.front = TERMINAL; refresh();")).toEqual(["editor.exe", "terminal.exe"]);
}, 30_000);

test("a late foreground event of a window being minimized does not take the mark from the one now in front", () => {
  expect(marked("Object.assign(at, { front: TERMINAL, minimized: EDITOR }); noteForeground(TERMINAL); noteForeground(EDITOR); refresh();")).toEqual(["editor.exe", "terminal.exe"]);
}, 30_000);
