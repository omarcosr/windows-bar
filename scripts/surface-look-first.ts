/**
 * surface-look.test.tsx's stand-ins and watchers, loaded in its process as soon as the walls of
 * scripts/no-effects.ts are up (own-process `first`): the bar's menus register their surface and make
 * their popup as their modules load, which the walls do before the test file runs.
 */
import { mock } from "bun:test";

/** The surfaces registered with on-screen.ts. */
export const registered: string[] = [];
/** The windows a createPopup took, with its options. */
export const popups = new Map<string, { fade?: boolean }>();

const win32 = await import("../src/native/win32");
// A button held while the suite runs would keep what opens on hover away; no window of the machine is shaped, styled or measured.
mock.module("../src/native/win32", () => ({ ...win32, mouseButtonDown: () => false, setWindowShape: () => {}, setNoActivate: () => {}, windowRect: () => ({ left: 0, top: 0, right: 400, bottom: 400 }) }));
const dockWindow = await import("../src/native/dock-window");
mock.module("../src/native/dock-window", () => ({ ...dockWindow, cloak: () => {} }));
const onScreen = await import("../src/menu/on-screen");
// mock.module changes the namespaces already imported too: the real functions are taken first.
const register = onScreen.registerSurface;
mock.module("../src/menu/on-screen", () => ({ ...onScreen, registerSurface: (name: string, state: never) => (registered.push(name), register(name as never, state)) }));
const popup = await import("../src/menu/popup");
const create = popup.createPopup;
mock.module("../src/menu/popup", () => ({
  ...popup,
  createPopup: (options: Parameters<typeof popup.createPopup>[0] = {}) => {
    const made = create(options);
    const attach = made.attach;
    made.attach = (app) => {
      popups.set((app as unknown as { id: string }).id, options);
      attach(app);
    };
    return made;
  },
}));
