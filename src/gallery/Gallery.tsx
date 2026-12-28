import { setDarkCards, setFullForm } from "../widgets/form";
import { Column, Image, Pressable, Row, Scroll, Text, Theme, TitleBar, View, component, darkTheme, onCleanup, onMount, rerender, store, type AppHandle, type VNode } from "@tarve/core";
import { Window } from "../window";
import { appIcon } from "../app-icon";
import { dockUi } from "../dock/state";
import { t } from "../i18n";
import { FluentGlyph } from "../menu/dock-menu";
import { POPUP_FONT } from "../menu/popup";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { numeric, setSeeThrough } from "../theme";
import { isPanelId, type PanelId } from "../panels/options";
import { mainBar } from "../runtime/bar";
import { letMainToFront, tellMain } from "../runtime/bar-channel";
import { allWidgets } from "../widgets/registry";
import { editWidgetSettings } from "../widgets/settings";
import { Button, lit, SOFT, unlit } from "./kit";
import { PICTURE_WIDTH, deskTone, forgetDesktop, readDesktop } from "./pictures";
import { AlertsPage, AppearancePage, clearAttentionDraft, IconsPage, PositionPage, SystemPage } from "./Settings";
import { EffectsPage, EffectsReset } from "./Effects";
import { PanelsPage, PanelsPreview, PanelsReset, seePanelPreview, showPanelOptions } from "./Panels";
import { AddPage, ListSwitch, PlacedPage, WidgetSearch, catchUpPreviews, clearShelf, seeGalleryBy, shelfScroll } from "./Widgets";
import { followDisplays, followEditing, shownList, widgetsOf } from "./bars";
import { onShellEvent } from "../native/shell-events";
import { windowUnseen, type HWND } from "../native/win32";

export { PREVIEW_PREFIX } from "./Widgets";
export const GALLERY_TITLE = "WindowsBar Widgets";
/** The node id of the scroll area the page shown lies in: each page's its own, as a page starts at its top. */
export const pageScrollId = () => `gallery-scroll:${gallery.page}`;

export type GalleryPage = "appearance" | "effects" | "position" | "icons" | "alerts" | "panels" | "system" | "placed" | "add";

/** `held`: the page waits unseen until it has scrolled where it was opened at (releasePage). `height`: its scroll area's. */
const gallery = store({ page: "placed" as GalleryPage, held: false, height: 0 });

/** `scroll`: the page follows its scroll area (the rows of widgets in view). `aside`: a column of its own right of the scroll area, still as the page scrolls. */
const PAGES: Record<GalleryPage, { title: string; glyph: number; View: () => VNode; count?: () => number; end?: () => VNode; scroll?: typeof shelfScroll; aside?: () => VNode }> = {
  appearance: { title: t("settings.appearance"), glyph: 0xe790, View: AppearancePage },
  effects: { title: t("effects.title"), glyph: 0xe794, View: EffectsPage, end: () => <EffectsReset /> },
  position: { title: t("settings.position"), glyph: 0xe7f4, View: PositionPage },
  icons: { title: t("settings.iconsAndWindows"), glyph: 0xe8a7, View: IconsPage },
  alerts: { title: t("settings.alerts"), glyph: 0xea8f, View: AlertsPage },
  panels: { title: t("gallery.panels.title"), glyph: 0xe8a9, View: PanelsPage, end: () => <PanelsReset />, aside: PanelsPreview },
  system: { title: t("settings.system"), glyph: 0xe713, View: SystemPage },
  placed: {
    title: t("gallery.onTheBar"),
    glyph: 0xe8fd,
    View: PlacedPage,
    count: () => widgetsOf(shownList()).length,
    end: () => (
      <>
        <ListSwitch />
        <Button label={t("gallery.addWidget")} primary={taskbarPrefs.accent} onClick={() => setGalleryPage("add")} />
      </>
    ),
  },
  add: {
    title: t("gallery.add"),
    glyph: 0xe710,
    View: AddPage,
    count: () => allWidgets().length,
    end: () => (
      <>
        <ListSwitch />
        <WidgetSearch />
      </>
    ),
    scroll: shelfScroll,
  },
};
const BAR_PAGES: GalleryPage[] = ["appearance", "effects", "position", "icons", "alerts", "panels", "system"];
const WIDGET_PAGES: GalleryPage[] = ["placed", "add"];

/** The page whose scroll area is on screen, while it is. */
let onScreen: GalleryPage | null = null;
const OnScreen = component((props: { page: GalleryPage }) => {
  onMount(() => {
    onScreen = props.page;
    return () => {
      if (onScreen === props.page) onScreen = null;
    };
  });
  return () => null;
});

/**
 * Which page the gallery window shows (main.tsx opens it on one or the other). `held`: the page
 * scrolls somewhere of its own as it comes (Panels' showPanelOptions): a new one waits unseen until
 * releasePage, so it never shows at its top first; one already on screen just scrolls.
 */
export function setGalleryPage(page: GalleryPage, held = false) {
  gallery.held = held && onScreen !== page;
  gallery.page = page;
  followEditing();
  clearAttentionDraft();
  // The dock shows its edit controls beside the widgets' pages, not over a bar being set up.
  dockUi.editing = WIDGET_PAGES.includes(page);
}

/** The page held by setGalleryPage has scrolled where it was opened at: it shows. */
export function releasePage() {
  gallery.held = false;
}

/** Where the settings window opens: on a page, at a placed widget's options or at a panel's (on the Panels page). */
export interface GalleryTarget {
  page: GalleryPage;
  widget?: string;
  panel?: PanelId;
}

/** The target a bar asked for (runtime/bar.ts "settings"): a page or panel that is none of the window's reads as none. */
export function galleryTarget(asked: { page?: string; widget?: string; panel?: string }): GalleryTarget {
  return {
    page: asked.page && Object.hasOwn(PAGES, asked.page) ? (asked.page as GalleryPage) : "placed",
    widget: typeof asked.widget === "string" ? asked.widget : undefined,
    panel: typeof asked.panel === "string" && isPanelId(asked.panel) ? asked.panel : undefined,
  };
}

let openWindow = () => {};

/** main.tsx hands over how the settings window opens, or comes to the front. */
export function setGalleryWindow(open: () => void) {
  openWindow = open;
}

/**
 * Opens the settings window at `target`, from any bar. Only the main bar's process has the window and
 * its state: another bar asks it. There the state is set before the window opens, so its first frame
 * is already there.
 */
export function openGalleryAt(target: GalleryTarget) {
  if (!mainBar) {
    // In front as this bar's click would have brought it.
    letMainToFront();
    tellMain({ type: "settings", ...target });
    return;
  }
  if (target.widget) editWidgetSettings(target.widget);
  if (target.panel) showPanelOptions(target.panel);
  else setGalleryPage(target.page);
  openWindow();
}

/** The height of the scroll area a page lies in, logical px; read in a view, the view follows it. */
export const pageHeight = () => gallery.height;

/** For a harness: whether the page waits unseen. */
export const pageHeld = () => gallery.held;

/** The window is opening: its page comes a turn after the rest of it (PageBody). */
let opening = false;

/** The window is about to open: its pictures and colour are the wallpaper's of now. */
export function prepareGallery() {
  clearShelf();
  opening = true;
  void readDesktop().catch((error) => console.error("[gallery]", error));
}

/** The page and its aside; as the window opens, a turn after the window: the two in one first render held the JS thread ~20 ms. */
const PageBody = component((props: { View: () => VNode }) => {
  let shown = !opening;
  if (!shown) {
    // After this render: the aside's body, in it too, waits as well.
    queueMicrotask(() => (opening = false));
    const again = rerender();
    const timer = setTimeout(() => {
      shown = true;
      again();
    }, 0);
    onCleanup(() => clearTimeout(timer));
  }
  return ({ View }) => (shown ? <View /> : null);
});

/**
 * Lets the previews (their clocks, Widgets.tsx) ask whether the window can be seen as each wake comes
 * due; as the window changes and others come to the front, move or change state, those that missed
 * one catch up at once, and the Panels page's preview rests its panel while the window cannot be
 * seen. Follows the displays connected too (bars.ts). Returns the stop.
 */
export function followGallerySight(window: AppHandle): () => void {
  const seen = () => {
    const hwnd = Number(window.nativeHandle() ?? 0);
    return !hwnd || !windowUnseen(hwnd as HWND);
  };
  seeGalleryBy(seen);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    timer = undefined;
    seePanelPreview(seen());
    catchUpPreviews();
  };
  // A drag reports every move: one look per burst.
  const soon = () => void (timer ??= setTimeout(look, 50));
  const offWindow = window.onWindowChange(soon);
  const offShell = onShellEvent((event) => {
    if (event.type === "foreground" || event.type === "windowState" || event.type === "moved") soon();
  });
  const offDisplays = followDisplays(window);
  return () => {
    clearTimeout(timer);
    offWindow();
    offShell();
    offDisplays();
    seeGalleryBy(() => true);
    seePanelPreview(true);
  };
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
  setSeeThrough(null);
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
        {/* A page and its aside side by side in the middle of the room: on a wide window, no gap between the two. */}
        <Row style={{ flex: 1, minWidth: 0, align: "stretch", justify: "center" }}>
          <Scroll
            key={gallery.page}
            id={pageScrollId()}
            ref={page.scroll?.ref}
            onScroll={page.scroll?.onScroll}
            onSize={(e) => {
              if (gallery.height !== e.borderBox.height) gallery.height = e.borderBox.height;
              page.scroll?.onSize(e);
            }}
            style={{ flex: 1, minHeight: 0, alignSelf: "stretch", ...(page.aside ? { maxWidth: PICTURE_WIDTH + 48 } : {}), opacity: gallery.held ? 0 : 1 }}>
            <OnScreen page={gallery.page} />
            <Row style={{ justify: "center" }}>
              <Column style={{ flex: 1, minWidth: 0, maxWidth: PICTURE_WIDTH + 48, padding: { left: 20, right: 28, top: 8, bottom: 32 }, gap: 16 }}>
                <Row style={{ align: "center", gap: 16, minHeight: 36, shrink: 0 }}>
                  <Text size={24} weight={600} color="#fff" style={{ flex: 1 }}>
                    {page.title}
                  </Text>
                  {End ? <End /> : null}
                </Row>
                <PageBody View={page.View} />
              </Column>
            </Row>
          </Scroll>
          {page.aside ? <PageBody View={page.aside} /> : null}
        </Row>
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
