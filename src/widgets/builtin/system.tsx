import { Column, Row, Text } from "@tarve/core";
import { panelHover } from "../../menu/panel";
import { toggleProcessor } from "../../panels/processor";
import { system, systemPoller } from "../../services/system";
import { launch } from "../../services/windows";
import { numeric, ui } from "../../theme";
import { Meter, Tile } from "../ui";
import { defineWidget } from "../types";
import { Ring, loadTone } from "./hardware/shared";

import { t } from "../../i18n";

function Line(props: { label: string; value: number }) {
  const l = ui.tile.lines;
  return (
    <Row style={{ align: "center", gap: 7 }}>
      <Text size={l.secondary - 1} weight={600} color={ui.muted} style={{ width: 26, lineHeight: l.lineHeight }}>
        {props.label}
      </Text>
      <Meter value={props.value / 100} width={62} color={loadTone(props.value)} height={4} />
      <Text size={l.secondary} weight={700} color={ui.text} style={{ ...numeric, width: 32, textAlign: "right", lineHeight: l.lineHeight }}>
        {`${props.value}%`}
      </Text>
    </Row>
  );
}

export default defineWidget({
  type: "system",
  name: t("widgets.system.cpuAndRam"),
  description: t("widgets.system.liveProcessorAndMemory"),
  category: "system",
  defaultConfig: { click: "panel" },
  settings: [
    {
      kind: "choice",
      key: "click",
      label: t("widgets.system.onClick"),
      options: [
        { value: "panel", label: t("widgets.system.openPanel") },
        { value: "taskManager", label: t("widgets.system.openTaskManager") },
      ],
    },
  ],
  setup(ctx) {
    ctx.onDispose(systemPoller.acquire());
    return {};
  },
  menu() {
    return [
      [
        { label: t("widgets.system.taskManager"), icon: "info", onSelect: () => launch("taskmgr.exe") },
        { label: t("widgets.system.resourceMonitor"), icon: "search", onSelect: () => launch("resmon.exe") },
        { label: t("widgets.system.systemInformation"), icon: "settings", onSelect: () => launch("ms-settings:about") },
      ],
    ];
  },
  View({ ctx, preview }) {
    const anchor = `tip:${ctx.instanceId}`;
    // As the CPU meter Task Manager leaves in the notification area, a click can open Task Manager instead.
    const panel = ctx.config.click !== "taskManager";
    return (
      <Tile
        icon={<Ring value={system.cpu / 100} color={loadTone(system.cpu)} size={ui.app.icon - 4} />}
        value={`${system.cpu}%`}
        preview={preview}
        onClick={() => (panel ? toggleProcessor(anchor, "cpu") : launch("taskmgr.exe"))}
        panelHover={panel ? panelHover("processor", anchor, () => toggleProcessor(anchor, "cpu")) : undefined}
        tip={{
          id: anchor,
          lines: () => [
            t("widgets.system.usageNowAverageOf"),
            t("widgets.system.processor", { cpu: system.cpu }),
            t("widgets.system.memoryInUse", { ram: system.ram }),
            panel ? t("widgets.system.clickPanel") : t("widgets.system.clickTaskManager"),
          ],
        }}
      >
        <Column style={{ gap: ui.tile.lines.gap + 2, flex: 1, justify: "center" }}>
          <Line label="CPU" value={system.cpu} />
          <Line label="RAM" value={system.ram} />
        </Column>
      </Tile>
    );
  },
});
