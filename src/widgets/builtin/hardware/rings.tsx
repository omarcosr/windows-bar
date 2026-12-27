import { Text } from "@tarve/core";
import { system, systemPoller } from "../../../services/system";
import { launch } from "../../../services/windows";
import { numeric, ui } from "../../../theme";
import { Tile, ringSize } from "../../ui";
import type { DockMenuItem } from "../../../menu/dock-menu";
import { defineWidget } from "../../types";
import { Metric, Ring, loadTone, processorClick, processorClickSetting, processorClickTip, processorHover } from "./shared";

import { t } from "../../../i18n";
import { formatNumber } from "../../../native/locale-format";
const taskManager = () => launch("taskmgr.exe");

const perfMenu = (): DockMenuItem[][] => [
  [
    { label: t("widgets.hardware.rings.taskManager"), icon: "info", onSelect: taskManager },
    { label: t("widgets.hardware.rings.resourceMonitor"), icon: "search", onSelect: () => launch("resmon.exe") },
  ],
];

/** A ring tile; its click opens the processor panel on `segment` (or Task Manager, by "On click"), as the CPU and RAM tile's. */
function RingTile(props: { label: string; percent: number; detail: string; widest: string; tipId: string; tip: () => string[]; preview: boolean; click: unknown; segment: "cpu" | "memory" }) {
  const tone = loadTone(props.percent);
  const config = { click: props.click };
  return (
    <Tile
      lead="round"
      onClick={processorClick(props.tipId, config, props.segment)}
      panelHover={processorHover(props.tipId, config, props.segment)}
      preview={props.preview}
      tip={{ id: props.tipId, lines: () => [...props.tip(), processorClickTip(config)] }}
    >
      <Ring value={props.percent / 100} color={tone}>
        <Text size={Math.round(ringSize() * 0.35)} weight={700} color={ui.text} style={numeric}>
          {String(props.percent)}
        </Text>
      </Ring>
      <Metric label={props.label} value={props.detail} widest={props.widest} />
    </Tile>
  );
}

export const cpuRing = defineWidget({
  type: "hardware-cpu-ring",
  name: t("widgets.hardware.rings.cpuRing"),
  description: t("widgets.hardware.rings.processorUsageInRing"),
  category: "system",
  defaultConfig: { click: "panel" },
  settings: [processorClickSetting],
  setup(ctx) {
    ctx.onDispose(systemPoller.acquire());
    return {};
  },
  menu: perfMenu,
  View({ ctx, preview }) {
    const cpu = preview && !system.cpuHistory.length ? 23 : system.cpu;
    const tip = () => [t("widgets.hardware.rings.processorInUseAll", { cpu: system.cpu })];
    return <RingTile label="CPU" percent={cpu} detail={`${cpu}%`} widest="100%" tipId={`tip:${ctx.instanceId}`} tip={tip} preview={preview} click={ctx.config.click} segment="cpu" />;
  },
});

export const ramRing = defineWidget({
  type: "hardware-ram-ring",
  name: t("widgets.hardware.rings.ramRing"),
  description: t("widgets.hardware.rings.memoryInUseIn"),
  category: "system",
  defaultConfig: { click: "panel" },
  settings: [processorClickSetting],
  setup(ctx) {
    ctx.onDispose(systemPoller.acquire());
    return {};
  },
  menu: perfMenu,
  View({ ctx, preview }) {
    const demo = preview && !system.ramTotalGb;
    const load = demo ? 58 : system.ram;
    const used = demo ? 9.3 : system.ramUsedGb;
    const total = demo ? 16 : system.ramTotalGb;
    const fmt = (n: number) => formatNumber(n, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    const tip = () => [t("widgets.hardware.rings.memoryOfGbIn", { p0: fmt(system.ramUsedGb), p1: fmt(system.ramTotalGb), ram: system.ram })];
    return <RingTile label="RAM" percent={load} detail={`${fmt(used)}/${Math.round(total)} GB`} widest={`${fmt(total)}/${Math.round(total)} GB`} tipId={`tip:${ctx.instanceId}`} tip={tip} preview={preview} click={ctx.config.click} segment="memory" />;
  },
});
