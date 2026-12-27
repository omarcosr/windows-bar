import { Text } from "@tarve/core";
import { actions, brightnessPoller, changeBrightness, stepBrightness } from "../../../services/actions-state";
import { launch } from "../../../services/windows";
import { numeric, ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { RoundButton, Tile } from "../../ui";
import { defineWidget } from "../../types";
import { fluent, G, Glyph, Percent } from "./shared";

import { t } from "../../../i18n";
const STEP = 10;

/** A level read from the display the bar is on: none before the first read or without a control. */
const known = () => actions.brightnessSource === "panel" || actions.brightnessSource === "ddc";

/** Brightness of the display the bar is on: the laptop panel's (display IOCTL) or an external monitor's over DDC/CI. */
export default defineWidget({
  type: "actions-brightness",
  name: t("widgets.actions.brightness.brightness"),
  description: t("widgets.actions.brightness.brightnessOfLaptopScreen"),
  category: "system",
  defaultConfig: {},
  setup(ctx) {
    ctx.onDispose(brightnessPoller.acquire());
    return {};
  },
  hidden: () => !known(),
  menu() {
    return [
      [0, 25, 50, 75, 100].map((v) => ({ label: t("widgets.actions.brightness.brightness2", { v }), icon: fluent(G.brightness), onSelect: () => changeBrightness(v) })),
      [{ label: t("widgets.actions.brightness.displaySettings"), icon: fluent(G.settings), onSelect: () => launch("ms-settings:display") }],
    ];
  },
  View({ ctx, preview }) {
    const demo = preview && !known();
    const size = ui.tile.control;
    const step = (delta: number) => () => !preview && stepBrightness(delta);
    const tip = () =>
      known()
        ? [t("widgets.actions.brightness.brightness3", { p0: actions.brightness }), actions.brightnessSource === "ddc" ? "Monitor (DDC/CI)" : t("widgets.actions.brightness.builtInDisplay")]
        : [t("widgets.actions.brightness.brightness")];
    return (
      <HoverTip id={`tip:${ctx.instanceId}:brightness`} tip={tip} disabled={preview}>
        <Tile icon={<Glyph code={G.brightness} />} value={known() || demo ? `${Math.round(demo ? 70 : actions.brightness)}%` : "—"} padding={{ left: 6, right: 6 }} gap={6}>
          <RoundButton size={size} onClick={step(-STEP)}>
            <Glyph code={G.minus} size={12} />
          </RoundButton>
          <Glyph code={G.brightness} size={15} />
          {known() || demo ? (
            <Percent value={demo ? 70 : actions.brightness} />
          ) : (
            <Text size={ui.tile.lines.primary} weight={600} color={ui.muted} style={{ ...numeric }}>
              —
            </Text>
          )}
          <RoundButton size={size} onClick={step(STEP)}>
            <Glyph code={G.plus} size={12} />
          </RoundButton>
        </Tile>
      </HoverTip>
    );
  },
});
