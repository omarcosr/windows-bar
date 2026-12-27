/**
 * Screenshot harness for the dock's menu (src/menu/dock-menu.tsx) in its real popup window: one menu
 * opened once, then drawn in each look while it stays open, at rest and with a row under the pointer.
 *
 *   bun scripts/menu-shots.tsx --looks default:dark,default:light,...   (scripts/looks.ts)
 *   --out <dir>                                                          default %EMPRYO_TMP%\menu-shots
 *
 * The config lives in a sandbox APPDATA under <out>, so the user's dock config is never read or written.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "menu-shots");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp, Window, View } = await import("@tarve/core");
const { config } = await import("../src/config");
const { modeShown } = await import("../src/theme");
const { glyph, initDockMenu, showDockMenu } = await import("../src/menu/dock-menu");
const { popupsOnScreen } = await import("../src/menu/popup");
const { looksFrom } = await import("./looks");

const app = createApp(
  () => (
    <Window title="Menu shots" width={200} height={60}>
      <View />
    </Window>
  ),
  { debug: true, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
await app.ready;
await initDockMenu(app);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noop = () => {};
const { screens } = await app.screens();
const screen = screens.find((s) => s.primary) ?? screens[0]!;
showDockMenu(
  {
    title: "Visual Studio Code",
    subtitle: "2 janelas",
    sectionTitles: [undefined, "Tarefas"],
    sections: [
      [
        { label: "Fixar na barra de tarefas", icon: glyph.pin, onSelect: noop },
        { label: "Nova janela", icon: { fluent: 0xe8a7 }, onSelect: noop },
      ],
      [
        { label: "Abrir pasta", icon: { fluent: 0xe838 }, onSelect: noop },
        { label: "Configurações", icon: { fluent: 0xe713 }, onSelect: noop },
      ],
      [{ label: "Fechar todas as janelas", icon: { fluent: 0xe711 }, danger: true, onSelect: noop }],
    ],
  },
  { at: { x: screen.x + Math.round(screen.width / 3), y: screen.y + screen.height - 10 }, activate: false },
);
await sleep(1200);
const menu = popupsOnScreen()[0]?.handle;
if (!menu) {
  console.error("menu-shots: the menu did not open");
  process.exit(1);
}
const saved: string[] = [];
for (const { material, light, tag } of looksFrom(argv)) {
  config.material = material;
  modeShown.light = light;
  menu.debug({ type: "input", action: "move", x: 2, y: 2 });
  await sleep(600);
  await menu.capture(join(out, `menu-${tag}.png`));
  // The first command's row under the pointer.
  menu.debug({ type: "input", action: "move", x: 90, y: 97 });
  await sleep(400);
  await menu.capture(join(out, `menu-${tag}-hover.png`));
  saved.push(join(out, `menu-${tag}.png`));
}
console.log(saved.join("\n"));
process.exit(0);
