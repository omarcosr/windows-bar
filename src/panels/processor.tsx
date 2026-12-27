import { cpus, uptime } from "node:os";
import { Image, Row, Text } from "@tarve/core";
import { View } from "../menu/page-controls";
import { AreaChart, Card, EmptyState, Glyph, IconButton, PanelButton, PanelHeader, RowItem, SectionTitle, Segmented, corner, loadColor, space, textSize, withAlpha } from "../menu/panel-kit";
import { backPage, panelContentWidth, panelLookNow, panelPage, panelStore, showPage, togglePanel, type PanelSpec } from "../menu/panel";
import { endProcessGroup, formatBytes, processDetail, processDetailWatch, processInfo, type TopProcess } from "../services/hardware-perf";
import { iconFor } from "../services/icons";
import { system, systemPoller } from "../services/system";
import { launch, openFileLocation } from "../services/windows";
import { devicePx, legible, MARK_CONTRAST, numeric, onWhite, ui } from "../theme";

import { language, t } from "../i18n";
import { formatDuration, formatNumber } from "../native/locale-format";
import { holdShown, openPanelSettings, panelValues, visibleIds } from "./options";

/**
 * The processor panel, opened by the CPU and RAM tile and the top CPU / top RAM tiles: usage now
 * and over the last 90 s, and the programs using the most, for the processor and for memory.
 * A program opens a page with what the dock already does with one (its file's location, End task
 * behind a confirmation), and Task Manager is a click away. Its blocks, their parts and values are
 * the user's (panels/options.ts).
 */

const WIDTH = 368;
/** systemPoller's history: 60 samples of 1.5 s. */
const CAPACITY = 60;

type Segment = "cpu" | "memory";

/** Each surface's own (the dock's popup, the settings preview): the segment chosen, the program whose page is open, an End task that failed. */
const local = panelStore(() => ({ segment: "cpu" as Segment, selected: "", notice: "" }));

const taskManager = () => launch("taskmgr.exe");

const memoryColor = () => (onWhite() ? "#7a3fc8" : "#b48cff");

const pct = (v: number) => `${formatNumber(v, { maximumFractionDigits: v < 10 ? 1 : 0, minimumFractionDigits: v < 10 ? 1 : 0 })}%`;
const bytes = (v: number) => formatBytes(v, v >= 1024 ** 3 ? 1 : 0);

const cpuModel = (() => {
  const model = cpus()[0]?.model ?? "";
  // "13th Gen Intel(R) Core(TM) i9-13900H" → "13th Gen Intel Core i9-13900H"
  return model.replace(/\((R|TM|tm)\)/g, "").replace(/\s+CPU\s+@.*$/, "").replace(/\s+/g, " ").trim();
})();
const logical = cpus().length;

const upFor = () => formatDuration(uptime() / 60);

function ProcessIcon(props: { item: { name: string; path: string }; size?: number }) {
  const size = devicePx(props.size ?? 24, true);
  const icon = props.item.path ? iconFor(props.item.path, size) : undefined;
  const box = props.size ?? 24;
  return (
    <View style={{ width: 32, height: 32, align: "center", justify: "center", shrink: 0 }}>
      {icon ? (
        <Image src={icon} width={size} height={size} fit="contain" style={{ radius: 0 }} />
      ) : (
        <View style={{ width: box, height: box, radius: corner(7, box / 2), background: ui.track, align: "center", justify: "center" }}>
          <Text size={Math.round(box * 0.5)} weight={700} color={ui.muted}>
            {props.item.name.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      )}
    </View>
  );
}

function Fact(props: { text: string }) {
  return (
    <Text size={textSize(11.5)} color={ui.muted} style={{ ...numeric, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
      {props.text}
    </Text>
  );
}

function Usage() {
  const cpu = local.segment === "cpu";
  const value = cpu ? system.cpu : system.ram;
  const color = cpu ? ui.blue : memoryColor();
  const used = system.ramUsedGb * 1024 ** 3;
  const total = system.ramTotalGb * 1024 ** 3;
  const parts = visibleIds("processor", "usage");
  return (
    <Card padding={{ left: 12, right: 12, top: space(12), bottom: space(10) }} gap={space(10)}>
      <Row style={{ align: "end", gap: 10 }}>
        <Text size={textSize(34)} weight={600} color={ui.text} style={{ ...numeric, lineHeight: 1 }}>
          {`${value}%`}
        </Text>
        <View style={{ flex: 1, minWidth: 0, gap: 1, padding: { bottom: 2 } }}>
          <Text size={textSize(12)} weight={600} color={legible(loadColor(value))}>
            {cpu ? t("panels.processor.cpuUsage") : t("panels.processor.memoryUsage")}
          </Text>
          <Fact text={cpu ? cpuModel || t("panels.processor.cpu") : t("panels.processor.memoryOf", { used: bytes(used), total: bytes(total) })} />
        </View>
      </Row>
      {parts.includes("chart") ? (
        <AreaChart
          key={local.segment}
          values={cpu ? system.cpuHistory : system.ramHistory}
          capacity={CAPACITY}
          width={panelContentWidth(panelLookNow().width) - 24}
          height={74}
          color={legible(color, MARK_CONTRAST)}
          label={cpu ? t("panels.processor.cpuChart") : t("panels.processor.memoryChart")}
        />
      ) : null}
      {parts.includes("details") ? (
        <Row style={{ justify: "between", gap: 12 }}>
          <Fact text={cpu ? t("panels.processor.logical", { count: logical }) : t("panels.processor.available", { value: bytes(Math.max(0, total - used)) })} />
          <Fact text={cpu ? t("panels.processor.uptime", { time: upFor() }) : t("panels.processor.total", { value: bytes(total) })} />
        </Row>
      ) : null}
    </Card>
  );
}

function Programs() {
  const cpu = local.segment === "cpu";
  const { programs, processCount, sort } = panelValues("processor");
  const top: TopProcess[] = (cpu ? processDetail.topCpu : processDetail.topRam).slice(0, programs);
  const list = sort === "name" ? [...top].sort((a, b) => a.name.localeCompare(b.name, language)) : top;
  if (!list.length)
    return (
      <Card>
        <EmptyState glyph={0xe9d9 /* Diagnostic */} title={t("panels.processor.measuring")} text={t("panels.processor.measuringText")} />
      </Card>
    );
  return (
    <Card padding={4} gap={0}>
      {list.map((p) => (
        <RowItem
          key={p.name}
          id={`pp-row-${p.name}`}
          layout
          icon={<ProcessIcon item={p} />}
          title={p.name}
          subtitle={processCount ? t("panels.processor.processes", { count: p.count }) : undefined}
          trailing={
            <Text size={textSize(13)} weight={600} color={cpu ? legible(loadColor(p.value, 25, 50)) : ui.text} style={{ ...numeric, whiteSpace: "nowrap" }}>
              {cpu ? pct(p.value) : bytes(p.value)}
            </Text>
          }
          chevron
          onClick={() => {
            local.selected = p.name;
            showPage("process");
          }}
        />
      ))}
    </Card>
  );
}

/** The usage now, an End task that failed, and what the user put on the first page, in their order. */
function MainPage() {
  const blocks = visibleIds("processor", "blocks");
  const notice = local.notice ? (
    <Row key="notice" style={{ gap: 8, align: "center", padding: { left: 4, right: 4 } }}>
      <Glyph code={0xe7ba /* Warning */} size={14} color={legible(ui.amber, MARK_CONTRAST)} />
      <Text size={textSize(12)} color={ui.text} style={{ flex: 1 }}>
        {local.notice}
      </Text>
    </Row>
  ) : null;
  const block = (id: (typeof blocks)[number]) => {
    if (id === "switcher")
      return (
        <Segmented
          key={id}
          id="pp-seg"
          label={t("panels.processor.segments")}
          value={local.segment}
          options={[
            { value: "cpu", label: t("panels.processor.cpu") },
            { value: "memory", label: t("panels.processor.memory") },
          ]}
          onChange={(v) => (local.segment = v)}
        />
      );
    if (id === "usage") return <Usage key={id} />;
    if (id === "programs")
      return (
        <View key={id} style={{ gap: space(12) }}>
          {notice}
          <SectionTitle title={t("panels.processor.usingMost")} />
          <Programs />
        </View>
      );
    return <PanelButton key={id} id="pp-taskmgr" label={t("panels.processor.taskManager")} glyph={0xe9d9 /* Diagnostic */} onClick={taskManager} />;
  };
  return (
    <>
      <PanelHeader
        title={t("panels.processor.title")}
        trailing={
          <>
            <IconButton id="pp-resmon" glyph={0xe9f9 /* ReportDocument */} label={t("panels.processor.resourceMonitor")} onClick={() => launch("resmon.exe")} />
            <IconButton id="pp-customise" glyph={0xe70f /* Edit */} label={t("panels.options.customise")} onClick={() => openPanelSettings("processor")} />
          </>
        }
      />
      {blocks.map(block)}
      {blocks.includes("programs") ? null : notice}
    </>
  );
}

function Stat(props: { label: string; value: string; color?: string }) {
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 2, padding: { top: 8, bottom: 8, left: 10, right: 10 }, radius: corner(12, 20), background: withAlpha(props.color ?? ui.text, onWhite() ? 0.06 : 0.07) }}>
      <Text size={textSize(11.5)} color={ui.muted}>
        {props.label}
      </Text>
      <Text size={textSize(16)} weight={600} color={ui.text} style={numeric}>
        {props.value}
      </Text>
    </View>
  );
}

function ProcessPage() {
  void processDetail.rev;
  const info = processInfo(local.selected);
  if (!info.count)
    return (
      <>
        <PanelHeader title={local.selected} />
        <Card>
          <EmptyState glyph={0xe711 /* Cancel */} title={t("panels.processor.notRunning", { name: local.selected })} />
        </Card>
      </>
    );
  return (
    <>
      <PanelHeader title={info.name} subtitle={t("panels.processor.processes", { count: info.count })} />
      <Card gap={10}>
        <Row style={{ align: "center", gap: 10 }}>
          <ProcessIcon item={info} size={28} />
          <Text size={textSize(12)} color={ui.muted} style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {info.path || t("panels.processor.noPath")}
          </Text>
        </Row>
        <Row style={{ gap: 8 }}>
          <Stat label={t("panels.processor.cpu")} value={pct(info.cpu)} color={ui.blue} />
          <Stat label={t("panels.processor.memory")} value={bytes(info.ram)} color={memoryColor()} />
        </Row>
      </Card>
      {/* End task first: not at the page's foot, where its confirmation's buttons come. */}
      <Card padding={4} gap={0}>
        <RowItem
          id="pp-end"
          icon={0xe733 /* Blocked */}
          title={t("panels.processor.endTask")}
          subtitle={info.own ? t("panels.processor.own") : info.protected ? t("panels.processor.protected") : undefined}
          danger={!info.protected}
          destructive
          disabled={info.protected}
          chevron={!info.protected}
          onClick={() => showPage("confirm")}
        />
        <RowItem
          id="pp-folder"
          icon={0xe838 /* FolderOpen */}
          title={t("panels.processor.openFileLocation")}
          disabled={!info.path}
          onClick={() => openFileLocation(info.path)}
        />
        <RowItem id="pp-row-taskmgr" icon={0xe9d9} title={t("panels.processor.taskManager")} onClick={taskManager} />
      </Card>
    </>
  );
}

function ConfirmPage() {
  const info = processInfo(local.selected);
  return (
    <>
      <PanelHeader title={t("panels.processor.endTaskTitle", { name: local.selected })} />
      <Card>
        <Row style={{ gap: 10, align: "start" }}>
          <Glyph code={0xe7ba /* Warning */} size={18} color={legible(ui.amber, MARK_CONTRAST)} />
          <Text size={textSize(12.5)} color={ui.text} style={{ flex: 1, minWidth: 0 }}>
            {t("panels.processor.endTaskWarning", { count: info.count })}
          </Text>
        </Row>
      </Card>
      <Row style={{ gap: 8 }}>
        <PanelButton id="pp-cancel" label={t("panels.processor.cancel")} grow onClick={() => backPage()} />
        <PanelButton
          id="pp-confirm"
          label={t("panels.processor.endTask")}
          variant="danger"
          destructive
          grow
          disabled={!info.count || info.protected}
          onClick={() => {
            const { failed } = endProcessGroup(local.selected);
            local.notice = failed ? t("panels.processor.endFailed", { count: failed }) : "";
            backPage(2);
          }}
        />
      </Row>
    </>
  );
}

export const processorPanel: PanelSpec = {
  id: "processor",
  width: WIDTH,
  acquire() {
    local.notice = "";
    // Each sampled only while its block shows: every process every 2 s is not free. A program's page is reached from the list.
    return holdShown("processor", "blocks", { usage: () => systemPoller.acquire(), programs: () => processDetailWatch.acquire() });
  },
  View() {
    const page = panelPage();
    if (page === "process") return <ProcessPage />;
    if (page === "confirm") return <ConfirmPage />;
    return <MainPage />;
  },
};

/** The tiles' click: the panel above `anchor`, on `segment` unless the user chose the page it opens on; closed when it is open from that tile. */
export function toggleProcessor(anchor: string, segment: Segment) {
  const { start } = panelValues("processor");
  local.segment = start === "tile" ? segment : start;
  togglePanel(processorPanel, anchor);
}

/** For the screenshot harness. */
export const processorState = local;
