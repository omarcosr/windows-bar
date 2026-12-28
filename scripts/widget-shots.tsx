/**
 * Screenshot harness for dock widgets: a standalone window (no single instance, no AppBar, no tray
 * host) that draws the gallery preview of each chosen widget type on the dock background at the
 * real tile height and saves one PNG per bar height (app.capture: physical pixels, the screen's scale).
 *
 *   bun --preload ./scripts/no-effects-preload.ts scripts/widget-shots.tsx --group hardware   (WINDOWSBAR_NO_EFFECTS=window)
 *                        types whose name starts with "hardware-" ("core" = the core widgets)
 *   … scripts/widget-shots.tsx --types system,tray-clock   exact types
 *   --heights 40,48,64   bar heights (default 40,48,64)
 *   --live               also the live variant ("shot:<type>", ticking, on scripts/sample-feeds.ts's answers)
 *   --hover              one extra PNG per type with the pointer resting on its tile
 *   --set <json>         settings of the bar's to draw them with, e.g. {"blockHover":"plate"}
 *   --out <dir>          default %EMPRYO_TMP%\widget-shots (in the temp folder: the walls let nothing else be written)
 *   --name <prefix>      file name prefix (default the group or "types")
 *   --tips               with --hover: also the dock's hover tip (its own window, above the bottom
 *                        of the screen), saved by a screen grab of the bottom 260 px as <name>-<h>-tip-<type>.png;
 *                        the grab is a process of its own, which the walls refuse
 *
 * Behind scripts/no-effects.ts: its window is on screen, but the widgets host nothing, send no request
 * (the live ones are fed made-up answers), open no secret and read nothing of the user's profile.
 * The config lives in a sandbox APPDATA under <out>, so the user's dock config is never read or written.
 */
import "./require-walls.ts";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { feedFetch } from "./no-effects.ts";
import { liveFeed } from "./sample-feeds.ts";

feedFetch(liveFeed);

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "widget-shots");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp, View, Row, Column, Text, Image } = await import("@tarve/core");
const { Window } = await import("../src/window");
const { config, glassBar, pearlBar } = await import("../src/config");
const { nacreOver, pearlOf } = await import("../src/glass/pearl");
await import("../src/widgets/builtin");
const { allWidgets } = await import("../src/widgets/registry");
const { mountWidget, setWidgetApp } = await import("../src/widgets/host");
const { dockBackground, modeShown, ui } = await import("../src/theme");
const { buildScene, raster } = await import("../src/glass/crystal");
const { glassOf } = await import("../src/glass/state");
const { systemScale } = await import("../src/native/shell-icon");
type BarMaterial = import("../src/config").BarMaterial;

const CORE = ["system", "clock-weather", "now-playing", "revenue", "tray-clock", "tray-language", "tray-status"];
const group = arg("--group");
const wanted = arg("--types")?.split(",").map((s) => s.trim()).filter(Boolean);
const defs = allWidgets().filter((d) =>
  wanted ? wanted.includes(d.type) : group === "core" ? CORE.includes(d.type) : group ? d.type.startsWith(group + "-") || d.type === group : true,
);
if (!defs.length) {
  console.error("no widget types match", { group, wanted });
  process.exit(1);
}
const heights = (arg("--heights") ?? "40,48,64").split(",").map(Number);
Object.assign(config, JSON.parse(arg("--set") ?? "{}"));
const live = argv.includes("--live");
const hover = argv.includes("--hover");
const tips = argv.includes("--tips");
const prefix = arg("--name") ?? group ?? "types";
/**
 * `--looks default:dark,light:light,...`: the bar in each material and mode, over one wallpaper (glass
 * made of it as the bar's glass window makes it), one PNG per look and height. Without it the plain dark bar.
 */
const looks = (arg("--looks") ?? "").split(",").filter(Boolean).map((l) => {
  const [material, mode] = l.split(":");
  return { material: material as BarMaterial, light: mode === "light" };
});
/** Wide enough for the widest widget: the bar runs across the window like the full bar. */
const BAR_W = 660;
/** A wallpaper of Windows 11's blues, from light to dark, which light glass has to lift and dark glass to hold down. */
function wall(width: number, height: number) {
  const r = raster(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const t = x / width;
      r.data.set([Math.round(40 + 150 * t), Math.round(70 + 120 * t), Math.round(140 + 100 * t), 255], (y * width + x) * 4);
    }
  return r;
}
const scenes = new Map<string, import("@tarve/core").ImageRgbaSource>();
/** The bar's glass over that wallpaper, `height` logical px high. */
function glassPicture(height: number) {
  const s = systemScale();
  const key = JSON.stringify([config.material, modeShown.light, height]);
  let known = scenes.get(key);
  if (!known) {
    const [w, h] = [Math.round(BAR_W * s), Math.round(height * s)];
    const body = { x: 0, y: 0, w, h, r: 18 * s };
    const pearl = pearlBar() ? pearlOf() : undefined;
    const { shown } = buildScene(wall(w, h), { bodies: [body], glass: glassOf(), scale: s, shadow: 0, pearl });
    if (pearl) nacreOver(shown, body, pearl, s);
    known = { rgba: new Uint8Array(shown.data.buffer), width: w, height: h, premultiplied: true, cacheKey: `shot-glass:${key}` };
    scenes.set(key, known);
  }
  return known;
}

const variants = defs.flatMap((d) => [
  { def: d, id: `preview:${d.type}`, preview: true },
  ...(live ? [{ def: d, id: `shot:${d.type}`, preview: false }] : []),
]);
const instances = new Map(
  variants.map((v) => [v.id, { id: v.id, type: v.def.type, config: structuredClone(v.def.defaultConfig) as Record<string, unknown> }]),
);

function Shot(props: { v: (typeof variants)[number] }) {
  const { v } = props;
  const widget = mountWidget(instances.get(v.id)!);
  if (!widget) return null;
  const W = v.def.View;
  return (
    <Row style={{ align: "center", gap: 12 }}>
      <Text size={11} color="#8e8e93" style={{ width: 200, whiteSpace: "nowrap" }}>
        {`${v.def.type}${v.preview ? "" : " (live)"}`}
      </Text>
      <Row id={`shot-${v.id}`} style={{ position: "relative", padding: ui.dock.padding, radius: 18, background: looks.length && glassBar() ? undefined : looks.length ? dockBackground(1) : ui.dock.background, align: "center", height: ui.dock.height, ...(looks.length ? { width: BAR_W, overflow: "hidden" } : {}) }}>
        {looks.length && glassBar() ? <Image src={glassPicture(ui.dock.height)} width={BAR_W} height={ui.dock.height} fit="fill" style={{ position: "absolute", left: 0, top: 0, radius: 0 }} /> : null}
        <W state={widget.state} ctx={widget.ctx} preview={v.preview} />
      </Row>
    </Row>
  );
}

const rowH = Math.max(...heights) + 8;
const winH = Math.min(1400, 40 + variants.length * rowH);
const app = createApp(
  () => (
    <Window title="Widget shots" width={900} height={winH} style={{ background: looks.length ? "linear-gradient(90deg, #284688, #bec4f0)" : "#202024" }}>
      <Column style={{ padding: 14, gap: 8 }}>
        <Text size={11} color="#c9c9ce">{`barra ${ui.dock.height}px · tile ${ui.tile.height}px`}</Text>
        {variants.map((v) => (
          <Shot key={v.id} v={v} />
        ))}
      </Column>
    </Window>
  ),
  { debug: true, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
setWidgetApp(app);
await app.ready;
if (tips) await (await import("../src/menu/hover-tip")).initHoverTip(app);

/** The bottom 260 physical px of the primary screen, where the tip shows (PowerShell CopyFromScreen). */
function grabBottom(file: string) {
  const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; Add-Type 'using System.Runtime.InteropServices; public class D { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'; [D]::SetProcessDPIAware() | Out-Null; $s=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $h=260; $b=New-Object System.Drawing.Bitmap $s.Width,$h; $g=[System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($s.X,$s.Bottom-$h,0,0,$b.Size); $b.Save('${file}'); $g.Dispose(); $b.Dispose()`;
  Bun.spawnSync(["powershell", "-NoProfile", "-Command", ps]);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Box = { id: string; x: number; y: number; width: number; height: number };
function findNode(node: unknown, id: string): Box | undefined {
  if (!node || typeof node !== "object") return undefined;
  const n = node as Record<string, unknown>;
  if (n.id === id && typeof n.x === "number") return n as unknown as Box;
  for (const value of Object.values(n)) {
    const hit = Array.isArray(value) ? value.map((c) => findNode(c, id)).find(Boolean) : typeof value === "object" ? findNode(value, id) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

const saved: string[] = [];
const guard = setTimeout(() => {
  console.error("widget-shots: timed out");
  process.exit(2);
}, 120_000 * Math.max(1, looks.length));
try {
await sleep(1500);
for (const look of looks.length ? looks : [null]) {
if (look) Object.assign(config, { material: look.material }), (modeShown.light = look.light);
const tag = look ? `-${look.material}-${look.light ? "light" : "dark"}` : "";
for (const h of heights) {
  config.barHeight = h;
  await sleep(live ? 2500 : 700);
  const file = join(out, `${prefix}${tag}-${h}.png`);
  await app.capture(file);
  saved.push(file);
  if (hover) {
    for (const v of variants) {
      const box = findNode(await app.inspect(), `shot-${v.id}`);
      if (!box) continue;
      // The first child tile: a few px in from the row's left padding, at its vertical centre.
      app.debug({ type: "input", action: "move", x: box.x + ui.dock.padding + 14, y: box.y + box.height / 2 });
      await sleep(450);
      const hf = join(out, `${prefix}${tag}-${h}-hover-${v.def.type}${v.preview ? "" : "-live"}.png`);
      await app.capture(hf);
      saved.push(hf);
      if (tips && v.preview === false) {
        await sleep(900);
        const tf = join(out, `${prefix}-${h}-tip-${v.def.type}.png`);
        grabBottom(tf);
        saved.push(tf);
      }
    }
    app.debug({ type: "input", action: "move", x: 2, y: 2 });
  }
}
}
} catch (error) {
  console.error(error);
  process.exit(1);
}
clearTimeout(guard);
console.log(saved.join("\n"));
app.close();
process.exit(0);
