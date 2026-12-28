import { Column, Text } from "@tarve/core";
import { placeTrayOverDock } from "../../dock/state";
import { showInputSwitcher } from "../../native/input-switcher";
import { nextKeyboardLayout } from "../../native/status";
import { mainBar } from "../../runtime/bar";
import { foregroundApp, launch } from "../../services/windows";
import { languagePoller, refreshLanguage, status } from "../../services/status";
import { ui, risen } from "../../theme";
import { Tile } from "../ui";
import { defineWidget } from "../types";

import { t } from "../../i18n";
/**
 * Switches the app in front to the next input language: WM_INPUTLANGCHANGEREQUEST to its window
 * (native/status.ts nextKeyboardLayout). The indicator follows from HSHELL_LANGUAGE; the re-read is
 * for a change the shell does not announce.
 */
function switchLanguage() {
  if (nextKeyboardLayout(foregroundApp())) setTimeout(refreshLanguage, 250);
}

/**
 * Windows' input switcher panel, as the taskbar's language button opens it (native/input-switcher.ts).
 * Windows places it against the tray host's notification area, which only the main bar has: on the
 * others the click switches to the next language at once.
 */
function openInputSwitcher() {
  if (!mainBar) return switchLanguage();
  placeTrayOverDock();
  showInputSwitcher(switchLanguage);
}

/** The input language indicator ("POR / PTB2"); a click opens Windows' input switcher like the taskbar's. */
export default defineWidget({
  type: "tray-language",
  sideForm: "full",
  name: t("widgets.trayLanguage.keyboardLanguage"),
  description: t("widgets.trayLanguage.languageAndKeyboardLayout"),
  category: "system",
  defaultConfig: {},
  setup(ctx) {
    ctx.onDispose(languagePoller.acquire());
    return {};
  },
  menu() {
    return [
      [
        { label: t("widgets.trayLanguage.switchKeyboardLanguage"), icon: "chevron-right", onSelect: switchLanguage },
        { label: t("widgets.trayLanguage.languageSettings"), icon: "settings", onSelect: () => launch("ms-settings:regionlanguage") },
      ],
    ];
  },
  View({ ctx, preview }) {
    const tip = () => [status.languageName || status.language, status.layout ? t("widgets.trayLanguage.keyboard", { layout: status.layout }) : "", t("widgets.trayLanguage.toSwitchPressWindows")];
    return (
      <Tile onClick={openInputSwitcher} preview={preview} side="full" tip={{ id: `tip:${ctx.instanceId}`, lines: tip }}>
        <Column style={{ align: "center", gap: ui.tile.lines.gap, ...risen() }}>
          <Text size={ui.tile.lines.primary} weight={600} color={ui.text} style={{ lineHeight: ui.tile.lines.lineHeight }}>
            {status.language || "–"}
          </Text>
          <Text size={ui.tile.lines.secondary} color={ui.muted} style={{ lineHeight: ui.tile.lines.lineHeight }}>
            {status.layout}
          </Text>
        </Column>
      </Tile>
    );
  },
});
