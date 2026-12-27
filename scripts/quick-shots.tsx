/**
 * Screenshot and timing harness for the quick settings panel (src/panels/quick.tsx): draws it in a
 * standalone window on the popups' CPU renderer with demo data in every store it reads (its pollers
 * off: quickRuntime.live), in the default dark material and in white pearl, on its first page and
 * each page past it, also with no Wi-Fi radio, no brightness and long names. Then it opens the real
 * popup window (initPanels) on the first page and on the Wi-Fi page and reports the frame intervals
 * and the longest stretch the JS thread was busy while the entrance played.
 *
 *   bun scripts/quick-shots.tsx              shots + measurements
 *   --no-measure                             shots only
 *   --no-shots                               measurements only
 *   --live                                   the opening also measured with the panel's real pollers (they only read)
 *   --out <dir>                              default %EMPRYO_TMP%\quick-shots
 *
 * The config lives in a sandbox APPDATA under <out>, so the user's dock config is never read or written.
 * Nothing here switches a radio, the audio device, the theme or do not disturb: the stores are written directly.
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg("--out") ?? join(process.env.EMPRYO_TMP ?? tmpdir(), "quick-shots");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });
const measure = !argv.includes("--no-measure");
const shots = !argv.includes("--no-shots");
const live = argv.includes("--live");

const { createApp, Window, View } = await import("@tarve/core");
type AppHandle = import("@tarve/core").AppHandle;
const { config } = await import("../src/config");
const { t } = await import("../src/i18n");
const { barTheme } = await import("../src/menu/popup");
const panel = await import("../src/menu/panel");
const { quickPanel } = await import("../src/panels/quick");
const { quick, quickRuntime } = await import("../src/panels/quick-pages");
const { radios } = await import("../src/services/radios");
const { status } = await import("../src/services/status");
const options = await import("../src/panels/options");
const { demoQuick } = await import("./quick-demo");
type QuickDemo = import("./quick-demo").QuickDemo;

quickRuntime.live = false;

const demo = (variant?: QuickDemo) => demoQuick(out, variant);

// ---------- the window ----------

const { DESK, looksFrom } = await import("./looks");
const { lightMaterial, modeShown } = await import("../src/theme");
const looks = looksFrom(argv);
const app = createApp(
  () => (
    <Window title="Quick shots" width={510} height={1040} theme={barTheme()} style={{ background: lightMaterial() ? DESK.white : DESK.dark }}>
      <View style={{ padding: 24, align: "start" }}>
        <panel.PanelSurface />
      </View>
    </Window>
  ),
  { debug: true, renderer: "cpu", maxFps: null, renderAfterHandlers: false, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) },
);
await app.ready;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const saved: string[] = [];
const shot = async (file: string) => {
  await sleep(700);
  const path = join(out, file);
  await app.capture(path);
  saved.push(path);
};

const guard = setTimeout(() => {
  console.error("quick-shots: timed out");
  process.exit(2);
}, 300_000);

/** The panel on its first page (`start`, else main), then `pages` opened one over the other. */
async function at(pages: string[], start?: string) {
  panel.previewPanel(quickPanel, 990, { page: start });
  for (const page of pages) panel.showPage(page);
}

/** Opens the popup panel on `page`, resolving once it shows. */
const openOn = (page: "main" | "wifi" | "sound" | "bluetooth" | "power") => panel.openPanel(quickPanel, "", { page });

// ---------- measurements ----------

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)]! : NaN;
};

/** How long the entrance plays once the window shows, for a panel without onOpened. */
const ENTRANCE_MS = 300;

/** When the open panel's entrance settled (its spec's onOpened, wrapped by `timeOpened`). */
let openedAt = 0;
function timeOpened(spec: { onOpened?: () => void }) {
  const own = spec.onOpened;
  spec.onOpened = () => {
    openedAt = performance.now();
    own?.();
  };
}

/**
 * Frame intervals in `h` (its rAF timestamps) and the stretches the JS thread went without turning
 * its event loop (setImmediate ticks) while `run` plays, over `ms`, with Tarve's JS update phases.
 * `run` resolves once the window shows (openPanel): the blocks before that delay the opening, those
 * until onOpened play during the entrance, the later ones are the work deferred to after it.
 */
async function frames(h: AppHandle, label: string, ms: number, run: () => unknown) {
  await h.stats({ reset: true });
  const times: number[] = [];
  let on = true;
  const tick = (t: number) => {
    times.push(t);
    if (on) h.requestAnimationFrame(tick);
  };
  h.requestAnimationFrame(tick);
  await sleep(30);
  const blocks: { at: number; ms: number }[] = [];
  let last = performance.now();
  const start = last;
  const spin = () => {
    const now = performance.now();
    if (now - last > 3) blocks.push({ at: last - start, ms: now - last });
    last = now;
    if (on) setImmediate(spin);
  };
  setImmediate(spin);
  openedAt = 0;
  const t0 = performance.now();
  const ran = run();
  const sync = performance.now() - t0;
  await ran;
  const shownAt = performance.now() - start;
  await sleep(Math.max(0, ms - (performance.now() - start)));
  on = false;
  const settledAt = openedAt ? openedAt - start : shownAt + ENTRANCE_MS;
  const stats = await h.stats();
  const shown = times.filter((t, i) => i === 0 || t - times[i - 1]! >= 2);
  const gaps = shown.slice(1).map((t, i) => t - shown[i]!);
  const longest = (list: typeof blocks) => +Math.max(0, ...list.map((b) => b.ms)).toFixed(2);
  const row = {
    label,
    frames: shown.length,
    medianFrame: +median(gaps).toFixed(2),
    maxFrame: +Math.max(...gaps).toFixed(2),
    syncCall: +sync.toFixed(2),
    shownAt: +shownAt.toFixed(0),
    entranceMs: openedAt ? +(settledAt - shownAt).toFixed(0) : null,
    blockBeforeShow: longest(blocks.filter((b) => b.at + b.ms <= shownAt)),
    // The part of each block inside the entrance: one running into onOpened goes on with what onOpened starts.
    blockDuringEntrance: longest(blocks.filter((b) => b.at + b.ms > shownAt && b.at < settledAt).map((b) => ({ ...b, ms: Math.min(b.at + b.ms, settledAt) - Math.max(b.at, shownAt) }))),
    blockAfterOpened: longest(blocks.filter((b) => b.at + b.ms > settledAt)),
    blocks: blocks.map((b) => `${b.at.toFixed(0)}:${b.ms.toFixed(1)}`).join(" "),
    updates: stats.js.update.count,
    updateP50: +stats.js.update.p50.toFixed(2),
    updateMax: +stats.js.update.max.toFixed(2),
    renderP50: +stats.js.render.p50.toFixed(2),
    renderMax: +stats.js.render.max.toFixed(2),
  };
  console.log(JSON.stringify(row));
  return row;
}

try {
  for (const { material, light, tag } of shots ? looks : []) {
    config.material = material;
    modeShown.light = light;
    app.debug({ type: "input", action: "move", x: 2, y: 2 });

    demo();
    await at([]);
    await shot(`main-${tag}.png`);
    await at(["wifi"]);
    await shot(`wifi-${tag}.png`);
    quick.picked = "Vizinho_502";
    await shot(`wifi-password-${tag}.png`);
    quick.picked = "Casa 5G";
    await shot(`wifi-connected-${tag}.png`);
    quick.picked = "";
    radios.error = t("services.radios.location");
    await shot(`wifi-error-${tag}.png`);
    radios.error = "";
    quick.forgetting = "Casa 2.4G";
    await at(["wifi", "forget"]);
    await shot(`forget-${tag}.png`);
    await at(["bluetooth"]);
    await shot(`bluetooth-${tag}.png`);
    // Connecting the keyboard (the button keeps "Connecting…"), and the headphones' disconnect went unanswered.
    radios.error = t("services.radios.noAnswer", { name: "WH-1000XM5" });
    Object.assign(quick, { busyDevice: { id: "d3", connect: true }, deviceFailure: { id: "d1", text: radios.error } });
    await shot(`bluetooth-busy-${tag}.png`);
    Object.assign(quick, { busyDevice: null, deviceFailure: null });
    radios.error = "";
    await at(["sound"]);
    await shot(`sound-${tag}.png`);
    // As the volume tile opens it: the sound page first, Esc closes (no way back).
    await at([], "sound");
    await shot(`sound-start-${tag}.png`);
    await at(["power"]);
    await shot(`power-${tag}.png`);
    await at(["session"]);
    await shot(`session-${tag}.png`);
    await at(["session", "restart"]);
    await shot(`restart-${tag}.png`);
    await at(["session", "shutdown"]);
    await shot(`shutdown-${tag}.png`);
    // Windows refused: another account is still signed in.
    await at(["session", "restart", "restartOthers"]);
    await shot(`restart-others-${tag}.png`);
    await at(["session", "shutdown", "shutdownOthers"]);
    await shot(`shutdown-others-${tag}.png`);

    demo({ wifi: false });
    await at([]);
    await shot(`main-nowifi-${tag}.png`);
    await at(["wifi"]);
    await shot(`wifi-nowifi-${tag}.png`);

    demo({ brightness: false });
    await at([]);
    await shot(`main-nobrightness-${tag}.png`);

    demo({ tiles: false });
    await at([]);
    await shot(`main-fewertiles-${tag}.png`);

    // The user's own layouts (panels/options.ts), as the settings page writes them.
    demo();
    const set = (change: (o: ReturnType<typeof options.panelOptions<"quick">>) => ReturnType<typeof options.panelOptions<"quick">>) => options.updatePanel("quick", change);
    // Footer first, four actions in three columns (2 + 2) without names, two tiles, no values on the sliders, no background block; denser, larger text, an own accent.
    set((o) => {
      let n = o;
      for (const [from, to] of [["footer", "tiles"], ["actions", "tiles"]] as const) n = options.moveItem("quick", n, "blocks", from, to);
      n = options.setItemShown("quick", n, "blocks", "background", false);
      for (const id of ["micMute", "colorPicker"]) n = options.setItemShown("quick", n, "actions", id, false);
      for (const id of ["bluetooth", "sound"]) n = options.setItemShown("quick", n, "tiles", id, false);
      for (const id of ["battery", "settings"]) n = options.setItemShown("quick", n, "footer", id, false);
      n = options.moveItem("quick", n, "footer", "power", "privacy");
      n = options.setValue("quick", options.setValue("quick", n, "labels", false), "sliderValues", false);
      return n;
    });
    options.updateLook((l) => {
      let n = l;
      for (const [key, value] of [["density", "compact"], ["textScale", 120], ["accent", "custom"], ["accentColor", "#e3008c"], ["corners", "custom"], ["radius", 4]] as const) n = options.setLook(n, key, value);
      return n;
    });
    await at([]);
    await shot(`custom-a-main-${tag}.png`);
    await at(["wifi"]);
    await shot(`custom-a-wifi-${tag}.png`);
    // No footer (Customise stays), five actions in four columns (3 + 2), three tiles (2 + 1), the volume slider only, wide.
    config.panels = {};
    set((o) => {
      let n = options.setItemShown("quick", o, "blocks", "footer", false);
      n = options.setItemShown("quick", n, "actions", "cast", false);
      n = options.setItemShown("quick", n, "tiles", "power", false);
      n = options.setItemShown("quick", n, "sliders", "brightness", false);
      return options.setValue("quick", n, "columns", 4);
    });
    options.updateLook((l) => options.setLook(l, "width", "wide"));
    await at([]);
    await shot(`custom-b-main-${tag}.png`);
    // Only the sliders, on a PC with neither brightness nor sound: nothing to draw but the way to Customise.
    config.panels = {};
    set((o) => {
      let n = o;
      for (const id of ["tiles", "actions", "background", "footer"]) n = options.setItemShown("quick", n, "blocks", id, false);
      return n;
    });
    demo({ brightness: false });
    status.hasAudio = false;
    await at([]);
    await shot(`custom-c-empty-${tag}.png`);
    config.panels = {};

    demo({ long: true });
    await at([]);
    await shot(`main-long-${tag}.png`);
    await at(["wifi"]);
    await shot(`wifi-long-${tag}.png`);
    await at(["bluetooth"]);
    await shot(`bluetooth-long-${tag}.png`);
    await at(["sound"]);
    await shot(`sound-long-${tag}.png`);
    await at(["power"]);
    await shot(`power-long-${tag}.png`);
  }

  if (measure) {
    config.material = "default";
    modeShown.light = false;
    demo();
    const rows: { label: string; blockDuringEntrance: number; blockAfterOpened: number; entranceMs: number | null }[] = [];
    app.hide();
    const popup = await panel.initPanels(app);
    // The kit's own cost: a panel as tall as the first page with nothing in it.
    const blank: import("../src/menu/panel").PanelSpec = { id: "blank", width: 384, View: () => <View style={{ height: 560 }} /> };
    timeOpened(blank);
    timeOpened(quickPanel);
    for (let i = 0; i < 3; i++) {
      rows.push(await frames(popup, `reference: empty panel #${i + 1}`, 600, () => panel.openPanel(blank, "")));
      await panel.closePanel();
      await sleep(300);
    }
    if (live) {
      // What each poller costs the JS thread to start, cold and warm.
      const pollers = {
        status: (await import("../src/services/status")).statusPoller,
        radios: (await import("../src/services/radios")).radiosPoller,
        devices: (await import("../src/services/radios")).devicesPoller,
        networks: (await import("../src/services/radios")).networksPoller,
        brightness: (await import("../src/services/actions-state")).brightnessPoller,
        theme: (await import("../src/services/actions-state")).themePoller,
        quiet: (await import("../src/services/quiet")).quietPoller,
        power: (await import("../src/services/power-mode")).powerPoller,
        mixer: (await import("../src/services/audio-mixer")).mixerPoller,
        privacy: (await import("../src/services/privacy")).privacyPoller,
      };
      for (const round of ["cold", "warm"]) {
        const costs: Record<string, number> = {};
        const answers: Record<string, number> = {};
        for (const [name, poller] of Object.entries(pollers)) {
          const t0 = performance.now();
          const release = poller.acquire();
          costs[name] = +(performance.now() - t0).toFixed(2);
          // The longest the JS thread was held by what the poller does next (its first answers).
          let longest = 0;
          let last = performance.now();
          let on = true;
          const spin = () => {
            const now = performance.now();
            longest = Math.max(longest, now - last);
            last = now;
            if (on) setImmediate(spin);
          };
          setImmediate(spin);
          await sleep(round === "cold" ? 600 : 300);
          on = false;
          answers[name] = +longest.toFixed(2);
          release();
          await sleep(100);
        }
        console.log(JSON.stringify({ acquire: round, ...costs }));
        console.log(JSON.stringify({ firstAnswers: round, ...answers }));
      }
    }
    // Each page opened on, with the real pollers when --live (they only read), else on demo data.
    quickRuntime.live = live;
    for (const page of ["main", "wifi", "sound", "bluetooth", "power"] as const) {
      for (let i = 0; i < 3; i++) {
        rows.push(await frames(popup, `open ${page} #${i + 1}`, 1100, () => openOn(page)));
        await panel.closePanel();
        await sleep(400);
      }
    }
    void openOn("main");
    await sleep(700);
    for (let i = 0; i < 3; i++) {
      rows.push(await frames(popup, `page forward: sound #${i + 1}`, 800, () => panel.showPage("sound")));
      rows.push(await frames(popup, `page back #${i + 1}`, 500, () => panel.backPage()));
    }
    await panel.closePanel();
    await sleep(300);
    quickRuntime.live = false;
    // The entrance as it plays, captured from the popup window itself.
    demo();
    void openOn("main");
    for (const ms of [60, 140, 600]) {
      await sleep(ms === 60 ? 60 : ms === 140 ? 80 : 460);
      const path = join(out, `open-${ms}ms.png`);
      await popup.capture(path);
      saved.push(path);
    }
    await panel.closePanel();
    await sleep(300);
    // Per opening: the longest block during the entrance and after it, over its runs.
    const summary: Record<string, string> = {};
    for (const row of rows) {
      const key = row.label.replace(/ #\d+$/, "");
      const [during = 0, after = 0, entrance = 0] = (summary[key] ?? "0/0/0").split("/").map(Number);
      summary[key] = `${Math.max(during, row.blockDuringEntrance)}/${Math.max(after, row.blockAfterOpened)}/${Math.max(entrance, row.entranceMs ?? 0)}`;
    }
    console.log("summary (longest block during entrance / after onOpened / entrance ms)", JSON.stringify(summary));
  }
} catch (error) {
  console.error(error);
  process.exit(1);
}
clearTimeout(guard);
console.log(saved.join("\n"));
app.close();
process.exit(0);
