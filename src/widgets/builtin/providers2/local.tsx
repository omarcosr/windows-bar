import { Column, Row, Text, store, toRaw } from "@tarve/core";
import { launch } from "../../../services/windows";
import { onClock, type ClockSubscription } from "../../../services/clock";
import { aiUsage, opencodePoller, refreshOpencode, resetLabel, tokensLabel } from "../../../services/ai-usage";
import { gemini, geminiDemo, geminiPoller, refreshGemini } from "../../../services/providers2-gemini";
import { lineBox, numeric, ui } from "../../../theme";
import { Badge, Meter, Tile } from "../../ui";
import { BrandIcon } from "../../brand-icons";
import { defineWidget, type WidgetContext } from "../../types";
import { StatusLine, demo, rowGap, short, showsData, tight, tone, whenLabel } from "../ai/shared";

import { t } from "../../../i18n";
import { formatMoney, formatNumber } from "../../../native/locale-format";
// ---------------------------------------------------------------- Gemini CLI

/** Re-renders exactly when a shown "renova em" label changes (the shared clock, like ai/shared's ticker). */
function geminiTicker<C extends object>(ctx: WidgetContext<C>) {
  let sub: ClockSubscription | undefined;
  const state = store({
    count: 0,
    get tick(): number {
      sub?.update();
      return this.count;
    },
  });
  sub = onClock(
    (now, covered) => {
      if (covered) return null;
      let next = Infinity;
      for (const m of toRaw(gemini).usage.models) {
        if (!m.resetsAt || m.resetsAt <= now) continue;
        const minutes = Math.ceil((m.resetsAt - now) / 60_000);
        next = Math.min(next, m.resetsAt - (Math.min(minutes, 24 * 60) - 1) * 60_000);
      }
      return next === Infinity ? null : next;
    },
    () => state.count++,
  );
  ctx.onDispose(sub.cancel);
  return state;
}

const GEMINI_URL = "https://aistudio.google.com/usage";

const geminiWidget = defineWidget({
  type: "ai-gemini-cli",
  name: t("widgets.providers2.local.geminiCliUsage"),
  description: t("widgets.providers2.local.remainingDailyQuotaPer"),
  category: "productivity",
  defaultConfig: {},
  setup(ctx) {
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(geminiPoller.acquire());
    return geminiTicker(ctx);
  },
  hidden: () => gemini.usage.status === "missing",
  menu: () => [[{ label: t("widgets.providers2.local.refreshNow"), icon: "download", onSelect: () => void refreshGemini() }]],
  View({ state, ctx, preview }) {
    void state.tick;
    const u = preview ? geminiDemo() : gemini.usage;
    const rows = u.models.slice(0, 2);
    const tip = () => [
      t("widgets.providers2.local.geminiCliDailyQuota"),
      ...u.models.map((m) => t("widgets.providers2.local.used", { model: m.model, used: m.used, p2: m.resetsAt ? t("widgets.providers2.local.resetsIn", { p0: resetLabel(m.resetsAt), p1: whenLabel(m.resetsAt) }) : "" })),
      ...(u.status === "ok" ? [] : [u.note || t("widgets.providers2.local.unavailable")]),
      preview ? t("widgets.providers2.local.sampleData") : t("widgets.providers2.local.sourceGeminiCliGoogle"),
      t("widgets.providers2.local.clickToOpenUsage"),
    ];
    return (
      <Tile icon={<BrandIcon brand="googlegemini" />} value={u.status === "ok" && rows[0] ? `${rows[0].used}%` : "—"} valueColor={rows[0] ? tone(rows[0].used) : undefined} style={{ minWidth: 196 }} onClick={() => launch(GEMINI_URL)} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview}>
        <Column style={{ flex: 1, gap: rowGap(3) }}>
          {u.status === "ok" && rows.length ? (
            rows.map((m) => (
              <Row style={{ align: "center", gap: 6 }}>
                <Text size={10} weight={600} color={ui.muted} style={{ ...tight(), width: 52 }}>
                  {m.model.length > 10 ? `${m.model.slice(0, 9)}…` : m.model}
                </Text>
                <Meter value={m.used / 100} width={40} color={tone(m.used)} />
                <Text size={11} weight={700} color={ui.text} style={{ ...numeric, ...tight(), width: 30, textAlign: "right" }}>
                  {`${m.used}%`}
                </Text>
                <Text size={10} color={ui.muted} style={{ ...numeric, ...tight() }}>
                  {resetLabel(m.resetsAt)}
                </Text>
              </Row>
            ))
          ) : (
            <>
              <Row style={{ align: "center", gap: 6 }}>
                <Badge color="#4285f4" letter="G" />
                <Text size={11} weight={600} color={ui.text} style={tight()}>
                  {"Gemini CLI"}
                </Text>
              </Row>
              {short() ? null : u.status === "ok" ? (
                <Text size={10} color={ui.muted} style={tight()}>
                  {t("widgets.providers2.local.noQuotaReported")}
                </Text>
              ) : (
                <Text size={10} color={u.status === "expired" ? ui.amber : ui.muted} style={tight()}>
                  {u.status === "loading" ? t("widgets.providers2.local.loading") : u.note || t("widgets.providers2.local.unavailable2")}
                </Text>
              )}
            </>
          )}
        </Column>
      </Tile>
    );
  },
});

// ---------------------------------------------------------------- OpenCode plan (5 h + 7 days + top model)

const dollars = (value: number) => formatMoney(value, "USD");

function UsageLine(props: { label: string; tokens: number; cost: number }) {
  return (
    <Row style={{ align: "center", gap: 6 }}>
      <Text size={10} weight={600} color={ui.muted} style={{ ...tight(), width: 22 }}>
        {props.label}
      </Text>
      <Text size={11} weight={700} color={ui.text} style={{ ...numeric, ...tight(), flex: 1 }}>
        {tokensLabel(props.tokens)}
      </Text>
      <Text size={10} color={ui.muted} style={{ ...numeric, ...tight() }}>
        {props.cost > 0 ? dollars(props.cost) : ""}
      </Text>
    </Row>
  );
}

const opencodePlan = defineWidget({
  type: "ai-opencode-plan",
  name: t("widgets.providers2.local.opencodePlan"),
  description: t("widgets.providers2.local.opencodeTokensAndCost"),
  category: "productivity",
  defaultConfig: {},
  setup(ctx) {
    if (!ctx.instanceId.startsWith("preview:")) ctx.onDispose(opencodePoller.acquire());
    return {};
  },
  hidden: () => aiUsage.opencode.status === "missing",
  menu: () => [[{ label: t("widgets.providers2.local.refreshNow"), icon: "download", onSelect: () => void refreshOpencode() }]],
  View({ ctx, preview }) {
    const u = preview ? demo.opencode() : aiUsage.opencode;
    const top = u.top[0];
    const tip = () => [
      t("widgets.providers2.local.opencodeLast5H", { p0: formatNumber(u.tokens5h), p1: u.cost5h > 0 ? ` · ${dollars(u.cost5h)}` : "", count: u.tokens5h }),
      t("widgets.providers2.local.last7DaysTokens", { p0: formatNumber(u.tokens7d), p1: u.cost7d > 0 ? ` · ${dollars(u.cost7d)}` : "", messages7d: formatNumber(u.messages7d), count: u.messages7d }),
      ...(top ? [t("widgets.providers2.local.mostUsedModelOf", { model: top.model, share: top.share })] : []),
      t("widgets.providers2.local.costIsWhatOpencode"),
      preview ? t("widgets.providers2.local.sampleData") : t("widgets.providers2.local.sourceOpencodeLocalDatabase", { p0: u.updated ? t("widgets.providers2.local.read", { p0: whenLabel(u.updated) }) : "" }),
    ];
    return (
      <Tile icon={<BrandIcon brand="opencode" />} value={showsData(u) ? tokensLabel(u.tokens5h) : "—"} width={short() ? 176 : 214} gap={10} lead={short() ? "round" : undefined} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview}>
        {/* Badge and model are 30 px tall: on a 28 px tile the model is in the tip. */}
        {short() ? (
          <Badge color="#3b3b40" letter="O" />
        ) : (
        <Column style={{ align: "center", gap: 3, width: 58, ...tight() }}>
          <Badge color="#3b3b40" letter="O" />
          <Text size={9} color={ui.muted} style={{ textAlign: "center" }}>
            {top ? `${top.model.length > 11 ? `${top.model.slice(0, 10)}…` : top.model}` : "OpenCode"}
          </Text>
          {/* The share only where badge, model and share fit inside the tile's border. */}
          {top && 14 + 2 * (3 + lineBox(9, tight().lineHeight)) <= ui.tile.height - 2 ? (
            <Text size={9} color={ui.faint} style={numeric}>
              {`${top.share}%`}
            </Text>
          ) : null}
        </Column>
        )}
        {showsData(u) ? (
          <Column style={{ flex: 1, gap: rowGap(4) }}>
            <UsageLine label="5h" tokens={u.tokens5h} cost={u.cost5h} />
            <UsageLine label={t("widgets.providers2.local.wk")} tokens={u.tokens7d} cost={u.cost7d} />
          </Column>
        ) : (
          <StatusLine usage={u} />
        )}
      </Tile>
    );
  },
});

export default [geminiWidget, opencodePlan];
