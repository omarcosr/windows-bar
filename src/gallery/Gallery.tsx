import { setDarkCards, setFullForm } from "../widgets/form";
import { Column, Image, Pressable, Row, Scroll, Text, Theme, TitleBar, View, Window, darkTheme, store, type VNode } from "@tarve/core";
import appIcon from "../../assets/icon.png";
import { config } from "../config";
import { dockUi } from "../dock/state";
import { t } from "../i18n";
import { FluentGlyph } from "../menu/dock-menu";
import { POPUP_FONT } from "../menu/popup";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { numeric } from "../theme";
import { allWidgets } from "../widgets/registry";
import { Button, lit, SOFT, unlit } from "./kit";
import { PICTURE_WIDTH, deskTone, forgetDesktop, readDesktop } from "./pictures";
import { AlertsPage, AppearancePage, clearAttentionDraft, IconsPage, PositionPage, SystemPage } from "./Settings";
import { AddPage, PlacedPage, WidgetSearch, clearShelf } from "./Widgets";

export { PREVIEW_PREFIX } from "./Widgets";
export const GALLERY_TITLE = "WindowsBar Widgets";

export type GalleryPage = "appearance" | "position" | "icons" | "alerts" | "system" | "placed" | "add";

const gallery = store({ page: "placed" as GalleryPage });

const PAGES: Record<GalleryPage, { title: string; glyph: number; View: () => VNode; count?: () => number; end?: () => VNode }> = {
  appearance: { title: t("settings.appearance"), glyph: 0xe790, View: AppearancePage },
  position: { title: t("settings.position"), glyph: 0xe7f4, View: PositionPage },
  icons: { title: t("settings.iconsAndWindows"), glyph: 0xe8a7, View: IconsPage },
  alerts: { title: t("settings.alerts"), glyph: 0xea8f, View: AlertsPage },
  system: { title: t("settings.system"), glyph: 0xe713, View: SystemPage },
  placed: {
    title: t("gallery.onTheBar"),
    glyph: 0xe8fd,
    View: PlacedPage,
    count: () => config.widgets.length,
    end: () => <Button label={t("gallery.addWidget")} primary={taskbarPrefs.accent} onClick={() => setGalleryPage("add")} />,
  },
  add: { title: t("gallery.add"), glyph: 0xe710, View: AddPage, count: () => allWidgets().length, end: () => <WidgetSearch /> },
};
const BAR_PAGES: GalleryPage[] = ["appearance", "position", "icons", "alerts", "system"];
const WIDGET_PAGES: GalleryPage[] = ["placed", "add"];

/** Which page the gallery window shows (main.tsx opens it on one or the other). */
export function setGalleryPage(page: GalleryPage) {
  gallery.page = page;
  clearAttentionDraft();
  // The dock shows its edit controls beside the widgets' pages, not over a bar being set up.
  dockUi.editing = WIDGET_PAGES.includes(page);
}

/** The window is about to open: its pictures and colour are the wallpaper's of now. */
export function prepareGallery() {
  clearShelf();
  void readDesktop().catch((error) => console.error("[gallery]", error));
}

/** The window closed. */
export function releaseGallery() {
  forgetDesktop();
}

function NavItem(props: { page: GalleryPage }) {
  const { title, glyph, count } = PAGES[props.page];
  const on = gallery.page === props.page;
  return (
    <Pressable
      onClick={() => setGalleryPage(props.page)}
      style={{ direction: "row", align: "center", gap: 12, height: 36, padding: { left: 10, right: 10 }, radius: 9, cursor: "pointer", ...(on ? lit : { ...unlit, hover: { background: "rgba(255,255,255,0.05)" } }) }}
    >
      <FluentGlyph code={glyph} size={16} color={on ? "#fff" : "rgba(255,255,255,0.8)"} />
      <Text size={13} weight={on ? 600 : 400} color={on ? "#fff" : "rgba(255,255,255,0.8)"} style={{ flex: 1 }}>
        {title}
      </Text>
      {count ? (
        <Text size={12} color={SOFT} style={numeric}>
          {String(count())}
        </Text>
      ) : null}
    </Pressable>
  );
}

function NavGroup(props: { title: string; pages: GalleryPage[] }) {
  return (
    <Column style={{ gap: 2 }}>
      <Text size={12} color={SOFT} style={{ padding: { left: 11, top: 12, bottom: 5 } }}>
        {props.title}
      </Text>
      {props.pages.map((page) => (
        <NavItem key={page} page={page} />
      ))}
    </Column>
  );
}

export function GalleryView() {
  setDarkCards(true);
  // The previews are drawn in full, whatever form the dock gives its widgets (see widgets/form.ts).
  setFullForm(true);
  const page = PAGES[gallery.page];
  const End = page.end;
  return (
    <Window
      title={GALLERY_TITLE}
      width={1040}
      height={770}
      minWidth={900}
      minHeight={520}
      theme={themeOf(taskbarPrefs.accent)}
      // Opaque, not Mica: the material's light/dark follows DWM's immersive dark mode, which winit resets to the
      // system theme on a theme broadcast, so on a light Windows the dark panels turned grey over light Mica.
      style={{ fontFamily: POPUP_FONT, background: `linear-gradient(180deg, ${deskTone(0.13, 14)}, ${deskTone(0.055, 14)} 45%, ${deskTone(0.03, 13)})` }}
    >
      {/* Tarve's own title bar: native drag, snap and resize, drawn in the app's style. */}
      <TitleBar
        height={44}
        title="WindowsBar"
        leading={<Image src={appIcon} width={20} height={20} fit="contain" style={{ radius: 0, margin: { left: 16, right: 4 } }} />}
        style={{ background: "rgba(0,0,0,0)", borderWidth: 0 }}
        buttonStyle={{ hover: { background: "rgba(255,255,255,0.08)" } }}
      />
      <Row style={{ flex: 1, minHeight: 0, align: "stretch" }}>
        <Column style={{ width: 208, shrink: 0, padding: { left: 12, right: 12 } }}>
          <NavGroup title={t("gallery.bar")} pages={BAR_PAGES} />
          <NavGroup title={t("gallery.widgets")} pages={WIDGET_PAGES} />
        </Column>
        <Scroll key={gallery.page} style={{ flex: 1, minHeight: 0, alignSelf: "stretch" }}>
          <Row style={{ justify: "center" }}>
            <Column style={{ flex: 1, minWidth: 0, maxWidth: PICTURE_WIDTH + 48, padding: { left: 20, right: 28, top: 8, bottom: 32 }, gap: 16 }}>
              <Row style={{ align: "center", gap: 16, minHeight: 36, shrink: 0 }}>
                <Text size={24} weight={600} color="#fff" style={{ flex: 1 }}>
                  {page.title}
                </Text>
                {End ? <End /> : null}
              </Row>
              <page.View />
            </Column>
          </Row>
        </Scroll>
      </Row>
    </Window>
  );
}

const themes = new Map<string, ReturnType<typeof Theme.create>>();
/** Dark, with Windows' accent colour on what is switched on; the wells let the window's colour through. The border is opaque: DWM draws it around the window, where a translucent white came out white. */
function themeOf(accent: string) {
  let theme = themes.get(accent);
  if (!theme) {
    theme = Theme.create(darkTheme, { colors: { primary: accent, primaryForeground: "#ffffff", border: "#3b404c", input: "#00000042", card: "#22242c" } });
    themes.set(accent, theme);
  }
  return theme;
}
