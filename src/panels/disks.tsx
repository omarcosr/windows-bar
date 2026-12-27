import { Text } from "@tarve/core";
import { onConfigSaved } from "../config";
import { dockCovered, onDockCoveredChange } from "../services/poller";
import { View } from "../menu/page-controls";
import { Card, Glyph, IconButton, Meter, PanelButton, PanelHeader, RowItem, SectionTitle, accent, space, textSize } from "../menu/panel-kit";
import { togglePanel, type PanelSpec } from "../menu/panel";
import { disks, diskWatch, formatBytes, type DiskEntry } from "../services/hardware-perf";
import { launch } from "../services/windows";
import { numeric, ui } from "../theme";

import { t } from "../i18n";
import { drivesShown, drivesSummary } from "./disks-logic";
import { openPanelSettings, panelOfWidget, panelOptions, panelValues, visibleIds } from "./options";

/**
 * The disks panel, opened by the storage tile: every drive of This PC with its name, letter, free
 * of total and a bar that turns amber and red as it fills, the way Explorer warns; a click opens the
 * drive. It reads the drives when it opens, every 2 s while open and when the shell reports free space
 * or a drive changed, each drive on its own queue, so a sleeping or unreachable one only shows late.
 * Which drives and kinds show, in what order, used or free, the bar's thresholds and the button are
 * the user's (panels/options.ts).
 */

const WIDTH = 352;

const GLYPHS: Record<DiskEntry["kind"], number> = { fixed: 0xeda2 /* HardDrive */, removable: 0xe88e /* USB */, network: 0xe8ce /* MapDrive */ };

/** Explorer's bar: the accent, amber from the user's warning share of the drive (80% by default), red from their danger one (90%). */
export const fullness = (used: number) => {
  const { warn, danger } = panelValues("disks");
  return used >= danger / 100 ? ui.danger : used >= warn / 100 ? ui.amber : accent().fill;
};

export function driveName(d: DiskEntry) {
  const name = d.label || (d.kind === "fixed" ? t("panels.disks.localDisk") : d.kind === "removable" ? t("panels.disks.usbDrive") : t("panels.disks.networkDrive"));
  return `${name} (${d.letter})`;
}

function Drive(props: { d: DiskEntry }) {
  const d = props.d;
  const ready = d.state === "ready";
  const used = ready && d.total ? 1 - d.free / d.total : 0;
  const color = fullness(used);
  const { show, warn } = panelValues("disks");
  const detail = ready
    ? t("panels.disks.freeOf", { free: formatBytes(d.free, 1), total: formatBytes(d.total, 1) })
    : d.state === "reading"
      ? t("panels.disks.reading")
      : d.state === "stalled"
        ? t("panels.disks.notResponding")
        : t("panels.disks.unavailable");
  return (
    <RowItem
      id={`pd-${d.letter[0]}`}
      icon={
        <Glyph code={GLYPHS[d.kind]} size={20} color={d.system ? ui.text : ui.muted} />
      }
      title={driveName(d)}
      subtitle={detail}
      label={`${driveName(d)}, ${detail}`}
      trailing={
        ready ? (
          <Text size={textSize(12.5)} weight={600} color={used >= warn / 100 ? color : ui.muted} style={{ ...numeric, whiteSpace: "nowrap", alignSelf: "start", margin: { top: 2 } }}>
            {show === "free" ? t("panels.options.freePercent", { p: Math.round((1 - used) * 100) }) : t("panels.disks.used", { p: Math.round(used * 100) })}
          </Text>
        ) : undefined
      }
      below={ready ? <Meter value={used} color={color} height={6} label={driveName(d)} /> : undefined}
      onClick={() => launch(d.root)}
    />
  );
}

const TITLES: Record<DiskEntry["kind"], () => string> = {
  fixed: () => t("panels.disks.drives"),
  removable: () => t("panels.disks.removable"),
  network: () => t("panels.disks.network"),
};

function DisksView() {
  const list = drivesShown(disks.list, panelOptions("disks"));
  const summary = drivesSummary(list);
  const blocks = visibleIds("disks", "blocks");
  // The internal drives head the panel without a title of their own, as This PC lists them.
  const first = blocks.find((b) => b !== "button" && list.some((d) => d.kind === b));
  return (
    <>
      <PanelHeader
        title={t("panels.disks.title")}
        subtitle={panelValues("disks").summary && summary ? t("panels.disks.summary", { free: formatBytes(summary.free, 1), total: formatBytes(summary.total, 1) }) : undefined}
        trailing={
          <>
            <IconButton id="pd-thispc" glyph={0xe8b7 /* Folder */} label={t("panels.disks.openThisPc")} onClick={() => launch("shell:MyComputerFolder")} />
            <IconButton id="pd-customise" glyph={0xe70f /* Edit */} label={t("panels.options.customise")} onClick={() => openPanelSettings("disks")} />
          </>
        }
      />
      {blocks.map((block) => {
        if (block === "button")
          return <PanelButton key={block} id="pd-free" label={t("panels.disks.freeUpSpace")} glyph={0xe74d /* Delete */} variant="accent" onClick={() => launch("ms-settings:storagesense")} />;
        const drives = list.filter((d) => d.kind === block);
        if (!drives.length) return null;
        return (
          <View key={block} style={{ gap: space(8) }}>
            {block === "fixed" && block === first ? null : <SectionTitle title={TITLES[block]()} />}
            <Card padding={4} gap={2}>
              {drives.map((d) => (
                <Drive key={d.root} d={d} />
              ))}
            </Card>
          </View>
        );
      })}
    </>
  );
}

export const disksPanel: PanelSpec = {
  id: "disks",
  width: WIDTH,
  acquire: () => diskWatch.acquire(),
  View: DisksView,
};

/**
 * From the bar's start, with `widgets()` on it, again each time the config is saved (a tile added,
 * its click changed) and once the dock is uncovered (its poller rests while it is covered): while one
 * opens this panel, the drives are read once when none was read yet (each answer lands in the store
 * as it comes), so its first opening shows them from its first frame, as a reopening does. Returns
 * the function that stops following.
 */
export function prepareDisks(widgets: () => readonly { type: string; config: { click?: unknown } }[]): () => void {
  const sync = () => {
    if (disks.ready || dockCovered() || !widgets().some((w) => panelOfWidget(w.type) === "disks" && w.config.click !== "storageSense")) return;
    // Held for its first read only: the drives' answers come whether it is held or not.
    diskWatch.acquire()();
  };
  sync();
  const offs = [onConfigSaved(sync), onDockCoveredChange(sync)];
  return () => offs.forEach((off) => off());
}

/** The storage tile's click: the panel above `anchor`, or closed when it is open from that tile. */
export const toggleDisks = (anchor: string) => togglePanel(disksPanel, anchor);
