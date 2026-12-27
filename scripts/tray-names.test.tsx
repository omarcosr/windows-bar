import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BunFfiBridge, View, Window, createTestRenderer, store, type TestRenderer } from "@tarve/core";
import type { NativeNode } from "@tarve/core/protocol";
import { t } from "../src/i18n";
import { GridPanel } from "../src/menu/dock-menu";
import { barTheme } from "../src/menu/popup";
import { encodePng } from "../src/native/tray-host";
import { tray, type TrayIcon } from "../src/services/taskbar-host";
import trayWidget, { overflowSpec } from "../src/widgets/builtin/tray";
import { ownProcess } from "./own-process";

/**
 * The name UI Automation reads for each tray icon, the one Windows' taskbar gives it: the icon's
 * tooltip, all its lines, else its program's name; on the bar and in the hidden-icons flyout alike.
 * And the hidden-icons arrow's, "Show hidden icons".
 */
// Behind scripts/no-effects.ts: it draws the Tray widget.
const own = ownProcess(import.meta.path, { walls: "renderer" });
let r: TestRenderer;
let dir = "";
/** The tree as first handed to the native side, which reads each node's `aria` to UI Automation. */
let tree: NativeNode | undefined;
const bridge = new BunFfiBridge();
const start = bridge.start.bind(bridge);
bridge.start = (document, onEvent) => {
  tree = document.root;
  start(document, onEvent);
};

const icon = (key: string, tip: string, exe: string, image: string): TrayIcon => ({
  key,
  hwnd: 0,
  uid: 1,
  guid: "",
  callback: 0x8001,
  version: 4,
  versionKnown: true,
  tip,
  image,
  hidden: false,
  exe,
  promoted: true,
  showTip: true,
});

beforeAll(async () => {
  if (!own) return;
  dir = mkdtempSync(join(process.env.TEMP ?? ".", "tray-names-"));
  const image = join(dir, "icon.png");
  writeFileSync(image, encodePng(16, 16, new Uint8Array(16 * 16 * 4).fill(255)));
  tray.icons = [icon("headset", "Corsair HS80\nBateria 80%", "C:\\Tools\\headset.exe", image), icon("backup", "", "C:\\Tools\\backup-agent.exe", image)];
  const ctx = { instanceId: "names", config: store({ inline: "all", order: [] as string[] }), save: () => {} };
  const Bar = () => trayWidget.View({ ctx: ctx as never, preview: false, state: {} });
  r = await createTestRenderer(
    () => (
      <Window title="tray names" width={420} height={260} theme={barTheme()}>
        <View style={{ gap: 20, padding: 10 }}>
          <Bar />
          <GridPanel items={overflowSpec(tray.icons, []).sections[0]!} iconSize={16} />
        </View>
      </Window>
    ),
    { headless: true, renderer: "cpu", renderAfterHandlers: false, bridge },
  );
  await r.waitForIdle();
}, 60_000);
afterAll(() => {
  r?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test.if(own)("each tray icon's button is named by its tooltip, else by its program, on the bar and in the flyout, and the arrow by what it does", async () => {
  // Pressables are buttons to UI Automation; the bar's, by their ids, and the flyout's 40 px cells.
  const sizes = new Map((await r.inspect()).nodes.map((n) => [n.id, `${n.width}x${n.height}`]));
  const pressables: NativeNode[] = [];
  const walk = (node: NativeNode) => {
    if (node.kind === "pressable" && !node.aria?.hidden) pressables.push(node);
    node.children.forEach(walk);
  };
  walk(tree!);
  // As the native side reads them (seen in Windows' UI Automation tree): a Pressable that takes no
  // focus is no button there, and its name goes with it, unless its role says it is one.
  const role = (n: NativeNode) => n.aria?.role ?? (n.focusable === false ? "none" : "button");
  const names = (match: (n: NativeNode) => boolean) => pressables.filter(match).map((n) => [role(n), n.aria?.label]);
  const expected = [
    ["button", "Corsair HS80 Bateria 80%"],
    ["button", "Backup-agent"],
  ];
  expect(names((n) => n.id.startsWith("tray-btn:names:"))).toEqual(expected);
  expect(names((n) => sizes.get(n.id) === "40x40")).toEqual(expected);
  expect(names((n) => n.id === "tray-overflow:names")).toEqual([["button", t("widgets.tray.showHiddenIcons")]]);
});
