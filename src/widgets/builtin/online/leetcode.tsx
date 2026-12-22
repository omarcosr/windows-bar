import { Column, Row, Text, store } from "@tarve/core";
import { launch } from "../../../services/windows";
import { graphql } from "../../../services/online-http";
import { numeric, ui, onWhite } from "../../../theme";
import { Tile } from "../../ui";
import { BrandIcon } from "../../brand-icons";
import { defineWidget } from "../../types";
import { Badge, errorText, refreshNow, registerRefresh, sourceLines } from "./common";
import { refreshWidget } from "../../../services/remote";
import { oneRow } from "../finance/shared";

import { t as tr } from "../../../i18n";
const QUERY = `query userStats($username: String!) {
  matchedUser(username: $username) {
    submitStatsGlobal { acSubmissionNum { difficulty count } }
    userCalendar { streak totalActiveDays submissionCalendar }
  }
}`;

const DAY_S = 86_400;

/** Days in a row (UTC, as LeetCode counts them) with a submission, ending today or yesterday. */
function currentStreak(calendar: Record<string, number>) {
  const active = new Set(
    Object.entries(calendar)
      .filter(([, n]) => n > 0)
      .map(([t]) => Math.floor(Number(t) / DAY_S)),
  );
  let day = Math.floor(Date.now() / 1000 / DAY_S);
  if (!active.has(day)) day--;
  let streak = 0;
  while (active.has(day)) {
    streak++;
    day--;
  }
  return streak;
}

const DEMO = { solved: 312, easy: 140, medium: 142, hard: 30, streak: 12, best: 41 };

export default defineWidget({
  type: "online-leetcode",
  name: "LeetCode",
  description: tr("widgets.online.leetcode.problemsSolvedEasyMedium"),
  category: "productivity",
  defaultConfig: { username: "" },
  settings: [{ kind: "text", key: "username", label: tr("widgets.online.leetcode.leetcodeUsername"), description: tr("widgets.online.leetcode.emptyShowsSampleData"), placeholder: "seu-usuario" }],
  setup(ctx) {
    const state = store({ ...DEMO, demo: true, error: "" });
    const load = async () => {
      const username = String(ctx.config.username || "").trim();
      if (!username) {
        Object.assign(state, { ...DEMO, demo: true, error: "" });
        return;
      }
      try {
        const data = await graphql<{
          matchedUser: {
            submitStatsGlobal: { acSubmissionNum: { difficulty: string; count: number }[] };
            userCalendar: { streak: number; submissionCalendar: string };
          } | null;
        }>("https://leetcode.com/graphql", QUERY, { username }, { Referer: "https://leetcode.com" }, "LeetCode");
        const user = data.matchedUser;
        if (!user) throw new Error(tr("widgets.online.leetcode.userNotFound"));
        const n = (d: string) => user.submitStatsGlobal.acSubmissionNum.find((x) => x.difficulty === d)?.count ?? 0;
        let calendar: Record<string, number> = {};
        try {
          calendar = JSON.parse(user.userCalendar.submissionCalendar || "{}");
        } catch {}
        Object.assign(state, {
          solved: n("All"),
          easy: n("Easy"),
          medium: n("Medium"),
          hard: n("Hard"),
          streak: currentStreak(calendar),
          best: user.userCalendar.streak,
          demo: false,
          error: "",
        });
      } catch (error) {
        state.error = errorText(error);
      }
    };
    registerRefresh(state, load);
    refreshWidget(ctx, 30 * 60_000, load, () => !!state.error);
    return state;
  },
  menu({ state, ctx }) {
    const user = String(ctx.config.username || "").trim();
    return [
      [
        { label: tr("widgets.online.leetcode.easyMediumHard", { easy: state.easy, medium: state.medium, hard: state.hard }), onSelect: () => {} },
        { label: tr("widgets.online.leetcode.longestStreakThisYear", { best: state.best }), onSelect: () => {} },
      ],
      [
        { label: tr("widgets.online.leetcode.openProfile"), icon: "chevron-right", onSelect: () => launch(user ? `https://leetcode.com/u/${user}/` : "https://leetcode.com") },
        { label: tr("widgets.online.leetcode.refreshNow"), icon: "download", onSelect: () => refreshNow(state) },
      ],
    ];
  },
  View({ state, ctx, preview }) {
    const user = String(ctx.config.username || "").trim();
    const tip = () => [
      tr("widgets.online.leetcode.problemsSolved", { p0: user || "LeetCode", p1: state.solved }),
      tr("widgets.online.leetcode.easyMediumHard", { easy: state.easy, medium: state.medium, hard: state.hard }),
      tr("widgets.online.leetcode.currentStreakLongestThis", { count: state.streak, best: state.best }),
      ...sourceLines(state, tr("widgets.online.leetcode.leetcodePublicProfile"), tr("widgets.online.leetcode.clickToOpenProfile"), tr("widgets.online.leetcode.enterUsernameInSettings")),
    ];
    return (
      <Tile icon={<BrandIcon brand="leetcode" />} value={String(state.solved)} width={168} onClick={() => launch(user ? `https://leetcode.com/u/${user}/` : "https://leetcode.com")} tip={{ id: `tip:${ctx.instanceId}`, lines: tip }} preview={preview}>
        <Badge color="#ffa116" letter="L" fg="#1a1a1a" size={18} />
        {/* Both rows at the font's own line height take 34 px: a 28-32 px tile (oneRow) closes them up. */}
        <Column style={{ flex: 1, gap: 1, ...(oneRow() ? { lineHeight: 1.1 } : {}) }}>
          <Row style={{ align: "center", gap: 4 }}>
            <Text size={12} weight={700} color={ui.text} style={numeric}>
              {String(state.solved)}
            </Text>
            <Text size={9} color={state.error ? ui.danger : ui.muted}>
              {state.error ? tr("widgets.online.leetcode.error") : state.demo ? tr("widgets.online.leetcode.solvedDemo") : "resolvidos"}
            </Text>
          </Row>
          <Row style={{ align: "center", gap: 5 }}>
            <Text size={10} weight={600} color={onWhite() ? "#00695e" : "#00b8a3"} style={numeric}>{String(state.easy)}</Text>
            <Text size={10} weight={600} color={onWhite() ? "#805300" : "#ffc01e"} style={numeric}>{String(state.medium)}</Text>
            <Text size={10} weight={600} color={onWhite() ? ui.danger : "#ef4743"} style={numeric}>{String(state.hard)}</Text>
            <Text size={10} weight={700} color={state.streak ? ui.orange : ui.faint} style={{ ...numeric, flex: 1, textAlign: "right" }}>
              {`🔥 ${state.streak}`}
            </Text>
          </Row>
        </Column>
      </Tile>
    );
  },
});
