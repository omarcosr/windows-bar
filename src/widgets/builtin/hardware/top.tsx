import { Image, Row, Text, View, type Child } from "@tarve/core";
import { formatBytes, processes, processPoller, type TopProcess } from "../../../services/hardware-perf";
import { iconFor } from "../../../services/icons";
import { launch } from "../../../services/windows";
import { devicePx, numeric, ui } from "../../../theme";
import { Tile } from "../../ui";
import { FluentGlyph, type DockMenuItem } from "../../../menu/dock-menu";
import { defineWidget } from "../../types";
import { loadTone, processorClick, processorClickSetting as clickSetting, processorClickTip, processorHover } from "./shared";

import { t } from "../../../i18n";
import { formatNumber } from "../../../native/locale-format";
const taskManager = () => launch("taskmgr.exe");

type TopConfig = { click: string };

/**
 * The tile, inside a box with an id for the panel to sit above; a click opens the processor panel
 * on `segment`, or Task Manager as before. `tip`: its lines before the one saying what the click opens.
 */
function TopTile(props: { id: string; click: unknown; segment: "cpu" | "memory"; top?: TopProcess; value: string; valueColor?: string; tip: () => string[]; children: Child }) {
  const anchor = `panel:${props.id}`;
  const config = { click: props.click };
  return (
    <View id={anchor} style={{ shrink: 0 }}>
      <Tile
        icon={props.top ? <ProcessIcon item={props.top} /> : <FluentGlyph code={0xe9d9} size={ui.app.icon - 4} color={ui.muted} />}
        value={props.value}
        valueColor={props.valueColor}
        width={256}
        padding={{ left: 10, right: 10 }}
        gap={6}
        onClick={processorClick(anchor, config, props.segment)}
        panelHover={processorHover(anchor, config, props.segment)}
        tip={{ id: `tip:${props.id}`, lines: () => [...props.tip(), processorClickTip(config)] }}
      >
        {props.children}
      </Tile>
    </View>
  );
}

const DEMO_CPU: TopProcess[] = [
  { name: "chrome", path: "", count: 14, value: 12.4 },
  { name: "Code", path: "", count: 9, value: 6.1 },
  { name: "explorer", path: "", count: 1, value: 1.8 },
];
const DEMO_RAM: TopProcess[] = [
  { name: "chrome", path: "", count: 14, value: 1.9 * 1024 ** 3 },
  { name: "Code", path: "", count: 9, value: 812 * 1024 ** 2 },
  { name: "Teams", path: "", count: 4, value: 420 * 1024 ** 2 },
];

function ProcessIcon(props: { item: TopProcess }) {
  const size = devicePx(16, true);
  const icon = props.item.path ? iconFor(props.item.path, size) : undefined;
  if (icon) return <Image src={icon} width={size} height={size} fit="contain" style={{ shrink: 0, radius: 0 }} />;
  return (
    <View style={{ width: size, height: size, radius: 4, background: ui.track, align: "center", justify: "center", shrink: 0 }}>
      <Text size={9} weight={700} color={ui.muted}>
        {props.item.name.slice(0, 1).toUpperCase()}
      </Text>
    </View>
  );
}

function Entry(props: { item: TopProcess; value: string; color: string }) {
  return (
    <Row style={{ align: "center", gap: 5, width: 76, shrink: 0 }}>
      <ProcessIcon item={props.item} />
      <View style={{ direction: "column", gap: 0, flex: 1, minWidth: 0 }}>
        <Text size={10} weight={600} color={ui.text} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {props.item.name}
        </Text>
        <Text size={10} weight={700} color={props.color} style={{ ...numeric, whiteSpace: "nowrap" }}>
          {props.value}
        </Text>
      </View>
    </Row>
  );
}

const menu = (): DockMenuItem[][] => [
  [
    { label: t("widgets.hardware.top.taskManager"), icon: "info", onSelect: taskManager },
    { label: t("widgets.hardware.top.resourceMonitor"), icon: "search", onSelect: () => launch("resmon.exe") },
  ],
];

const pctText = (v: number) => `${formatNumber(v, { maximumFractionDigits: v < 10 ? 1 : 0, minimumFractionDigits: v < 10 ? 1 : 0 })}%`;

export const topCpu = defineWidget({
  type: "hardware-top-cpu",
  name: t("widgets.hardware.top.cpuName"),
  description: t("widgets.hardware.top.n3ProgramsUsingProcessor"),
  category: "system",
  defaultConfig: { click: "panel" } as TopConfig,
  settings: [clickSetting],
  setup(ctx) {
    // A gallery preview shows the sample, or what the dock already reads: a first reading of every
    // process held the thread ~16 ms as the preview came into view.
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(processPoller.acquire());
    return {};
  },
  menu,
  View({ ctx, preview }) {
    const list = preview && !processes.ready ? DEMO_CPU : processes.topCpu;
    return (
      <TopTile id={ctx.instanceId} click={ctx.config.click} segment="cpu" top={list[0]} value={list[0] ? pctText(list[0].value) : "—"} valueColor={list[0] ? loadTone(list[0].value) : undefined} tip={() => ["Top CPU", ...list.map((p) => `${p.name}: ${pctText(p.value)}`)]}>
        {list.map((p) => (
          <Entry key={p.name} item={p} value={pctText(p.value)} color={loadTone(p.value)} />
        ))}
      </TopTile>
    );
  },
});

export const topRam = defineWidget({
  type: "hardware-top-ram",
  name: t("widgets.hardware.top.ramName"),
  description: t("widgets.hardware.top.n3ProgramsWithMost"),
  category: "system",
  defaultConfig: { click: "panel" } as TopConfig,
  settings: [clickSetting],
  setup(ctx) {
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(processPoller.acquire());
    return {};
  },
  menu,
  View({ ctx, preview }) {
    const list = preview && !processes.topRam.length ? DEMO_RAM : processes.topRam;
    return (
      <TopTile id={ctx.instanceId} click={ctx.config.click} segment="memory" top={list[0]} value={list[0] ? formatBytes(list[0].value, list[0].value >= 1024 ** 3 ? 1 : 0) : "—"} tip={() => ["Top RAM", ...list.map((p) => `${p.name}: ${formatBytes(p.value, p.value >= 1024 ** 3 ? 1 : 0)}`)]}>
        {list.map((p) => (
          <Entry key={p.name} item={p} value={formatBytes(p.value, p.value >= 1024 ** 3 ? 1 : 0)} color={ui.text} />
        ))}
      </TopTile>
    );
  },
});
