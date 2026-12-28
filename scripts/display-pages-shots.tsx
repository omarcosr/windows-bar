/**
 * Screenshots of the settings window's pages for bars on several displays (src/gallery/bars.ts), in
 * Tarve's headless test renderer: Position with one display and the default (as before), and with a
 * second display (the choice of where the bar shows, "Como o Windows" described); "Na barra" and
 * "Adicionar" with one display (no switch), then with a bar on every display: the main bar's list, the
 * other displays' (the tray icons' card saying why it is not offered) and that list empty. Each with
 * the bar dark and white (pearl). The config lives in a sandbox APPDATA under <out>.
 *
 *   bun --preload ./scripts/no-effects-preload.ts scripts/display-pages-shots.tsx [--out <dir>]   (WINDOWSBAR_NO_EFFECTS=renderer; <out> in the temp folder)
 *
 * Behind scripts/no-effects.ts: the Add page's previews reach nothing of the machine.
 */
import "./require-walls.ts";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const at = argv.indexOf("--out");
const out = at >= 0 ? argv[at + 1]! : join(process.env.EMPRYO_TMP ?? tmpdir(), "display-pages");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createTestRenderer } = await import("@tarve/core");
await import("../src/widgets/builtin");
const { config } = await import("../src/config");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { getWidget } = await import("../src/widgets/registry");
const bars = await import("../src/gallery/bars");
const { GalleryView, prepareGallery, setGalleryPage } = await import("../src/gallery/Gallery");
const { clearShelf } = await import("../src/gallery/Widgets");

setGalleryPage("position");
prepareGallery();
const r = await createTestRenderer(GalleryView, { headless: true, renderer: "cpu", renderAfterHandlers: false });
const saved: string[] = [];
const shot = async (name: string) => {
  await r.waitForIdle();
  await new Promise((resolve) => setTimeout(resolve, 400));
  await r.waitForIdle();
  const path = join(out, `${name}.png`);
  await r.capture(path);
  saved.push(path);
};
const search = async (text: string) => {
  const input = r.locator((n) => n.kind === "input", "the search");
  await input.waitFor();
  await input.fill(text);
};

try {
  for (const [look, bar] of [
    ["dark", { material: "default", colorMode: "dark" }],
    ["light", { material: "pearl", colorMode: "light" }],
  ] as const) {
    Object.assign(config, bar, { multiMonitor: "primary", secondaryWidgets: null });
    clearShelf();
    bars.displays.count = 1;
    taskbarPrefs.mmEnabled = false;
    for (const page of ["position", "placed", "add"] as const) {
      setGalleryPage(page);
      await shot(`one-display-${page}-${look}`);
    }

    bars.displays.count = 2;
    config.multiMonitor = "system";
    setGalleryPage("position");
    await shot(`two-displays-position-${look}`);

    config.multiMonitor = "all";
    bars.chooseList("main");
    setGalleryPage("placed");
    await shot(`all-displays-placed-main-${look}`);
    bars.chooseList("others");
    await shot(`all-displays-placed-others-${look}`);
    setGalleryPage("add");
    await search(getWidget("tray")!.name);
    await shot(`all-displays-add-others-tray-${look}`);
    await search("");
    config.secondaryWidgets = [];
    setGalleryPage("placed");
    await shot(`all-displays-placed-others-empty-${look}`);
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
console.log(saved.join("\n"));
r.close();
process.exit(process.exitCode ?? 0);
