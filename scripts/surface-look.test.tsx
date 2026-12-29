import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Column, TestRenderer, Window, createTestRenderer, readPngRgba, store, type AppHandle, type RgbaImage, type VNode } from "@tarve/core";
import * as tarve from "@tarve/core";
import { ownProcess } from "./own-process";

/**
 * One look for everything the bar opens (panels/options.ts, menu/popup.ts, menu/look.ts): every
 * surface on-screen.ts knows, opened as the bar opens it, draws its fill, edge and corners as the
 * look says (popupSurface), its text at the look's size and its accent as the look's, opens and
 * closes through createPopup, whose motion is the look's, and follows a change of the look while it
 * is open. A surface on-screen.ts registers that this file has no way to open fails it.
 */
// Behind scripts/no-effects.ts: it opens every surface of the bar, widgets' charts and calendar among them.
const own = ownProcess(import.meta.path, { walls: "renderer", first: "scripts/surface-look-first.ts", moves: true });

/** An own opacity ("transparency" stored: a look of this build, options.ts upgradeLook), without motion. */
const OWN = { transparency: "custom", animation: "none" };
/** Plain and square, then translucent at the least opacity, round, large, accented and springing. */
const PLAIN = { ...OWN, material: "solid", opacity: 100, corners: "custom", radius: 0, textScale: 100 };
const BOLD = { material: "solid", transparency: "custom", opacity: 30, corners: "custom", radius: 28, textScale: 130, accent: "custom", accentColor: "#ff00ff", animation: "elastic", speed: 200 };
/** Windows' accent here, and the shades of it a surface would draw (look.ts accent, theme.ts accentMark); the look's own as look.ts draws it on a dark bar. */
const WINDOWS_ACCENT = "#00c000";
const WINDOWS_SHADES = ["#00c000", "0,192,0", "107,218,107"];
const OWN_SHADE = "rgb(255,107,255)";
/** The dark default material's edge and shadow (popup.ts), the same on every surface. */
const EDGE = "linear-gradient(180deg, rgba(255,255,255,0.2), rgba(255,255,255,0.07))";
const SHADOW = "0 2px 6px rgba(0,0,0,0.4)";
const SCREENS = [{ x: 0, y: 0, width: 1920, height: 1080, scale: 1, primary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
const BOX = { x: 8, y: 8, width: 360, height: 240, borderWidth: 360, borderHeight: 240 };
/** The test's window's width, in logical px. */
const WIDTH = 1400;
/** The desktops a see-through surface is checked over: its two ends, the middle, and a busy picture. */
const BACKDROPS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  grey: "#808080",
  gradient: "linear-gradient(135deg, #0f2027, #2c5364 25%, #f4d03f 50%, #e84393 72%, #f5f6fa)",
};
/** Every opacity the look offers, at its ends and between. */
const OPACITIES = [30, 60, 100];
/** Each bar material (in each mode it takes: light where true), as the bar and, on the default one, solid. */
const BARS: [string, boolean, boolean][] = [
  ["default", false, false],
  ["default", false, true],
  ["crystal", false, false],
  ["crystal", false, true],
  ["ice", false, false],
  ["ice", false, true],
  ["smoke", false, false],
  ["light", false, false],
  ["light", false, true],
  ["pearl", false, false],
  ["pearlDark", false, false],
  ["default", true, false],
  ["default", true, true],
];

/** Each surface's window, as a fake one: what the bar would show, drawn here by the test's own renderer instead. */
interface Fake {
  id: string;
  view?: () => VNode;
  opacity: number[];
  [key: string]: unknown;
}
const windows = new Map<string, Fake>();
const errors: string[] = [];
function fake(id: string, view?: () => VNode, native: number | null = null): Fake {
  const changes: ((change: { change: string }) => void)[] = [];
  const w: Fake = {
    id,
    view,
    opacity: [],
    ready: Promise.resolve(),
    closed: new Promise(() => {}),
    nativeHandle: () => native,
    onEvent: () => () => {},
    onFocusChange: () => () => {},
    onWindowChange: (listen: (change: { change: string }) => void) => (changes.push(listen), () => {}),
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
    hide: () => setTimeout(() => changes.forEach((listen) => listen({ change: "hide" })), 1),
    setOpacity: (value: number) => void w.opacity.push(value),
    requestAnimationFrame: (run: (time: number) => void) => setTimeout(() => run(performance.now()), 8),
    cancelAnimationFrame: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  };
  return w;
}

/** Window handles of no window: what Windows would be asked of them (cloak, shape, styles) is the test's to answer (load). */
let handles = 0x7f000000;

async function load() {
  // Its stand-ins for win32, dock-window, on-screen and popup went in before the bar's modules loaded.
  const { registered, popups } = await import("./surface-look-first");
  const onScreen = await import("../src/menu/on-screen");
  const popup = await import("../src/menu/popup");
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
  const kit = await import("../src/menu/panel-kit");
  const { revenueSource, demoDaily } = await import("../src/widgets/builtin/finance/shared");
  const { Window: BarWindow } = await import("../src/window");
  const { registerWidget } = await import("../src/widgets/registry");
  // The widget a peek shows where one is placed (the contrast test places it): one of the bar's.
  registerWidget((await import("../src/widgets/builtin/clocks/calendar")).today);
  const { SURFACES } = onScreen;
  // The preview's window has no handle: its live thumbnails and peek would ask DWM about it.
  const app = {
    openWindow: (view: () => VNode, options: { id: string }) => windows.set(options.id, fake(options.id, view, options.id === "preview" ? null : ++handles)).get(options.id),
    onEvent: () => () => {},
  } as unknown as AppHandle;
  await Promise.all([tip.initHoverTip(app), peek.initWidgetPeek(app), flyout.initMediaFlyout(app), preview.initWindowPreview(app), menu.initDockMenu(app), chart.initChartPanel(app), panel.initPanels(app)]);

  Object.assign(config, { material: "default", hoverPreview: true, previewDelay: 0, fadePopups: false });
  modeShown.light = false;
  taskbarPrefs.accent = WINDOWS_ACCENT;
  // Paused: its time would tick between two drawings.
  Object.assign(media, { active: true, title: "Clair de lune", artist: "Debussy", album: "Suite bergamasque", app: "Spotify.exe", playing: false, position: 40, duration: 300, sampledAt: Date.now() });
  Object.assign(status, { hasAudio: true, volume: 40, muted: false });
  // Only windows that exist are previewed: the desktop always does.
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
    // Not what the tile shows: its "Use on the tile" is the accent button.
    applied: () => ({ range: "none" }),
  };
  const content = () => (
    <Column style={{ gap: kit.space(8) }}>
      <kit.PanelHeader title="Discos" subtitle="2 unidades" />
      <kit.RowItem icon={0xeda2} title="Disco local (C:)" subtitle="120 GB livres de 476 GB" />
      <kit.PanelButton label="Abrir" variant="accent" onClick={() => {}} />
    </Column>
  );
  const disks = { id: "disks", width: 352, View: content };
  const grid = Array.from({ length: 7 }, (_, i) => ({ label: `Ícone ${i}`, icon: { fluent: 0xe7f4 }, onSelect() {} }));

  /** How each surface opens as the bar opens it, the window it shows in, and how it goes (the pointer leaving what it opened on first: it opens again on the next hover). */
  const hover = flyout.MediaHover({ id: "media:look", delay: 0, children: null }).props;
  const surfaces: Record<string, { window: string; open: () => void; close: () => void; ready?: (nodes: NodeSnapshot[]) => boolean }> = {
    tip: { window: "tip", open: () => tip.hoverTip("look-tip", () => ["12:00", "segunda-feira, 1 de janeiro"], true), close: () => (tip.hoverTip("look-tip", () => [], false), tip.hideTip()) },
    peek: { window: "peek", open: () => peek.peekWidget("look-peek", true), close: () => (peek.peekWidget("look-peek", false), peek.hidePeek()) },
    flyout: { window: "media", open: () => hover.onPointerMove(), close: () => (hover.onPointerLeave(), flyout.hideMediaFlyout()) },
    preview: { window: "preview", open: () => preview.hoverApp("look", true), close: () => (preview.hoverApp("look", false), preview.hidePreview(true)) },
    menu: {
      window: "menu",
      open: () =>
        menu.showDockMenu({
          title: "Visual Studio Code",
          subtitle: "2 janelas",
          sectionTitles: [undefined, "Tarefas"],
          sections: [[{ label: "Nova janela", icon: { fluent: 0xe8a7 }, onSelect() {} }], [{ label: "Fechar todas as janelas", icon: { fluent: 0xe711 }, danger: true, onSelect() {} }]],
        }),
      close: () => menu.closeDockMenu(),
    },
    hidden: { window: "menu", open: () => menu.showDockMenu({ id: "look-grid", grid: true, sections: [grid] }, { activate: false }), close: () => menu.closeDockMenu() },
    chart: { window: "chart-panel", open: () => void chart.openChartPanel(source), close: () => chart.closeChartPanel(), ready: (nodes) => nodes.some((n) => n.id === "cp-plot") },
    panel: { window: "panel", open: () => void panel.openPanel(disks, "look-tile"), close: () => void panel.closePanel() },
  };
  return { config, lightMaterial, modeShown, popup, surfaceLook, onScreen, SURFACES, surfaces, BarWindow, registered, popups };
}

let m: Awaited<ReturnType<typeof load>>;
let r: TestRenderer;
type NodeSnapshot = Awaited<ReturnType<TestRenderer["inspect"]>>["nodes"][number];
/** The window whose content the test's renderer draws, over a desktop of `backdrop`. */
const drawn = store({ id: "", backdrop: "transparent" });

/** A surface's view down to its <Window>: that window's theme and content. */
function windowOf(view: () => VNode) {
  let node: VNode = view();
  while (typeof node.type === "function" && node.type !== m.BarWindow) node = (node.type as (props: unknown) => VNode)(node.props);
  return node.props as { theme?: never; children?: VNode };
}

beforeAll(async () => {
  if (!own) return;
  m = await load();
  r = await createTestRenderer(
    () => {
      const w = windows.get(drawn.id);
      const shown = w?.view ? windowOf(w.view) : null;
      return (
        <Window title="surfaces" width={WIDTH} height={1000} theme={shown?.theme}>
          <Column style={{ flex: 1, background: drawn.backdrop }}>{shown?.children ?? null}</Column>
        </Window>
      );
    },
    { headless: true, renderer: "cpu", renderAfterHandlers: false, onError: ({ error, source }) => errors.push(`[${source}] ${error instanceof Error ? error.message : String(error)}`) },
  );
}, 60_000);
afterAll(() => r?.close());

const TARVE = new Set<unknown>(Object.values(tarve));

/** The tree a view draws, its own components (not Tarve's) run where they can be outside a render. */
function expand(node: unknown, out: VNode[] = []): VNode[] {
  if (Array.isArray(node)) {
    for (const child of node) expand(child, out);
    return out;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return out;
  const v = node as VNode;
  if (typeof v.type === "function" && !TARVE.has(v.type)) {
    try {
      return expand((v.type as (props: unknown) => unknown)(v.props), out);
    } catch {
      // One of Tarve's components with state (component()): it sets up only in a render.
    }
  }
  out.push(v);
  expand(v.props?.children, out);
  return out;
}

/** The nodes a popup's surface style marks: its fill, edge and shadow, all popupSurface's. */
const surfaceNodes = (view: () => VNode) => expand(view()).filter((n) => n.props?.style?.boxShadow && n.props.style.borderColor);

const glyph = (text: string) => /^[\ue000-\uf8ff]+$/.test(text);
/** The text the renderer laid out (not icon glyphs), with its height. */
async function texts() {
  const snapshot = await r.waitForIdle();
  return snapshot.nodes.filter((n: NodeSnapshot) => n.kind === "text" && n.text.trim() && !glyph(n.text.trim())).map((n) => ({ text: n.text, height: n.height }));
}

/** Every string a drawn tree's props and styles hold (colours among them), its children's aside. */
function strings(nodes: VNode[]) {
  const out: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (value: unknown, depth: number) => {
    if (typeof value === "string") out.push(value);
    else if (value && typeof value === "object" && depth < 4 && !seen.has(value)) {
      seen.add(value);
      for (const [key, inner] of Object.entries(value)) if (key !== "children") walk(inner, depth + 1);
    }
  };
  for (const n of nodes) walk(n.props, 0);
  return out.join("\n");
}

/** Surfaces with no text of their own: the peek draws the widget as the bar does, the hidden icons only icons. */
const TEXTLESS = ["peek", "hidden"];

const setLook = async (look: Record<string, unknown>) => {
  m.config.panels = { "@look": look };
  await new Promise((done) => setTimeout(done, 20));
};

async function until(what: string, ok: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`${what}: never`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

test.if(own)("every surface on-screen.ts knows registers itself, and this test opens each", () => {
  expect([...new Set(m.registered)].sort()).toEqual([...m.SURFACES].sort());
  expect(Object.keys(m.surfaces).sort()).toEqual([...m.SURFACES].sort());
});

test.if(own)("each surface opened takes fill, edge, corners, accent and text from the look, and follows it while open", async () => {
  const failures: string[] = [];
  for (const name of m.SURFACES) {
    const s = m.surfaces[name];
    if (!s) {
      failures.push(`${name}: no way to open it here`);
      continue;
    }
    const w = windows.get(s.window)!;
    await setLook(PLAIN);
    s.open();
    await until(`${name} opens`, () => m.onScreen.onScreen().some((up) => up.name === name));
    drawn.id = s.window;
    if (s.ready) for (let i = 0; i < 100 && !s.ready((await r.waitForIdle()).nodes); i++) await new Promise((done) => setTimeout(done, 20));
    const plain = await texts();
    const plainNodes = surfaceNodes(w.view!);
    // The look changes while the surface is open: what it draws follows, without opening it again.
    await setLook(BOLD);
    const bold = await texts();
    const boldNodes = surfaceNodes(w.view!);
    if (!plainNodes.length) failures.push(`${name}: no surface drawn with popupSurface`);
    for (const [look, nodes, fill] of [
      ["plain", plainNodes, "rgb(44,44,44)"],
      // BOLD's 30 %, drawn as chosen.
      ["bold", boldNodes, "rgba(44,44,44,0.3)"],
    ] as const) {
      for (const n of nodes) {
        const st = n.props.style;
        if (st.background !== fill) failures.push(`${name} ${look}: fill ${st.background}`);
        if (st.borderWidth !== 1 || st.borderColor !== EDGE || st.boxShadow !== SHADOW) failures.push(`${name} ${look}: edge ${st.borderWidth} ${st.borderColor} ${st.boxShadow}`);
        const radius = look === "plain" ? 0 : 28;
        // A tip's at most a pill (below).
        if (name === "tip" ? !(st.radius <= radius && (radius === 0 || st.radius > 0)) : st.radius !== radius) failures.push(`${name} ${look}: corners ${st.radius}`);
      }
    }
    // The tip's corners: at most half of the height drawn.
    if (name === "tip") {
      const box = (await r.inspect()).nodes.find((n: NodeSnapshot) => n.id === "tip-surface");
      const radius = boldNodes[0]?.props.style.radius ?? 0;
      if (!box || radius > box.height / 2 + 0.5) failures.push(`tip: corners ${radius} on ${box?.height} px`);
    }
    // Text: each the look's size, drawn so (a line 1.3 times as tall), none cut to the old height.
    if (plain.map((t) => t.text).join("|") !== bold.map((t) => t.text).join("|")) failures.push(`${name}: other text at 130 %: ${plain.map((t) => t.text)} / ${bold.map((t) => t.text)}`);
    else
      plain.forEach((t, i) => {
        const ratio = bold[i]!.height / t.height;
        if (ratio < 1.2) failures.push(`${name}: "${t.text}" ${t.height} px → ${bold[i]!.height} px at 130 %`);
      });
    if (!TEXTLESS.includes(name) && !plain.length) failures.push(`${name}: no text drawn`);
    // Accent: none of Windows' where the look has its own; the look's where the surface draws one.
    const colours = strings(expand(w.view!()));
    for (const shade of WINDOWS_SHADES) if (colours.includes(shade)) failures.push(`${name}: Windows' accent (${shade}) with the look's own`);
    if ((name === "flyout" || name === "chart") && !colours.includes(OWN_SHADE)) failures.push(`${name}: not the look's accent`);
    s.close();
    await until(`${name} closes`, () => !m.onScreen.onScreen().some((up) => up.name === name));
  }
  drawn.id = "";
  await setLook(PLAIN);
  expect([...failures, ...errors]).toEqual([]);
}, 120_000);

test.if(own)("each surface opens and closes through createPopup, which moves in the look's motion and at its speed", async () => {
  for (const name of m.SURFACES) expect(m.popups.has(m.surfaces[name]!.window)).toBe(true);
  // The panel's own fade: a panel fades in even without the bar's \"Fade in\".
  expect(m.popups.get("panel")?.fade).toBe(true);
  const { config, popup } = m;
  /** Opens a popup in `look`: its first opacity, and how long it takes to be whole. */
  async function opens(look: Record<string, unknown>, fadePopups: boolean, fade = false) {
    config.fadePopups = fadePopups;
    await setLook(look);
    const w = fake("motion", undefined, ++handles);
    const p = popup.createPopup({ fade, cloak: () => {} });
    p.attach(w as unknown as AppHandle);
    p.place({ x: 0, y: 0, width: 100, height: 100 }, 1);
    const start = performance.now();
    p.show();
    await until("whole", () => w.opacity.length > 0 && w.opacity.at(-1) === 1, 3000);
    const ms = performance.now() - start;
    p.hide();
    return { first: w.opacity[0], ms };
  }
  const none = await opens({ animation: "none" }, true, true);
  expect(none.first).toBe(1);
  // Smooth: a fade where the bar's "Fade in" or the popup asks for one, else at once.
  expect((await opens({ animation: "smooth" }, false)).first).toBe(1);
  const smooth = await opens({ animation: "smooth" }, true);
  expect(smooth.first).toBe(0);
  expect((await opens({ animation: "smooth" }, false, true)).first).toBe(0);
  const fast = await opens({ animation: "smooth", speed: 200 }, true);
  const slow = await opens({ animation: "smooth", speed: 50 }, true);
  expect(fast.ms).toBeLessThan(smooth.ms);
  expect(slow.ms).toBeGreaterThan(smooth.ms * 1.5);
  // Elastic springs also without "Fade in".
  expect((await opens({ animation: "elastic" }, false)).first).toBe(0);
  config.fadePopups = false;
  await setLook(PLAIN);
}, 60_000);

const linear = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = (c: readonly number[]) => 0.2126 * linear(c[0]!) + 0.7152 * linear(c[1]!) + 0.0722 * linear(c[2]!);
const contrast = (a: readonly number[], b: readonly number[]) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;

/**
 * A text's contrast as drawn: its most inked pixel against what lies around its glyphs (the median of
 * its box's top and bottom rows, which the line's leading keeps clear). null for a box too small to tell.
 */
function inkContrast(image: RgbaImage, n: NodeSnapshot, scale: number) {
  const x0 = Math.max(0, Math.floor(n.x * scale));
  const x1 = Math.min(image.width, Math.ceil((n.x + n.width) * scale));
  const y0 = Math.max(0, Math.floor(n.y * scale));
  const y1 = Math.min(image.height, Math.ceil((n.y + n.height) * scale));
  if (x1 - x0 < 2 || y1 - y0 < 3) return null;
  const at = (x: number, y: number) => {
    const i = (y * image.width + x) * 4;
    return [image.rgba[i]!, image.rgba[i + 1]!, image.rgba[i + 2]!];
  };
  const edge: number[][] = [];
  for (let x = x0; x < x1; x++) edge.push(at(x, y0), at(x, y1 - 1));
  const around = [0, 1, 2].map((c) => median(edge.map((p) => p[c]!)));
  let most = 1;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) most = Math.max(most, contrast(at(x, y), around));
  return most;
}

test.if(own)("on every bar material at every opacity, text reads at 4.5:1 and glyphs at 3:1: over any desktop from where the primary text can, below that over the surface's own tone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "surface-contrast-"));
  const file = join(dir, "shot.png");
  /** Each text that does not reach its contrast somewhere: its least, and where (opacity/desktop). */
  const failures = new Map<string, { least: number; where: string[] }>();
  /** Each surface's worst text, as a share of what it must reach. */
  const worst: Record<string, { share: number; at: string }> = {};
  // The peek's widget, drawn as on the bar: its text is the peek's here.
  const widgets = m.config.widgets;
  m.config.widgets = [{ id: "look-peek", type: "clocks-today", config: {} }] as never;
  try {
    for (const name of m.SURFACES) {
      const s = m.surfaces[name]!;
      await setLook({ ...OWN, opacity: 100 });
      s.open();
      await until(`${name} opens`, () => m.onScreen.onScreen().some((up) => up.name === name));
      drawn.id = s.window;
      if (s.ready) for (let i = 0; i < 100 && !s.ready((await r.waitForIdle()).nodes); i++) await new Promise((done) => setTimeout(done, 20));
      for (const [bar, solid, light] of BARS) {
        m.config.material = bar as never;
        m.modeShown.light = light;
        for (const opacity of OPACITIES) {
          await setLook({ ...OWN, material: solid ? "solid" : "bar", opacity });
          // From where the primary text reads over any desktop, over every one; under it, over the surface's own tone.
          const readable = m.popup.readableOpacity(m.surfaceLook(), m.lightMaterial());
          const desktops = opacity >= readable ? Object.keys(BACKDROPS) : [m.lightMaterial() ? "white" : "black"];
          for (const backdrop of desktops) {
            drawn.backdrop = BACKDROPS[backdrop]!;
            const nodes = (await r.waitForIdle()).nodes.filter((n: NodeSnapshot) => n.kind === "text" && n.text.trim());
            await r.capture(file);
            const image = await readPngRgba(file);
            const scale = image.width / WIDTH;
            const where = `${bar}${solid ? " solid" : ""}${light ? " light" : ""}`;
            for (const n of nodes) {
              const measured = inkContrast(image, n, scale);
              // No ink at all: not drawn now (the preview's close button shows on hover).
              if (measured === null || measured < 1.05) continue;
              const least = glyph(n.text.trim()) ? 3 : 4.5;
              const at = `${where} ${opacity} % (readable from ${readable}) over ${backdrop}, "${n.text.trim()}" ${measured.toFixed(2)}:1`;
              if (!worst[name] || measured / least < worst[name].share) worst[name] = { share: measured / least, at };
              if (measured < least) {
                const key = `${name} ${where} "${n.text.trim()}"`;
                const seen = failures.get(key) ?? failures.set(key, { least: measured, where: [] }).get(key)!;
                seen.least = Math.min(seen.least, measured);
                seen.where.push(`${opacity}/${backdrop}`);
              }
            }
          }
        }
      }
      s.close();
      await until(`${name} closes`, () => !m.onScreen.onScreen().some((up) => up.name === name));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    m.config.widgets = widgets;
    m.config.material = "default";
    m.modeShown.light = false;
    drawn.backdrop = "transparent";
    drawn.id = "";
    await setLook(PLAIN);
  }
  console.log(Object.entries(worst).map(([name, w]) => `${name}: ${w.at}`).join("\n"));
  expect([...[...failures].map(([key, f]) => `${key} ${f.least.toFixed(2)}:1 at ${f.where.join(" ")}`), ...errors]).toEqual([]);
}, 600_000);
