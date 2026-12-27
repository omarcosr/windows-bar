import { Row, Text, toRaw, type Child } from "@tarve/core";
import { ui } from "../../../theme";
import { DemoTag } from "../../ui";
import { refreshers } from "../finance/shared";

import { t } from "../../../i18n";
import { formatNumber } from "../../../native/locale-format";
/** The instance's "refresh now" (finance/shared's remote() registers it). */
export function refreshNow(state: object) {
  void refreshers.get(toRaw(state))?.();
}

/** A compact number in the regional format: 1,2 mil, 3,4 mi. */
export function compact(n: number) {
  return formatNumber(n, { notation: "compact", maximumFractionDigits: 1 });
}

/** compact without its decimal (4 mil), where a column has no room for it. */
export function compactWhole(n: number) {
  return formatNumber(n, { notation: "compact", maximumFractionDigits: 0 });
}

export function errorText(error: unknown) {
  const s = String(error instanceof Error ? error.message : error);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
}

/** Title line with the "demo" / "erro" tag on its baseline; the title clips before the value beside it. */
export function Title(props: { text: string; demo: boolean; error?: string }) {
  return (
    <Row style={{ flex: 1, align: "center", gap: 4, overflow: "hidden" }}>
      <Text size={11} weight={600} color={ui.text} style={{ shrink: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
        {props.text}
      </Text>
      <DemoTag demo={props.demo} error={props.error ? t("widgets.online.common.error") : undefined} />
    </Row>
  );
}

/** The last lines of every online tip: where the numbers come from (or why they are samples) and the click. */
export function sourceLines(state: { demo: boolean; error: string }, source: string, click: string, setup = t("widgets.online.common.enterKeyInSettings")) {
  return [state.demo ? t("widgets.online.common.sampleData", { setup }) : state.error ? t("widgets.online.common.couldntRead", { error: state.error }) : t("widgets.online.common.source", { source }), click];
}

/** "▲ 18%" for the tips. */
export function changeLine(change: number) {
  return `${change >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(change))}%`;
}

/** Small value + label pair on one baseline. */
export function Stat(props: { label: string; value: Child; color?: string }) {
  return (
    <Row style={{ align: "end", gap: 3 }}>
      <Text size={12} weight={700} color={props.color ?? ui.text}>
        {props.value}
      </Text>
      <Text size={9} color={ui.muted}>
        {props.label}
      </Text>
    </Row>
  );
}

/** Week-over-week arrow and percentage. */
export function Trend(props: { change: number }) {
  const up = props.change >= 0;
  return (
    <Text size={10} weight={700} color={up ? ui.green : ui.danger}>
      {`${up ? "▲" : "▼"} ${Math.abs(Math.round(props.change))}%`}
    </Text>
  );
}

export function percentChange(current: number, previous: number) {
  return previous ? ((current - previous) / Math.abs(previous)) * 100 : 0;
}
