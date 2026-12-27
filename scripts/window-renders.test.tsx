import { expect, mock, test } from "bun:test";
import type { TopWindow } from "../src/native/win32";
import { ownProcess } from "./own-process";

/**
 * What other apps' windows cost the dock's render: a view that lists the windows as the apps widget
 * does (windowsPoller.acquire while it renders, then reads each app and its windows' handles), on
 * fake windows, with the shell worker answering each lookup a moment later as the real one does.
 * A window that gets a button renders it once as it comes and once as it goes; its app ID landing,
 * a title changing (a console's progress) and a window without a button render nothing.
 */
const own = ownProcess(import.meta.path);

// No window has these handles.
const A = 0x7fff0021, B = 0x7fff0022, TOOL = 0x7fff0023;
const listed: TopWindow[] = [];
const win = (hwnd: number, exe: string, title = exe): TopWindow => ({ hwnd: hwnd as never, title, exe, pid: hwnd, minimized: false });

if (own) {
  // The shell worker, answering every lookup 5 ms later: no ID, no description, no icon.
  (globalThis as { Worker: unknown }).Worker = class {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    postMessage({ seq, job }: { seq: number; job: { op: string } }) {
      setTimeout(() => this.onmessage?.({ data: [{ seq, value: job.op === "icon" ? null : "" }] }), 5);
    }
    unref() {}
    terminate() {}
  };
  const win32 = { ...(await import("../src/native/win32")) };
  mock.module("../src/native/win32", () => ({
    ...win32,
    listTaskbarWindows: () => listed.map((w) => ({ ...w })),
    foregroundWindow: () => null,
    windowPid: (hwnd: number) => hwnd,
    ownerOf: () => null,
    isWindowVisible: (hwnd: number) => listed.some((w) => Number(w.hwnd) === hwnd),
    cloakedOff: () => false,
    isMinimized: () => false,
    packagedAppId: () => "",
  }));
}

test.if(own)("a window renders the dock once as it comes and once as it goes; its ID landing, its title changing and a window without a button render nothing", async () => {
  const { createTestRenderer, View, Window } = await import("@tarve/core");
  const windows = await import("../src/services/windows");
  listed.push(win(A, "C:\\Apps\\editor.exe"));
  let renders = 0;
  let acquired = false;
  const r = await createTestRenderer(
    () => {
      renders++;
      // As the apps widget's setup, which runs while the dock renders.
      if (!acquired) {
        acquired = true;
        windows.windowsPoller.acquire();
      }
      return (
        <Window title="window renders" width={200} height={40}>
          <View style={{ direction: "row" }}>
            {windows.desktop.apps.map((app) => (
              <View key={app.key} id={app.name} style={{ width: 10 * app.windows.map((w) => Number(w.hwnd)).length, height: 10 }} />
            ))}
          </View>
        </Window>
      );
    },
    { headless: true, renderer: "cpu", renderAfterHandlers: false },
  );
  const settle = async () => {
    await Bun.sleep(80);
    await r.waitForIdle();
  };
  try {
    await settle();
    const step = async (change: () => void) => {
      const before = renders;
      change();
      await settle();
      return renders - before;
    };
    const steps = {
      opened: await step(() => (listed.push(win(B, "C:\\Apps\\console.exe", "Building 0%")), windows.windowShown(B))),
      retitled: await step(() => ((listed[1]!.title = "Building 50%"), windows.scheduleRefresh())),
      noButton: await step(() => windows.windowShown(TOOL)),
      closed: await step(() => (listed.splice(1, 1), windows.windowGone(B))),
    };
    expect(steps).toEqual({ opened: 1, retitled: 0, noButton: 0, closed: 1 });
    // The title is still there for what shows it (a labelled button, the preview).
    listed.push(win(B, "C:\\Apps\\console.exe", "Building 0%"));
    windows.windowShown(B);
    await settle();
    listed[1]!.title = "Building 90%";
    windows.scheduleRefresh();
    await settle();
    expect(windows.desktop.apps.find((app) => app.windows.some((w) => Number(w.hwnd) === B))?.windows[0]?.title).toBe("Building 90%");
  } finally {
    r.close();
  }
}, 60_000);
