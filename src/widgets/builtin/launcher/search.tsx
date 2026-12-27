import { Pressable, Text, View } from "@tarve/core";
import { hideTip, hoverTip } from "../../../menu/hover-tip";
import { fullForm } from "../../form";
import { openRunDialog, openStartMenu } from "../../../native/desktop";
import { launch } from "../../../services/windows";
import { ui } from "../../../theme";
import { HitReach, Tile, axisBox, dockButton, iconLook, pressLook } from "../../ui";
import { defineWidget } from "../../types";
import { MAGNIFIED, SEARCH_TYPE, dockIndex, dockMetrics, inDockGroup, magnifyStyles, searchLook, searchSlots } from "../../magnify";
import { Glyph, fluentGlyph } from "./shared";

import { t } from "../../../i18n";
/** Standalone widths, when the box is not next to Start or Apps. */
const TILE_WIDTH = { label: 112, normal: 150, wide: 220 };

/**
 * A search box like the taskbar's. The dock takes no keyboard focus and its menu has no text field,
 * so typing happens in Windows Search itself: a click opens Start (whose search starts as you
 * type), the same SC_TASKLIST command start.tsx sends for "Pesquisar".
 *
 * Placed right next to Start or Apps it joins their group, as the taskbar's Search sits between
 * Start and the app buttons; "Seguir o Windows" draws it as Taskbar settings > Search says.
 */
export default defineWidget({
  type: SEARCH_TYPE,
  name: t("widgets.launcher.search.search"),
  description: t("widgets.launcher.search.searchBoxThatOpens"),
  category: "apps",
  defaultConfig: { width: "system" },
  settings: [
    {
      kind: "choice",
      key: "width",
      label: t("widgets.launcher.search.appearance"),
      options: [
        { value: "system", label: t("widgets.launcher.search.followWindows") },
        { value: "icon", label: t("widgets.launcher.search.iconOnly") },
        { value: "label", label: t("widgets.launcher.search.iconAndLabel") },
        { value: "normal", label: t("widgets.launcher.search.box") },
        { value: "wide", label: t("widgets.launcher.search.wideBox") },
      ],
    },
  ],
  setup() {
    return {};
  },
  hidden({ ctx }) {
    return searchLook(ctx.config.width) === "hidden";
  },
  menu() {
    return [
      [
        { label: t("widgets.launcher.search.searchWindows"), icon: "search", onSelect: openStartMenu },
        { label: t("widgets.launcher.search.searchFiles"), icon: "folder", onSelect: () => launch("search-ms:") },
        { label: t("widgets.launcher.search.run"), icon: { fluent: fluentGlyph.run }, onSelect: openRunDialog },
      ],
      [{ label: t("widgets.launcher.search.taskbarSettings"), icon: "settings", onSelect: () => launch("ms-settings:taskbar") }],
    ];
  },
  View({ ctx, preview }) {
    const look = searchLook(ctx.config.width);
    const shown = look === "hidden" ? "icon" : look;
    const onClick = preview ? undefined : openStartMenu;
    const grouped = !preview && inDockGroup(ctx.instanceId);
    // The taskbar's search box and button are named "Search" and show it on hover.
    const tip = { id: `tip:${ctx.instanceId}`, lines: () => [t("widgets.launcher.search.search")] };

    if (grouped && shown === "icon") {
      // One app slot, magnified with the icons like the Start button.
      const magnify = magnifyStyles("dock", dockIndex(ctx.instanceId, 0), dockMetrics());
      const id = `search:${ctx.instanceId}`;
      const hover = fullForm() ? undefined : (on: boolean) => hoverTip(id, tip.lines, on);
      const click = () => {
        hideTip();
        openStartMenu();
      };
      return (
        <Pressable
          id={id}
          aria-label={tip.lines()[0]}
          {...dockButton}
          onClick={click}
          onHover={hover}
          style={{
            position: "relative",
            ...axisBox(ui.app.slot, ui.tile.height),
            // Square: a Pressable's radius also rounds the area it takes the pointer in.
            radius: 0,
            cursor: "pointer",
            shrink: 0,
            group: true,
            ...magnify.slot,
          }}
        >
          <HitReach height={ui.tile.height} onClick={click} onHover={hover} />
          <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, radius: 10, ...iconLook({ magnified: true }) }}>
            <View style={magnify.box}>
              <View style={magnify.icon}>
                <View style={{ ...MAGNIFIED, align: "center", justify: "center", ...pressLook() }}>
                  <Glyph code={fluentGlyph.search} size={Math.round((magnify.size * 18) / 32)} />
                </View>
              </View>
            </View>
          </View>
        </Pressable>
      );
    }

    if (grouped) {
      // A whole number of app slots, so the group's magnification keeps its spacing.
      const width = searchSlots(shown) * ui.app.slot;
      return (
        <View style={{ width, height: ui.tile.height, align: "center", justify: "center", shrink: 0 }}>
          <Tile width={width - 8} padding={{ left: 12, right: 12 }} gap={9} onClick={onClick} preview={preview} tip={tip} style={{ radius: ui.tile.height / 2 }}>
            <Glyph code={fluentGlyph.search} size={16} color={ui.muted} />
            <Text size={ui.tile.lines.primary} color={ui.muted} style={{ whiteSpace: "nowrap" }}>
              {t("widgets.launcher.search.search")}
            </Text>
          </Tile>
        </View>
      );
    }

    if (shown === "icon") {
      return (
        <Tile padding={{ left: 12, right: 12 }} onClick={onClick} preview={preview} tip={tip}>
          <Glyph code={fluentGlyph.search} size={18} />
        </Tile>
      );
    }
    return (
      <Tile width={TILE_WIDTH[shown]} padding={{ left: 12, right: 12 }} gap={9} onClick={onClick} preview={preview} tip={tip}>
        <Glyph code={fluentGlyph.search} size={16} color={ui.muted} />
        <Text size={ui.tile.lines.primary} color={ui.muted} style={{ whiteSpace: "nowrap" }}>
          {t("widgets.launcher.search.search")}
        </Text>
      </Tile>
    );
  },
});
