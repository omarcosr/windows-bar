/**
 * Harness for the settings window's Panels page (src/gallery/Panels.tsx): the real settings window
 * (GalleryView) on that page, its preview drawing the panels on demo data, in a sandbox APPDATA. It
 * switches a block off by its switch, reorders blocks by a drag and by the arrow keys, changes
 * values, and checks that the stored options and the preview follow; then saves screenshots with
 * the bar dark and white (pearl), also at the window's smallest and default sizes.
 *
 *   bun --preload ./scripts/no-effects-preload.ts scripts/panels-page-shots.tsx [--out <dir>]   (WINDOWSBAR_NO_EFFECTS=window)
 *
 * Behind scripts/no-effects.ts: the settings window is on screen, but nothing it draws reaches the
 * machine, the network or the user's profile. <out> must be in the temp folder.
 */
import "./require-walls.ts";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const at = argv.indexOf("--out");
const out = at >= 0 ? argv[at + 1]! : join(process.env.EMPRYO_TMP ?? tmpdir(), "panels-page");
mkdirSync(out, { recursive: true });
process.env.APPDATA = join(out, "appdata");
mkdirSync(process.env.APPDATA, { recursive: true });

const { createApp } = await import("@tarve/core");
const { config } = await import("../src/config");
const { GalleryView, pageHeld, pageScrollId, setGalleryPage } = await import("../src/gallery/Gallery");
const { panelPreviews, panelsPageState: view, panelsPreviewId: panelShownId, showPanelOptions } = await import("../src/gallery/Panels");
const options = await import("../src/panels/options");
const { processorPanel, processorState } = await import("../src/panels/processor");
const { disksPanel } = await import("../src/panels/disks");
const { quickPanel } = await import("../src/panels/quick");
const { quickRuntime } = await import("../src/panels/quick-pages");
const { homePanel, homeHarness } = await import("../src/panels/home");
const { demoDisks, demoProcesses, demoSystem, still } = await import("./panel-demo");
const { demoQuick } = await import("./quick-demo");

quickRuntime.live = false;
demoQuick(out);
demoSystem();
demoProcesses();
demoDisks();
processorState.segment = "cpu";
panelPreviews.processor = () => still(processorPanel);
panelPreviews.disks = () => still(disksPanel);
panelPreviews.quick = () => ({ ...quickPanel, acquire: undefined, onOpened: undefined });
panelPreviews.home = () => ({
  ...homePanel,
  onOpened: undefined,
  acquire() {
    Object.assign(homeHarness.state, { settled: true, name: "Ana" });
    homeHarness.tick();
    return () => {};
  },
});

const app = createApp(() => <GalleryView />, { debug: true, renderAfterHandlers: false, closeBehavior: "exit", onError: ({ error, source }) => console.error(`[${source}]`, error) });
await app.ready;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const box = (id: string) => app.layout([id])?.[id];
/** How far the page is scrolled: boxes are laid out where they lie unscrolled. */
const scrolled = () => box(pageScrollId())?.scrollY ?? 0;
const center = (id: string) => {
  const b = box(id);
  if (!b) throw new Error(`no node ${id}`);
  return { x: b.x + b.borderWidth / 2, y: b.y + b.borderHeight / 2 - scrolled() };
};
const input = (action: "move" | "down" | "up", p: { x: number; y: number }) => app.debug({ type: "input", action, x: p.x, y: p.y });
const click = async (id: string) => {
  const p = center(id);
  input("move", p);
  input("down", p);
  input("up", p);
  await sleep(250);
};
const key = async (name: string) => {
  app.debug({ type: "input", action: "key", text: name });
  await sleep(250);
};
/** Scrolls the page by `deltaY` (a wheel's turn). */
const wheel = async (deltaY: number) => {
  app.scrollTo(pageScrollId(), { y: Math.max(0, scrolled() + deltaY) });
  await sleep(500);
};
/** Scrolls the page until node `id` lies in the middle of the window, where a press reaches it. */
const reveal = async (id: string) => {
  app.scrollIntoView(id, { block: "center" });
  await sleep(500);
};
/** Where the panel's section lies from the scroll area's top, as shown; null without it. */
const sectionTop = () => {
  const s = box("pn-content");
  return s ? Math.round(s.y - scrolled() - (box(pageScrollId())?.y ?? 0)) : null;
};
/** Every few ms until the returned function is called: whether the page waits unseen, how far it is scrolled, where the section lies. */
const frames = () => {
  const seen: { held: boolean; scrolled: number; top: number | null }[] = [];
  const timer = setInterval(() => seen.push({ held: pageHeld(), scrolled: scrolled(), top: sectionTop() }), 4);
  return () => (clearInterval(timer), seen);
};
const saved: string[] = [];
const shot = async (name: string) => {
  await sleep(700);
  const path = join(out, `${name}.png`);
  await app.capture(path);
  saved.push(path);
};
const results: { check: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ check: name, ok, detail });
  console.log(ok ? "PASS" : "FAIL", name, detail === undefined ? "" : JSON.stringify(detail));
};
const blocks = (id: "processor" | "disks") => options.panelOptions(id).lists.blocks;
const until = async (ok: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await sleep(50);
  return ok();
};

const guard = setTimeout(() => {
  console.error("panels-page-shots: timed out");
  process.exit(2);
}, 180_000);

try {
  config.panels = {};
  setGalleryPage("panels");
  view.panel = "processor";
  await sleep(1200);
  check("preview draws the processor panel", !!box("pp-seg-cpu") && !!box("pp-taskmgr"));
  await shot("processor-dark");
  // The look all four share, at the top, in the bar's white pearl.
  config.material = "pearl";
  await shot("look-light");
  config.material = "default";

  // A switch hides a block: stored, and gone from the preview. The blocks lie under the look: scrolled to.
  await reveal("pn-row:blocks:taskManager");
  await shot("processor-content-dark");
  const before = view.height;
  await click("pn-switch:blocks:usage");
  check("switch hides the block in the options", blocks("processor").hidden.includes("usage"), blocks("processor"));
  check("stored in config.panels", JSON.stringify(config.panels.processor?.lists?.blocks?.hidden) === '["usage"]', config.panels.processor);
  check("preview shrinks without the block", await until(() => view.height < before - 40), { before, after: view.height });
  await click("pn-switch:blocks:usage");
  check("switch shows it again", !blocks("processor").hidden.includes("usage"));

  // A drag reorders: the Task Manager button onto the switcher's row.
  const from = center("pn-row:blocks:taskManager");
  const to = center("pn-row:blocks:switcher");
  input("move", from);
  input("down", from);
  for (let i = 1; i <= 12; i++) {
    input("move", { x: from.x, y: from.y + ((to.y - from.y) * i) / 12 });
    await sleep(16);
  }
  await sleep(100);
  input("up", to);
  await sleep(400);
  check("drag puts the button first", blocks("processor").order[0] === "taskManager", blocks("processor").order);
  const button = box("pp-taskmgr");
  const seg = box("pp-seg-cpu");
  check("preview follows the drag", !!button && !!seg && button.y < seg.y, { button: button?.y, seg: seg?.y });
  await shot("processor-reordered-dark");

  // The keyboard: focus the row (a click selects it too), then the arrow keys move it.
  await click("pn-row:blocks:taskManager");
  await key("ArrowDown");
  await key("ArrowDown");
  check("arrow keys move the focused row", blocks("processor").order.join() === "switcher,usage,taskManager,programs", blocks("processor").order);
  await key("ArrowDown");
  check("arrow keys move it to the end", blocks("processor").order.join() === "switcher,usage,programs,taskManager", blocks("processor").order);
  check("the block picked shows its options", view.block === "taskManager");

  // Values and look, as the page writes them: the preview follows each.
  options.updatePanel("processor", (o) => options.setValue("processor", options.setValue("processor", o, "programs", 4), "processCount", false));
  await sleep(400);
  check("programs: four rows, none past the fourth", !!box("pp-row-dwm") && !box("pp-row-Teams") && !box("pp-row-notepad"), { dwm: !!box("pp-row-dwm"), teams: !!box("pp-row-Teams") });
  options.updateLook((l) => options.setLook(options.setLook(options.setLook(l, "width", "wide"), "accent", "custom"), "accentColor", "#e3008c"));
  await sleep(400);
  check("width wide in the preview", Math.round(box("pn-preview")?.borderWidth ?? 0) === options.panelLook("processor").width, { frame: box("pn-preview")?.borderWidth, look: options.panelLook("processor").width });
  view.block = "programs";
  await shot("processor-custom-dark");
  await wheel(700);
  await shot("processor-custom-dark-lower");
  await wheel(-2000);
  const tall = view.height;
  options.updateLook((l) => options.setLook(options.setLook(l, "density", "compact"), "textScale", 120));
  await sleep(400);
  check("text and density reach the preview", view.height !== tall, { before: tall, after: view.height });
  await shot("processor-text-dark");
  options.updateLook((l) => options.setLook(options.setLook(l, "transparency", "custom"), "opacity", 40));
  await shot("processor-material-dark");
  options.updateLook((l) => options.setLook(options.setLook(l, "corners", "custom"), "radius", 4));
  await shot("processor-look-dark");

  // A panel's reset puts its content back, and only this panel's; the look has its own.
  options.updatePanel("disks", (o) => options.setValue("disks", o, "show", "free"));
  options.resetPanel("processor");
  await sleep(300);
  check("reset: processor back to its defaults", config.panels.processor === undefined && !options.isCustomised("processor"));
  check("reset: disks keep theirs", options.panelValues("disks").show === "free");
  check("reset: the look stays", options.isLookCustomised() && options.panelLook("processor").radius === 4);
  options.resetLook();
  await sleep(300);
  check("the look's reset: as the bar again, the content kept", !options.isLookCustomised() && options.panelLook("processor").radius === 18 && options.panelValues("disks").show === "free");
  view.panel = "disks";
  await sleep(900);
  check("preview draws the disks panel", !!box("pd-C") && !!box("pd-free"));
  options.updatePanel("disks", (o) => options.setValue("disks", options.setItemShown("disks", o, "drives", "G:", false), "warn", 60));
  await sleep(400);
  check("a hidden drive leaves the preview", !box("pd-G") && !!box("pd-C"));
  view.block = "fixed";
  await shot("disks-dark");
  await wheel(700);
  await shot("disks-dark-lower");
  await wheel(-2000);

  // White pearl: the preview in the bar's light material.
  config.material = "pearl";
  await shot("disks-light");
  view.panel = "processor";
  await sleep(600);
  await shot("processor-light");
  config.material = "default";

  for (const id of ["quick", "home"] as const) {
    view.panel = id;
    view.block = "";
    await sleep(900);
    await shot(`${id}-dark`);
    await wheel(900);
    await shot(`${id}-dark-lower`);
    await wheel(-3000);
  }
  // An item this PC has no hardware for: the panel leaves it out, the page says so on its row.
  view.panel = "quick";
  view.block = "actions";
  demoQuick(out, { tiles: false, brightness: false });
  await sleep(900);
  check("no microphone: its tile leaves the preview", !box("qs-mic") && !!box("qs-theme"), { mic: !!box("qs-mic") });
  await shot("quick-unavailable-dark");
  config.material = "pearl";
  await shot("quick-unavailable-light");
  config.material = "default";
  demoQuick(out);
  // Home: Do not disturb where Windows does not let it be set: the page says so on its switch.
  const { quiet } = await import("../src/services/quiet");
  homeHarness.dndSource.hold = () => () => {};
  Object.assign(quiet, { checked: true, canSetDnd: false, ready: true, dnd: null });
  view.panel = "home";
  view.block = "notifications";
  await sleep(900);
  check("home: DnD switch said not available", !!box("pn-value:dndSwitch"));
  await shot("home-dnd-unavailable-dark");
  Object.assign(quiet, { canSetDnd: true, dnd: false });
  await sleep(400);
  check("home: DnD switch plain where it can be set", !box("pn-value:dndSwitch"));

  // Maximum height: the preview follows it both ways without the panel being switched.
  view.panel = "processor";
  view.block = "";
  await sleep(900);
  const full = view.height;
  options.updateLook((l) => options.setLook(l, "maxHeight", 320));
  await sleep(700);
  const low = view.height;
  options.updateLook((l) => options.setLook(l, "maxHeight", 1000));
  await sleep(700);
  check("preview follows max height down and up", low <= 330 && view.height > low + 100 && Math.abs(view.height - full) < 2, { full, low, raised: view.height });
  options.resetLook();

  // Leaving the page lets the preview's panel go; a panel's Customise button comes back to it, at that panel,
  // its section at the top of the scroll area from the first frame the page shows.
  setGalleryPage("appearance");
  await sleep(500);
  check("leaving the page ends the preview", panelShownId() === "" && !box("pn-key:blocks:tiles"), { shown: panelShownId() });
  let seen = frames();
  options.openPanelSettings("disks");
  await sleep(900);
  const shown = seen().filter((f) => f.top !== null && !f.held);
  // Read anew: the store changed behind TypeScript's narrowing from the assignment above.
  const opened: string = view.panel;
  check("openPanelSettings opens the page at the panel", opened === "disks" && !!box("pn-key:blocks:fixed") && panelShownId() === "disks", { panel: opened, shown: panelShownId() });
  check("from another page: every frame shown has the panel's section at the top", shown.length > 0 && shown.every((f) => Math.abs(f.top!) <= 2), shown.slice(0, 4));
  await shot("landed-disks-dark");
  // Already on the page, scrolled elsewhere, at another panel: it scrolls there, never hidden nor at the page's top.
  await wheel(-5000);
  await wheel(200);
  const scrolledBefore = scrolled();
  seen = frames();
  showPanelOptions("processor");
  await sleep(900);
  const all = seen();
  check("on the page already: lands at the panel's section, never hidden nor at the top", scrolledBefore === 200 && Math.abs(all[all.length - 1]?.top ?? 99) <= 2 && all.every((f) => !f.held && f.scrolled > 0), { scrolledBefore, first: all[0], last: all[all.length - 1] });
  await shot("landed-processor-dark");
  // Short sections too, from a window scrolled to its end.
  await wheel(5000);
  for (const id of ["quick", "home"] as const) {
    showPanelOptions(id);
    await sleep(700);
    check(`${id}: lands at its section`, Math.abs(sectionTop() ?? 99) <= 2, { top: sectionTop() });
  }
  // From the menu: the top of the page.
  setGalleryPage("appearance");
  await sleep(400);
  setGalleryPage("panels");
  await sleep(700);
  check("from the menu: the page's top", scrolled() === 0 && !pageHeld(), { scrolled: scrolled() });
  options.openPanelSettings("disks");
  await sleep(900);
  // Everything the page wrote reads back as written.
  const disk = JSON.parse(JSON.stringify(config.panels.disks));
  check("stored disks read back the same", JSON.stringify(options.normalizePanel("disks", disk)) === JSON.stringify(options.panelOptions("disks")), disk);

  // At the window's smallest and its default size: the preview in a column of its own right of the settings' scroll
  // area, so in sight and still as they scroll, both whole within the window; landed at a panel's blocks.
  for (const [width, height] of [[900, 520], [1040, 770]] as const) {
    app.setBounds({ width, height });
    await sleep(700);
    showPanelOptions("quick");
    await sleep(900);
    const area = box(pageScrollId());
    const aside = box("pn-aside");
    const content = box("pn-content");
    const fits = !!area && !!aside && !!content && content.x + content.borderWidth <= area.x + area.borderWidth && area.x + area.borderWidth <= aside.x + 0.5 && aside.x + aside.borderWidth <= width + 0.5;
    check(`${width}×${height}: preview beside the settings' scroll area, both within the window`, fits, { area: area && [area.x, area.borderWidth], aside: aside && [aside.x, aside.borderWidth], content: content && [content.x, content.borderWidth] });
    check(`${width}×${height}: landed at the panel's blocks`, Math.abs(sectionTop() ?? 99) <= 2 && !!box("pn-key:blocks:tiles") && panelShownId() === "quick", { top: sectionTop() });
    await shot(`blocks-${width}-dark`);
    config.material = "pearl";
    await shot(`blocks-${width}-light`);
    config.material = "default";
  }
  // A wide window: the settings and the preview side by side in the middle, no gap between them.
  {
    app.setBounds({ width: 1880, height: 900 });
    await sleep(900);
    const area = box(pageScrollId());
    const aside = box("pn-aside");
    const content = box("pn-content");
    const beside = !!area && !!aside && !!content && Math.abs(area.x + area.borderWidth - aside.x) <= 0.5 && aside.x - (content.x + content.borderWidth) <= 28.5;
    check("1880 wide: the preview right beside the settings", beside, { area: area && [area.x, area.borderWidth], aside: aside && [aside.x, aside.borderWidth], content: content && [content.x, content.borderWidth] });
    await shot("wide-1880-dark");
  }
  // A preview taller than the smallest window scrolls on its own, the settings staying where they are.
  app.setBounds({ width: 900, height: 520 });
  view.panel = "processor";
  options.updatePanel("processor", (o) => options.setValue("processor", o, "programs", 10));
  options.updateLook((l) => options.setLook(options.setLook(options.setLook(l, "density", "spacious"), "textScale", 130), "maxHeight", 1200));
  await sleep(900);
  const settingsAt = scrolled();
  const room = box("pn-preview-scroll")?.scrollMaxY ?? 0;
  app.scrollTo("pn-preview-scroll", { y: room });
  await sleep(500);
  check("900×520: a tall preview scrolls on its own", room > 0 && Math.abs((box("pn-preview-scroll")?.scrollY ?? 0) - room) < 1 && scrolled() === settingsAt, { room, at: box("pn-preview-scroll")?.scrollY, settings: [settingsAt, scrolled()] });
  await shot("tall-preview-900-dark");
  options.resetLook();
  options.resetPanel("processor");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
clearTimeout(guard);
console.log(saved.join("\n"));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
app.close();
process.exit(failed || process.exitCode ? 1 : 0);
