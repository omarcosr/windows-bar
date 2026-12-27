/**
 * Screenshot matrix of everything the bar opens, in the one look (panels/options.ts, menu/popup.ts):
 * the panel, the chart panel, the media flyout, the dock menu (a jump list), the hidden icons, the
 * window preview, a tip, the widget peek and the colour loupe, side by side over a bright desktop, in
 * each bar (light, dark default, white pearl) and each look: the user's own, solid, translucent at
 * 30 %, square and 28 px corners, text at 130 %. Each surface opens as the bar opens it, in a
 * window that is the harness's (fake, never shown); the harness's own renderer draws their content.
 *
 *   bun --preload ./scripts/no-effects-preload.ts scripts/surface-shots.tsx [--out <dir>] [--set translucent] [--only <cells>]
 *                                       (WINDOWSBAR_NO_EFFECTS=renderer; <out> in the temp folder)
 *
 * Behind scripts/no-effects.ts: the widgets' charts and calendar it opens reach nothing of the machine.
 * The config lives in a sandbox APPDATA under <out>, so the user's config is never read or written.
 */
import "./require-walls.ts";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "bun:test";

const argv = process.argv.slice(2);
const at = argv.indexOf("--out");
const out = at >= 0 ? argv[at + 1]! : join(process.env.EMPRYO_TMP ?? tmpdir(), "surface-shots");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const win32 = await import("../src/native/win32");
// No window of the machine is shaped, styled or measured for the harness's fake ones.
mock.module("../src/native/win32", () => ({ ...win32, mouseButtonDown: () => false, setWindowShape: () => {}, setNoActivate: () => {}, windowRect: () => ({ left: 0, top: 0, right: 400, bottom: 400 }) }));
const dockWindow = await import("../src/native/dock-window");
mock.module("../src/native/dock-window", () => ({ ...dockWindow, cloak: () => {} }));
const onScreen = await import("../src/menu/on-screen");
// All of them on the screen together: none puts another away.
mock.module("../src/menu/on-screen", () => ({ ...onScreen, surfaceOpened: () => {}, mayOpenOnHover: () => true }));

const { Column, Row, Text, View, Window, createTestRenderer, store } = await import("@tarve/core");
type VNode = import("@tarve/core").VNode;
type AppHandle = import("@tarve/core").AppHandle;
const { config } = await import("../src/config");
const { lightMaterial, modeShown } = await import("../src/theme");
const { surfaceLook } = await import("../src/panels/options");
const { taskbarPrefs } = await import("../src/services/taskbar-prefs");
const { media } = await import("../src/services/media");
const { status } = await import("../src/services/status");
const { desktop } = await import("../src/services/windows");
const tip = await import("../src/menu/hover-tip");
const peek = await import("../src/menu/widget-peek");
const flyout = await import("../src/menu/media-flyout");
const preview = await import("../src/menu/window-preview");
const menu = await import("../src/menu/dock-menu");
const chart = await import("../src/menu/chart-panel");
const panel = await import("../src/menu/panel");
const picker = await import("../src/menu/color-picker");
const { popupFrame, readableOpacity } = await import("../src/menu/popup");
const { revenueSource, demoDaily } = await import("../src/widgets/builtin/finance/shared");
const { Window: BarWindow } = await import("../src/window");
const { kitPanel } = await import("./panel-demo");
const { registerWidget } = await import("../src/widgets/registry");
const { today } = await import("../src/widgets/builtin/clocks/calendar");
// The widget the peek shows: one of the bar's, drawn as it is on the bar.
registerWidget(today);

const SCREENS = [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
const BOX = { x: 8, y: 8, width: 360, height: 240, borderWidth: 360, borderHeight: 240 };
const views = new Map<string, () => VNode>();
let handles = 0x7f000000;
const fake = (id: string, view: () => VNode) => {
  views.set(id, view);
  return {
    id,
    ready: Promise.resolve(),
    closed: new Promise(() => {}),
    // The preview's has none: its live thumbnails and peek would ask DWM about it.
    nativeHandle: () => (id === "preview" ? null : ++handles),
    onEvent: () => () => {},
    onFocusChange: () => () => {},
    onWindowChange: () => () => {},
    onScreensChange: () => () => {},
    screens: async () => ({ screens: SCREENS, cursor: { x: 900, y: 1060 } }),
    update() {},
    flush() {},
    activate() {},
    setBounds() {},
    setMaxFps() {},
    layout: () => ({}),
    layoutAsync: async (ids: string[]) => Object.fromEntries(ids.map((i) => [i, BOX])),
    show() {},
    hide() {},
    setOpacity() {},
    requestAnimationFrame: (run: (time: number) => void) => setTimeout(() => run(performance.now()), 8),
    cancelAnimationFrame: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    clipboard: { writeText: async () => {} },
  };
};
const app = { openWindow: (view: () => VNode, options: { id: string }) => fake(options.id, view), onEvent: () => () => {} } as unknown as AppHandle;
await Promise.all([tip.initHoverTip(app), peek.initWidgetPeek(app), flyout.initMediaFlyout(app), preview.initWindowPreview(app), menu.initDockMenu(app), chart.initChartPanel(app), panel.initPanels(app), picker.initColorPicker(app)]);

Object.assign(config, { hoverPreview: true, previewDelay: 0, widgets: [{ id: "look-peek", type: "clocks-today", config: {} }] });
Object.assign(media, { active: true, title: "Clair de lune", artist: "Claude Debussy", album: "Suite bergamasque", app: "Spotify.exe", playing: false, position: 102, duration: 300, sampledAt: Date.now() });
Object.assign(status, { hasAudio: true, volume: 40, muted: false });
const { dlopen } = await import("bun:ffi");
const desktopWindow = Number(dlopen("user32.dll", { GetDesktopWindow: { args: [], returns: "ptr" } }).symbols.GetDesktopWindow());
desktop.apps = [{ key: "look", name: "Bloco de notas", exe: "", program: "notepad.exe", recent: [], windows: [{ hwnd: desktopWindow, title: "Sem título - Bloco de notas", minimized: false }] }] as never;
const revenue = { period: "30d", compare: true, compareTo: "previous", format: "compact" };
const source = {
  ...revenueSource({
    key: "look",
    anchor: "none",
    title: "Stripe",
    brand: { color: "#635bff", letter: "S" },
    source: "API do Stripe",
    url: "https://dashboard.stripe.com",
    config: revenue as never,
    save() {},
    loadDaily: async (days) => ({ daily: demoDaily(90, 1, days), currency: "usd", demo: true }),
  }),
  applied: () => ({ range: "none" }),
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
// The flyout puts tips away as it opens: the tip comes last of those that open on hover.
flyout.MediaHover({ id: "media:look", delay: 0, children: null }).props.onPointerMove();
preview.hoverApp("look", true);
await sleep(300);
peek.peekWidget("look-peek", true);
await sleep(600);
tip.hoverTip("look-tip", () => ["12:00", "segunda-feira, 1 de janeiro"], true);
await sleep(900);
// Clicked: they keep the screen from here on, which no longer matters.
menu.showDockMenu({
  title: "Visual Studio Code",
  subtitle: "2 janelas",
  sectionTitles: [undefined, "Tarefas"],
  sections: [
    [
      { label: "Fixar na barra de tarefas", icon: { fluent: 0xe718 }, onSelect() {} },
      { label: "Nova janela", icon: { fluent: 0xe8a7 }, onSelect() {} },
    ],
    [{ label: "Abrir pasta", icon: { fluent: 0xe838 }, onSelect() {} }],
    [{ label: "Fechar todas as janelas", icon: { fluent: 0xe711 }, danger: true, onSelect() {} }],
  ],
});
void chart.openChartPanel(source);
void panel.openPanel(kitPanel, "look-tile");
await sleep(900);
const grid = Array.from({ length: 8 }, (_, i) => ({ label: `Ícone ${i}`, icon: { fluent: [0xe7f4, 0xe8be, 0xe720, 0xe774, 0xe753, 0xe7e8, 0xe895, 0xe8b7][i]! }, onSelect() {} }));

/** A surface's view down to its <Window>: the content, with the room its shadow takes. */
function contentOf(id: string): VNode | null {
  const view = views.get(id);
  if (!view) return null;
  let node: VNode = view();
  while (typeof node.type === "function" && node.type !== BarWindow) node = (node.type as (props: unknown) => VNode)(node.props);
  return node.props.children as VNode;
}

const shown = store({ label: "", desk: "" });
/** `--only Menu,Mídia`: those cells alone, in a window small enough to see at full size. */
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1]!.split(",") : null;
const ALL: [string, () => VNode | null][] = [
  ["Painel", () => contentOf("panel")],
  ["Gráfico", () => contentOf("chart-panel")],
  ["Mídia", () => contentOf("media")],
  ["Menu", () => contentOf("menu")],
  ["Ícones ocultos", () => <menu.GridPanel items={grid} />],
  ["Prévia da janela", () => contentOf("preview")],
  ["Dica", () => contentOf("tip")],
  ["Prévia do widget", () => contentOf("peek")],
  ["Conta-gotas", () => contentOf("color-picker")],
];
const CELLS = only ? ALL.filter(([label]) => only.includes(label)) : ALL;
/** The desktops behind: the default matrix's bright, busy one, and the translucent set's dark, bright and mixed ones. */
const DESK = "linear-gradient(135deg, #0f2027, #2c5364 25%, #f4d03f 50%, #e84393 72%, #f5f6fa)";
const DESKS: [string, string][] = [
  ["dark", "linear-gradient(135deg, #000000, #1b1e26 60%, #0b0c10)"],
  ["bright", "linear-gradient(135deg, #ffffff, #fff6cf 60%, #f4f6fb)"],
  ["mixed", DESK],
];
shown.desk = DESK;

const r = await createTestRenderer(
  () => (
    <Window title="surfaces" width={only ? 1000 : 1900} height={only ? 560 : 1180} theme={undefined}>
      <Column style={{ flex: 1, background: shown.desk, padding: 20, gap: 12 }}>
        <Text size={15} weight={700} color="#ffffff" style={{ background: "rgba(0,0,0,0.55)", padding: { left: 8, right: 8, top: 3, bottom: 3 }, radius: 6, alignSelf: "start" }}>
          {shown.label}
        </Text>
        <Row style={{ wrap: true, gap: 18, rowGap: 14, align: "start" }}>
          {CELLS.map(([label, content]) => (
            <Column key={label} style={{ gap: 2, align: "start" }}>
              <Text size={12} weight={600} color="#ffffff" style={{ background: "rgba(0,0,0,0.55)", padding: { left: 6, right: 6, top: 2, bottom: 2 }, radius: 5 }}>
                {label}
              </Text>
              <View style={{ ...popupFrame, align: "start" }}>{content()}</View>
            </Column>
          ))}
        </Row>
      </Column>
    </Window>
  ),
  { headless: true, renderer: "cpu", renderAfterHandlers: false, onError: ({ error, source }) => console.error(`[${source}]`, error) },
);

/** His look as config.json holds it, and the looks the matrix adds. */
const HIS = { corners: "custom", radius: 10, opacity: 30, animation: "elastic" };
const LOOKS: [string, Record<string, unknown>][] = [
  ["his", HIS],
  ["solid", { ...HIS, material: "solid", transparency: "bar" }],
  ["solid-30", { ...HIS, material: "solid" }],
  ["corners-0", { ...HIS, radius: 0 }],
  ["corners-28", { ...HIS, radius: 28 }],
  ["text-130", { ...HIS, textScale: 130 }],
];
const BARS: [string, string, boolean][] = [
  ["light", "light", true],
  ["default", "default", false],
  ["pearl", "pearl", false],
];
/** `--set translucent`: his look at 30 % and from where its text reads over any desktop (popup.ts readableOpacity), on a light, the default (dark) and a dark bar, over each desktop. */
const translucent = argv.includes("--set") && argv[argv.indexOf("--set") + 1] === "translucent";
const shots: { name: string; bar: [string, boolean]; look: Record<string, unknown>; readable?: boolean; desk: string; label: string }[] = translucent
  ? ([["light", "light", true], ["default", "default", false], ["dark", "pearlDark", false]] as const).flatMap(([bar, material, light]) =>
      ([30, "N"] as const).flatMap((opacity) =>
        DESKS.map(([desk, paint]) => ({ name: `${bar}-${opacity}-${desk}`, bar: [material, light] as [string, boolean], look: { ...HIS, opacity: opacity === "N" ? 30 : opacity }, readable: opacity === "N", desk: paint, label: `${bar} · ${desk} desktop` })),
      ),
    )
  : BARS.flatMap(([bar, material, light]) => LOOKS.map(([name, look]) => ({ name: `${bar}-${name}`, bar: [material, light] as [string, boolean], look, desk: DESK, label: `${bar} · ${name}: ${JSON.stringify(look)}` })));
const saved: string[] = [];
for (const shot of shots) {
  config.material = shot.bar[0] as typeof config.material;
  modeShown.light = shot.bar[1];
  config.panels = { "@look": shot.look };
  const opacity = shot.readable ? readableOpacity(surfaceLook(), lightMaterial()) : null;
  if (opacity !== null) config.panels = { "@look": { ...shot.look, opacity } };
  const name = opacity === null ? shot.name : shot.name.replace("-N-", `-${opacity}-`);
  shown.desk = shot.desk;
  shown.label = `${shot.label}: ${JSON.stringify(config.panels["@look"])}`;
  await sleep(60);
  await r.waitForIdle();
  const file = join(out, `${name}.png`);
  await r.capture(file);
  saved.push(file);
}
console.log(saved.join("\n"));
r.close();
process.exit(0);
