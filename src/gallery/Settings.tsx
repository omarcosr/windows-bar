import { asOnBar } from "../widgets/form";
import { Column, Image, Input, Pressable, Row, Select, Text, View, store, type Child } from "@tarve/core";
import { attentionPresets, config, defaultConfig, followsAppColor, glassBar, glassOwnPicture, glassPresets, lightBar, pearlBar, reservesSpace, saveConfig, waveMotion, type BarMaterial, type BlockHover, type DockConfig, type DockMode } from "../config";
import { languagePending, restartApp, t, UI_FONT } from "../i18n";
import { formatDate, formatTime } from "../native/locale-format";
import { readAutostart, setAutostart } from "../services/autostart";
import { turnInto } from "../glass/cover";
import { waveLive } from "../dock/wave-window";
import { iconFor } from "../services/icons";
import { dockVertical, taskbarPrefs } from "../services/taskbar-prefs";
import { barOpacity, barOpacityTop, readableBarOpacity } from "../menu/popup";
import { stillMotion } from "../motion";
import { APP_VERSION, checkNow, download, restartToUpdate, updater } from "../services/updater";
import { desktop, launch } from "../services/windows";
import { surfaceLook } from "../panels/options";
import { BAR_HEIGHT_MAX, BAR_HEIGHT_MIN, configuredHeight, heightFixedByEdge, takesMode, iconScaleFor, iconSizeRange, ui } from "../theme";
import { attentionColor, attentionLook, attentionMotion, parseHexColor } from "../widgets/builtin/apps/attention";
import { activePlate } from "../widgets/builtin/apps/plate";
import { MAGNIFIED, magnifyRowProps, magnifyStyles, maxExtra, spreading, type MagnifyMetrics } from "../widgets/magnify";
import { HoverGlow, HoverLight, SlidingPlate, glowColors, hoverEffects, iconHover, pressLook, windowsHighlight, windowsHoverPlate } from "../widgets/ui";
import { displays } from "./bars";
import { Button, Card, Choice, Pair, RangeSetting, Setting, SOFT, Swatches, ToggleSetting } from "./kit";
import { BarPicture, PICTURE_WIDTH } from "./pictures";

/** Sets one setting and saves. */
export function set<K extends keyof DockConfig>(key: K, value: DockConfig[K]) {
  config[key] = value;
  saveConfig();
}

/** Counts the "start with Windows" changes: only the last one asked sets the switch from what Windows ended with. */
let autostartAsked = 0;

/** Turns "start with Windows" on or off; the switch then shows what Windows has, also when it refused. */
function setStartWithWindows(on: boolean) {
  set("autostart", on);
  const asked = ++autostartAsked;
  void setAutostart(on)
    .catch((error) => console.error("[autostart]", error))
    .then(readAutostart)
    .then((real) => {
      if (asked === autostartAsked && config.autostart !== real) set("autostart", real);
    });
}

/** The material clicked, until the bar turns into it. */
let chosen: BarMaterial | undefined;

/** Another material starts from its own options. */
function setMaterial(material: BarMaterial) {
  if (material === (chosen ?? config.material)) return;
  chosen = material;
  void turnInto(() => {
    chosen = undefined;
    if (material !== "default" && material !== "pearl" && material !== "pearlDark") Object.assign(config, glassPresets[material]);
    set("material", material);
  });
}

/** The bar changes shape as a whole, as it does between materials. */
function setMode(mode: DockMode) {
  void turnInto(() => {
    if (mode !== config.mode) set("mode", mode);
  });
}

/** The icons of the first `count` apps on the bar. */
function appIcons(count: number, size: number) {
  return desktop.apps
    .map((a) => a.exe)
    .filter(Boolean)
    .slice(0, count)
    .map((exe) => ({ exe, icon: iconFor(exe, size) }));
}

function AppIcon(props: { icon: ReturnType<typeof iconFor>; size: number }) {
  if (!props.icon) return <View style={{ width: props.size, height: props.size, radius: 8, background: "#3a3a40" }} />;
  return <Image src={props.icon} width={props.size} height={props.size} fit="contain" style={{ radius: 0 }} />;
}

// ---------- appearance ----------

/** The first four apps' icons on a picture of the bar, 16 px and 6 apart (pictures.tsx raises its crest under the second one), and the bar's width for them. */
export function pictureIcons() {
  const icons = appIcons(4, 16);
  return {
    width: icons.length * 22 + 18,
    row: (
      <Row style={{ gap: 6 }}>
        {icons.map(({ exe, icon }) => (
          <AppIcon key={exe} icon={icon} size={16} />
        ))}
      </Row>
    ),
  };
}

/** An option shown as the bar would look with it. */
function PictureOption(props: { label: string; on: boolean; width: number; material: BarMaterial; full?: boolean; onClick: () => void }) {
  const icons = pictureIcons();
  const accent = taskbarPrefs.accent;
  return (
    <Pressable onClick={props.onClick} aria-label={props.label} style={{ flex: 1, basis: 0, minWidth: 0, gap: 7, cursor: "pointer", radius: 16, group: true }}>
      <View style={{ radius: 16, padding: 2, borderWidth: 2, borderColor: props.on ? accent : "rgba(255,255,255,0)", transition: { borderColor: { duration: 220, easing: "easeOut" } }, groupHover: props.on ? undefined : { borderColor: "rgba(255,255,255,0.25)" } }}>
        <BarPicture id={props.label} width={props.width} height={92} material={props.material} bar={{ width: icons.width, height: 26, bottom: props.full ? 0 : 9, radius: 9, full: props.full }}>
          {icons.row}
        </BarPicture>
      </View>
      <Text size={13} weight={props.on ? 600 : 400} color={props.on ? "#fff" : SOFT} style={{ padding: { left: 6 } }}>
        {props.label}
      </Text>
    </Pressable>
  );
}

const MODES: { value: DockMode; label: string }[] = [
  { value: "floating", label: t("settings.floating") },
  { value: "full", label: t("settings.fullBar") },
];
const MATERIALS: { value: BarMaterial; label: string }[] = [
  { value: "default", label: t("settings.materialDefault") },
  { value: "pearl", label: t("settings.materialPearl") },
  { value: "pearlDark", label: t("settings.materialPearlDark") },
  { value: "light", label: t("settings.materialLight") },
  { value: "crystal", label: t("settings.materialCrystal") },
  { value: "ice", label: t("settings.materialIce") },
  { value: "smoke", label: t("settings.materialSmoke") },
];

export function AppearancePage() {
  const floating = config.mode === "floating";
  const pearl = pearlBar();
  const glass = glassBar() && !pearl;
  // Glass with a picture of its own behind the bar has no background of the dock's to blur.
  const ownPicture = glassOwnPicture();
  // Only the wallpaper has anything for the glass to bend and frost: the app's colour is flat.
  const refracts = glass && reservesSpace() && config.glassWallpaper;
  // The plain bar over the strip in the app's colour does not blur (menu/popup.ts barBlurs).
  const overStrip = !glassBar() && floating && reservesSpace() && config.stripFollowsApp;
  const noBlur = !taskbarPrefs.transparency ? t("settings.acrylicNeedsTransparency") : overStrip ? t("settings.acrylicNotOverStrip") : undefined;
  // The full bar in the app's colour is that colour: it has no background of its own to fade.
  const painted = config.mode === "full" && followsAppColor() && !glassBar();
  const opacity = Math.round(barOpacity() * 100);
  const readable = readableBarOpacity();
  const fixedHeight = heightFixedByEdge();
  const icons = iconSizeRange();
  const side = dockVertical();
  return (
    <Column style={{ gap: 16 }}>
      <Row style={{ gap: 10 }}>
        {MODES.map((m) => (
          <PictureOption key={m.value} label={m.label} on={config.mode === m.value} width={400} material={config.material} full={m.value === "full"} onClick={() => setMode(m.value)} />
        ))}
      </Row>
      {[MATERIALS.slice(0, 4), MATERIALS.slice(4)].map((row, i) => (
        <Row key={i} style={{ gap: 10 }}>
          {row.map((m) => (
            <PictureOption key={m.value} label={m.label} on={config.material === m.value} width={250} material={m.value} full={!floating} onClick={() => setMaterial(m.value)} />
          ))}
          {row.length < 4 ? <View style={{ flex: 1, basis: 0 }} /> : null}
        </Row>
      ))}
      {/* Smoke and black pearl are dark by name, pearl white: no mode to choose. */}
      {!takesMode(config.material) ? null : <Card>
        <Setting label={t("settings.colorMode")} description={t("settings.colorModeDescription")}>
          <Choice
            value={config.colorMode}
            options={[
              { value: "system", label: t("settings.colorModeSystem") },
              { value: "light", label: t("settings.colorModeLight") },
              { value: "dark", label: t("settings.colorModeDark") },
            ]}
            onChange={(v) => set("colorMode", v)}
          />
        </Setting>
      </Card>}
      <Pair>
        <Card title={glass || pearl ? t("settings.glass") : t("settings.background")}>
          <RangeSetting label={t("settings.pearlClear")} when={pearl} value={config.pearlClear} min={0} max={100} step={5} unit="%" onChange={(v) => set("pearlClear", Math.round(v))} />
          <RangeSetting label={t("settings.pearlColour")} when={pearl} value={config.pearlColour} min={0} max={100} step={5} unit="%" onChange={(v) => set("pearlColour", Math.round(v))} />
          <ToggleSetting
            label={t("settings.glassWallpaper")}
            description={reservesSpace() ? t("settings.glassWallpaperDescription") : t("settings.glassNeedsReservedSpace")}
            when={glass}
            checked={config.glassWallpaper && reservesSpace()}
            disabled={!reservesSpace()}
            onChange={(v) => set("glassWallpaper", v)}
          />
          <RangeSetting label={t("settings.glassLight")} when={glass} value={config.glassLight} min={0} max={200} step={5} unit="%" onChange={(v) => set("glassLight", Math.round(v))} />
          <RangeSetting
            label={t("settings.glassFrost")}
            description={followsAppColor() ? t("settings.glassOverWallpaperOnly") : undefined}
            when={refracts}
            value={config.glassFrost}
            min={0}
            max={100}
            step={5}
            unit="%"
            onChange={(v) => set("glassFrost", Math.round(v))}
          />
          <RangeSetting label={t("settings.glassRefraction")} when={refracts} value={config.glassRefraction} min={0} max={40} step={1} unit=" px" onChange={(v) => set("glassRefraction", Math.round(v))} />
          <RangeSetting label={t("settings.glassDispersion")} when={refracts} value={config.glassDispersion} min={0} max={300} step={5} unit="%" onChange={(v) => set("glassDispersion", Math.round(v))} />
          <RangeSetting
            label={t("settings.opacity")}
            description={painted ? t("settings.opacityAppColour") : opacity < readable ? t("gallery.panels.opacityLow", { pct: readable }) : undefined}
            value={opacity}
            min={0}
            max={Math.round(barOpacityTop() * 100)}
            step={1}
            unit="%"
            disabled={painted}
            onChange={(v) => set("opacity", Math.round(v) / 100)}
          />
          <ToggleSetting
            label={t("settings.acrylic")}
            description={noBlur ?? t("settings.acrylicDescription")}
            when={!ownPicture}
            checked={config.acrylic !== false && !noBlur}
            disabled={!!noBlur}
            onChange={(v) => set("acrylic", v)}
          />
        </Card>
        <Card title={t("settings.measures")}>
          <ToggleSetting
            label={t("settings.sameAsWindowsTaskbar")}
            description={fixedHeight ? t("settings.heightFixedByEdge") : undefined}
            checked={!config.barHeight || fixedHeight}
            disabled={fixedHeight}
            onChange={(v) => set("barHeight", v ? 0 : configuredHeight())}
          />
          <RangeSetting label={t("settings.height")} when={!!config.barHeight && !fixedHeight} value={configuredHeight()} min={BAR_HEIGHT_MIN} max={BAR_HEIGHT_MAX} step={2} unit=" px" onChange={(v) => set("barHeight", Math.round(v / 2) * 2)} />
          <RangeSetting label={t("settings.corners")} when={floating} value={ui.dock.radius} min={0} max={32} step={1} unit=" px" onChange={(v) => set("cornerRadius", Math.round(v))} />
          {/* In the px it draws at: every step is another size. */}
          <RangeSetting label={t("settings.iconSize")} when={icons.min < icons.max} value={Math.round(ui.app.icon)} min={icons.min} max={icons.max} step={2} unit=" px" onChange={(v) => set("iconScale", iconScaleFor(v))} />
          <ToggleSetting label={t("settings.joinWidgets")} description={t(glassBar() ? "settings.widgetsWithoutGap" : "settings.widgetsSideBySide")} checked={config.joinWidgets === true} onChange={(v) => set("joinWidgets", v)} />
          {/* Joined widgets still keep it from the apps and the lines beside them. */}
          <RangeSetting label={t("settings.spaceBetweenWidgets")} value={ui.dock.gap} min={0} max={16} step={1} unit=" px" onChange={(v) => set("widgetGap", Math.round(v))} />
        </Card>
      </Pair>
      {lightBar() ? (
        <Card title={t("settings.lights")}>
          <ToggleSetting label={t("settings.appLight")} description={side ? t("settings.appLightSideDescription") : t("settings.appLightDescription")} checked={config.appLight} onChange={(v) => set("appLight", v)} />
          <ToggleSetting
            label={t("settings.songLight")}
            description={side ? t("settings.notOnSideBar") : t("settings.songLightDescription")}
            checked={config.songLight && !side}
            disabled={side}
            onChange={(v) => set("songLight", v)}
          />
          <ToggleSetting
            label={t("settings.pointerLight")}
            description={side ? t("settings.notOnSideBar") : t("settings.pointerLightDescription")}
            checked={config.pointerLight && !side}
            disabled={side}
            onChange={(v) => set("pointerLight", v)}
          />
          <RangeSetting
            label={t("settings.lightStrength")}
            when={config.appLight || (!side && (config.songLight || config.pointerLight))}
            value={config.lightStrength}
            min={20}
            max={200}
            step={5}
            unit="%"
            onChange={(v) => set("lightStrength", Math.round(v))}
          />
        </Card>
      ) : null}
    </Column>
  );
}

// ---------- position ----------

export function PositionPage() {
  const floating = config.mode === "floating";
  const full = config.mode === "full";
  const still = stillMotion();
  return (
    <Column style={{ gap: 16 }}>
      <Card title={t("settings.placeOnScreen")}>
        <Setting label={t("settings.alignment")}>
          <Choice
            value={config.align}
            options={[
              { value: "system", label: t("settings.asWindows") },
              { value: "center", label: t("settings.center") },
              { value: "left", label: t("settings.left") },
            ]}
            onChange={(v) => set("align", v)}
          />
        </Setting>
        <RangeSetting
          label={t("settings.distanceFromEdge")}
          description={heightFixedByEdge() ? t("settings.distanceThinsBar") : undefined}
          when={floating}
          value={config.bottomMargin}
          min={0}
          max={24}
          step={1}
          unit=" px"
          onChange={(v) => set("bottomMargin", Math.round(v))}
        />
        <ToggleSetting
          label={t("settings.reserveScreenSpace")}
          description={config.autoHide ? t("settings.autoHideReservesNothing") : t("settings.maximizedWindowsStopAbove")}
          checked={reservesSpace()}
          disabled={config.autoHide}
          onChange={(v) => set("reserveSpace", v)}
        />
        <ToggleSetting
          label={t("settings.spaceBackgroundFollowsScreen")}
          description={t("settings.paintsStripUnderDock")}
          when={floating && reservesSpace()}
          checked={config.stripFollowsApp}
          onChange={(v) => set("stripFollowsApp", v)}
        />
        <ToggleSetting
          label={t("settings.barBackgroundFollowsScreen")}
          description={t("settings.paintsFullBar")}
          when={full && reservesSpace() && !pearlBar()}
          checked={config.fullFollowsApp}
          onChange={(v) => set("fullFollowsApp", v)}
        />
        <ToggleSetting
          label={t("settings.colorChangeAnimation")}
          description={still ? t("settings.animationsOff") : t("settings.colorChangeDescription")}
          checked={config.colorTransition && !still}
          disabled={still}
          onChange={(v) => set("colorTransition", v)}
        />
        <ToggleSetting
          label={t("settings.hideWindowsTaskbar")}
          description={full ? t("settings.fullBarAlwaysHides") : undefined}
          checked={config.hideNativeTaskbar || full}
          disabled={full}
          onChange={(v) => set("hideNativeTaskbar", v)}
        />
        <Setting
          label={t("settings.barOnDisplays")}
          description={config.multiMonitor === "system" ? t("settings.barOnDisplaysAsWindows") : undefined}
          when={displays.count > 1 || config.multiMonitor !== "primary"}
        >
          <Choice
            value={config.multiMonitor}
            options={[
              { value: "primary", label: t("settings.mainDisplay") },
              { value: "system", label: t("settings.asWindows") },
              { value: "all", label: t("settings.allDisplays") },
            ]}
            onChange={(v) => set("multiMonitor", v)}
          />
        </Setting>
        {/* A floating dock that reserves no strip carries the button at its own end, not at the screen's corner. */}
        <ToggleSetting label={floating && !reservesSpace() ? t("settings.showDesktopAtEnd") : t("settings.showDesktopInBar")} checked={config.showDesktop} onChange={(v) => set("showDesktop", v)} />
      </Card>
      <Card title={t("settings.autoHide")}>
        <ToggleSetting label={t("settings.autoHideWhenUnused")} description={t("settings.autoHideDescription")} checked={config.autoHide} onChange={(v) => set("autoHide", v)} />
        <RangeSetting label={t("settings.autoHideShowDelay")} when={config.autoHide} value={config.autoHideShowDelay} min={0} max={1000} step={25} unit=" ms" onChange={(v) => set("autoHideShowDelay", Math.round(v))} />
        <RangeSetting label={t("settings.autoHideHideDelay")} when={config.autoHide} value={config.autoHideHideDelay} min={0} max={3000} step={50} unit=" ms" onChange={(v) => set("autoHideHideDelay", Math.round(v))} />
        <Setting label={t("settings.autoHideAnimation")} description={still ? t("settings.animationsOff") : undefined} when={config.autoHide}>
          <Choice
            value={config.autoHideAnimation}
            options={[
              { value: "slide", label: t("settings.autoHideSlide") },
              { value: "spring", label: t("settings.autoHideSpring") },
              { value: "fade", label: t("settings.autoHideFade") },
              { value: "none", label: t("settings.autoHideNone") },
            ]}
            onChange={(v) => set("autoHideAnimation", v)}
          />
        </Setting>
        <RangeSetting
          label={t("settings.autoHideDuration")}
          description={still ? t("settings.animationsOff") : undefined}
          when={config.autoHide && config.autoHideAnimation !== "none"}
          value={config.autoHideDuration}
          min={50}
          max={600}
          step={10}
          unit=" ms"
          disabled={still}
          onChange={(v) => set("autoHideDuration", Math.round(v))}
        />
      </Card>
    </Column>
  );
}

// ---------- icons and windows ----------

/** A large picture of the bar, to try a setting on. */
function Stage(props: { width: number; children: Child }) {
  return (
    <BarPicture id="stage" width={PICTURE_WIDTH} height={116} material={config.material} bar={{ width: props.width, height: 56, bottom: 30, radius: Math.min(ui.dock.radius, 28) }}>
      {props.children}
    </BarPicture>
  );
}

/** The icon in front on the preview's dock: a click changes it, as opening another app does. */
const stage = store({ front: 0 });

/** A small dock with the apps' own icons, wearing the current hover effect and movement. */
const HoverPreview = () => asOnBar(() => {
  const icons = appIcons(5, 32);
  const metrics: MagnifyMetrics = { slot: 46, icon: 32, height: 46, headroom: 14 };
  const row = magnifyRowProps("preview", () => ({ count: icons.length, slot: 46, inset: 0, anchor: 0.5 }));
  return (
    <Stage width={icons.length * 46 + 12 + maxExtra(icons.length, metrics)}>
      <Row {...row} style={{ position: "relative", align: "center" }}>
        {spreading() ? null : <SlidingPlate id="preview" selected={{ key: String(stage.front), at: stage.front }} slot={46} plate={44} height={46} look={activePlate(icons[stage.front]?.exe)} />}
        {icons.map(({ exe, icon }, index) => {
          const magnify = magnifyStyles("preview", index, metrics);
          return (
            <Pressable
              key={exe}
              onClick={() => (stage.front = index)}
              style={{ width: 46, height: 46, radius: 10, align: "center", justify: "center", cursor: "pointer", position: "relative", group: true, ...iconHover({ magnified: true, plate: true }), ...magnify.slot }}
            >
              {windowsHighlight() ? <View style={{ position: "absolute", top: 1, bottom: 1, left: 1, right: 1, radius: 8, ...windowsHoverPlate() }} /> : null}
              <View style={magnify.box}>
                {icon ? (
                  <View style={magnify.icon}>
                    <View style={{ ...MAGNIFIED, ...pressLook() }}>
                      <Image src={icon} width={32} height={32} fit="contain" style={MAGNIFIED} />
                    </View>
                  </View>
                ) : (
                  <View style={{ radius: 8, background: "#3a3a40", ...magnify.icon }} />
                )}
              </View>
            </Pressable>
          );
        })}
      </Row>
    </Stage>
  );
});

const BLOCK_HOVERS: { value: BlockHover; label: string }[] = [
  { value: "soft", label: t("settings.blockHoverSoft") },
  { value: "plate", label: t("settings.blockHoverPlate") },
  { value: "outline", label: t("settings.blockHoverOutline") },
  { value: "glow", label: t("settings.blockHoverGlow") },
  { value: "none", label: t("widgets.ui.none") },
];

/** Blocks of the bar to pass the pointer over. */
const BlockHoverPreview = () => asOnBar(() => {
  const block = (key: string, top: string, bottom: string) => (
    <Pressable key={key} style={{ position: "relative", group: true, height: 44, padding: { left: 14, right: 14 }, align: "center", justify: "center", radius: ui.tile.radius, cursor: "pointer" }}>
      {HoverGlow({ radius: ui.tile.radius })}
      {HoverLight({ radius: ui.tile.radius })}
      <Text size={13} weight={650} color={ui.text}>
        {top}
      </Text>
      <Text size={12} color={ui.muted}>
        {bottom}
      </Text>
    </Pressable>
  );
  const now = new Date();
  return (
    <Stage width={330}>
      <Row style={{ gap: 4, align: "center" }}>
        {block("lang", t("settings.previewInputLanguage"), t("settings.previewKeyboardLayout"))}
        {block("time", formatTime(now), formatDate(now))}
        {block("cpu", "CPU", "12%")}
      </Row>
    </Stage>
  );
});

/** The preview delays offered, in ms; 400 is the Windows taskbar's own hover time. */
const PREVIEW_DELAYS = [
  [0, "settings.previewInstant"],
  [200, "settings.previewFast"],
  [400, "settings.previewNormal"],
  [800, "settings.previewSlow"],
] as const;

/** The offered delay closest to `ms`, so a value saved by the old slider still selects one. */
function nearestPreviewDelay(ms: number): string {
  const value = Number(ms) || 0;
  return String(PREVIEW_DELAYS.reduce((best, [d]) => (Math.abs(d - value) < Math.abs(best - value) ? d : best), PREVIEW_DELAYS[0][0] as number));
}

export function IconsPage() {
  const hovers = config.hoverEffect !== "none";
  const still = stillMotion();
  const speedNote = still ? t("settings.animationsOff") : t("settings.lowerIsFaster0");
  // The bar's elastic motion, the panels' own (Panels page), the wave's own (Effects page) and auto-hide's spring all spring at it.
  const springs = config.motion === "elastic" || surfaceLook().motion === "elastic" || (waveLive() && waveMotion() === "elastic") || (config.autoHide && config.autoHideAnimation === "spring");
  return (
    <Column style={{ gap: 16 }}>
      <HoverPreview />
      <Card title={t("settings.motion")}>
        <Setting label={t("settings.motionStyle")} description={still ? t("settings.animationsOff") : t("settings.motionDescription")}>
          <Choice
            value={config.motion}
            options={[
              { value: "smooth", label: t("settings.motionSmooth") },
              { value: "elastic", label: t("settings.motionElastic") },
            ]}
            onChange={(v) => set("motion", v)}
          />
        </Setting>
        <RangeSetting
          label={t("settings.elasticity")}
          description={still ? t("settings.animationsOff") : undefined}
          when={springs}
          value={config.elasticity}
          min={0}
          max={100}
          step={5}
          unit="%"
          disabled={still}
          onChange={(v) => set("elasticity", Math.round(v))}
        />
      </Card>
      <Card title={t("settings.hoverEffect")}>
        <Setting label={t("settings.effect")}>
          <Choice value={config.hoverEffect} options={hoverEffects} onChange={(v) => set("hoverEffect", v)} />
        </Setting>
        <RangeSetting label={t("settings.intensity")} when={hovers} value={config.hoverIntensity} min={25} max={200} step={5} unit="%" onChange={(v) => set("hoverIntensity", Math.round(v))} />
        <RangeSetting
          label={t("settings.animationSpeed")}
          description={speedNote}
          when={hovers}
          value={config.hoverSpeed}
          min={0}
          max={500}
          step={10}
          unit=" ms"
          disabled={still}
          onChange={(v) => set("hoverSpeed", Math.round(v))}
        />
        <Setting label={t("settings.glowColor")} when={config.hoverEffect === "glow"}>
          <Swatches value={config.glowColor} colors={glowColors.map((g) => ({ ...g, color: g.color ?? taskbarPrefs.accent }))} onChange={(v) => set("glowColor", v)} />
        </Setting>
        <ToggleSetting label={t("settings.pressDownOnClick")} checked={config.pressEffect} onChange={(v) => set("pressEffect", v)} />
      </Card>
      <BlockHoverPreview />
      <Card title={t("settings.blockHover")}>
        <Setting label={t("settings.effect")} description={t("settings.blockHoverDescription")}>
          <Choice value={config.blockHover} options={BLOCK_HOVERS} onChange={(v) => set("blockHover", v)} />
        </Setting>
        <Setting label={t("settings.blockHoverColor")} when={config.blockHover !== "none"}>
          <Swatches
            value={config.blockHoverColor}
            colors={[{ value: "auto" as DockConfig["blockHoverColor"], label: t("settings.blockHoverAuto"), color: "linear-gradient(135deg, #ffffff, #8f97ad)" }, ...glowColors.map((g) => ({ ...g, color: g.color ?? taskbarPrefs.accent }))]}
            onChange={(v) => set("blockHoverColor", v)}
          />
        </Setting>
        <RangeSetting label={t("settings.intensity")} when={config.blockHover !== "none"} value={config.blockHoverIntensity} min={25} max={200} step={5} unit="%" onChange={(v) => set("blockHoverIntensity", Math.round(v))} />
        <RangeSetting label={t("settings.animationSpeed")} description={speedNote} when={config.blockHover !== "none"} value={config.blockHoverSpeed} min={0} max={500} step={10} unit=" ms" disabled={still} onChange={(v) => set("blockHoverSpeed", Math.round(v))} />
      </Card>
      <Pair>
        <Card title={t("settings.openApps")}>
          <ToggleSetting label={t("settings.openAppIndicator")} checked={config.runningIndicator} onChange={(v) => set("runningIndicator", v)} />
          <ToggleSetting label={t("settings.stackedIcons")} checked={config.stackedIcons} onChange={(v) => set("stackedIcons", v)} />
          <ToggleSetting
            label={t("settings.hideToolWindows")}
            description={t("settings.hideToolWindowsDescription")}
            checked={config.hideToolWindows}
            onChange={(v) => set("hideToolWindows", v)}
          />
          <Setting label={t("settings.clickOnAppWith")}>
            <Choice
              value={config.multiWindowClick}
              options={[
                { value: "list", label: t("settings.showWindows") },
                { value: "recent", label: t("settings.openLastOne") },
              ]}
              onChange={(v) => set("multiWindowClick", v)}
            />
          </Setting>
        </Card>
        <Card title={t("settings.previewAndMenus")}>
          <ToggleSetting label={t("settings.previewOnHover")} checked={config.hoverPreview} onChange={(v) => set("hoverPreview", v)} />
          <Setting label={t("settings.delayBeforePreviewOpens")} when={config.hoverPreview}>
            <Choice
              value={nearestPreviewDelay(config.previewDelay)}
              options={PREVIEW_DELAYS.map(([ms, key]) => ({ value: String(ms), label: t(key) }))}
              onChange={(v) => set("previewDelay", Number(v))}
            />
          </Setting>
          {/* Only smooth movement has a choice: elastic always springs, and the look's "none" (Panels page) never moves. */}
          <ToggleSetting
            label={t("settings.fadePopups")}
            description={still ? t("settings.animationsOff") : undefined}
            when={surfaceLook().motion === "smooth"}
            checked={config.fadePopups && !still}
            disabled={still}
            onChange={(v) => set("fadePopups", v)}
          />
        </Card>
      </Pair>
    </Column>
  );
}

// ---------- alerts ----------

/** Three apps on the bar, the middle one asking for attention in the current look. */
const AttentionPreview = () => asOnBar(() => {
  const icons = appIcons(3, ui.app.icon);
  const look = attentionLook();
  const height = ui.tile.height;
  const inset = (ui.app.slot - ui.app.plate) / 2;
  return (
    <Stage width={icons.length * ui.app.slot + 12}>
      {icons.map(({ exe, icon }, i) => {
        const asks = i === (icons.length > 1 ? 1 : 0);
        return (
          <View key={exe} style={{ position: "relative", width: ui.app.slot, height, align: "center", justify: "center" }}>
            {asks && look.plate ? <View style={{ position: "absolute", top: -ui.app.plateOut, left: inset, width: ui.app.plate, height: height + 2 * ui.app.plateOut, radius: 8, ...look.plate }} /> : null}
            <View style={asks ? attentionMotion(true) : undefined}>
              <AppIcon icon={icon} size={ui.app.icon} />
            </View>
            {asks ? (
              <View style={{ position: "absolute", bottom: 1 - ui.app.plateOut, left: 0, right: 0, align: "center" }}>
                <View style={{ width: look.pillLength, height: 3, radius: 1.5, background: look.pill }} />
              </View>
            ) : null}
          </View>
        );
      })}
    </Stage>
  );
});

/** The custom attention colours offered besides any hex; "accent" is Windows' accent colour. */
const ATTENTION_COLORS = [
  ["#ff99a4", "settings.attentionColorPink"],
  ["#f7630c", "settings.attentionColorOrange"],
  ["#e81123", "settings.attentionColorRed"],
  ["#fce100", "settings.attentionColorYellow"],
  ["accent", "settings.attentionColorAccent"],
] as const;

/** What is typed in the hex field while it is not a colour yet (the saved colour stays the last valid one). */
const attentionHex = store({ draft: undefined as string | undefined });

/** Another page, or the window again: the hex field shows the saved colour. */
export function clearAttentionDraft() {
  attentionHex.draft = undefined;
}

function AttentionColorPicker() {
  return (
    <Row style={{ gap: 10, align: "center" }}>
      <Swatches
        value={config.attentionColor}
        colors={ATTENTION_COLORS.map(([value, label]) => ({ value: value as string, label: t(label), color: value === "accent" ? taskbarPrefs.accent : value }))}
        onChange={(v) => {
          attentionHex.draft = undefined;
          set("attentionColor", v);
        }}
      />
      <Input
        aria-label={t("settings.attentionColorHex")}
        value={attentionHex.draft ?? attentionColor()}
        placeholder="#rrggbb"
        maxLength={7}
        onChange={(v) => {
          attentionHex.draft = v;
          const hex = parseHexColor(v);
          if (hex) set("attentionColor", hex);
        }}
        style={{ width: 84, height: 32 }}
      />
    </Row>
  );
}

export function AlertsPage() {
  const custom = config.attentionStyle === "custom";
  const plate = custom && config.attentionEffect !== "none";
  const still = stillMotion();
  return (
    <Column style={{ gap: 16 }}>
      <AttentionPreview />
      <Card title={t("settings.whenAnAppCalls")}>
        <Setting label={t("settings.style")}>
          <Choice
            value={config.attentionStyle}
            options={[
              { value: "windows", label: t("settings.asWindows") },
              { value: "orange", label: t("settings.attentionOrange") },
              { value: "custom", label: t("settings.attentionCustom") },
            ]}
            onChange={(v) => {
              // Personalizado starts from the look in use, so the user tweaks what they already see.
              if (v === "custom" && config.attentionStyle !== "custom") Object.assign(config, attentionPresets[config.attentionStyle]);
              attentionHex.draft = undefined;
              set("attentionStyle", v);
            }}
          />
        </Setting>
        <Setting label={t("settings.attentionColor")} when={custom}>
          <AttentionColorPicker />
        </Setting>
        <Setting label={t("settings.attentionEffect")} when={custom}>
          <Choice
            value={config.attentionEffect}
            options={[
              { value: "pulse", label: t("settings.attentionEffectPulse") },
              { value: "pulseThenLit", label: t("settings.attentionEffectPulseThenLit") },
              { value: "steady", label: t("settings.attentionEffectSteady") },
              { value: "none", label: t("settings.attentionEffectNone") },
            ]}
            onChange={(v) => set("attentionEffect", v)}
          />
        </Setting>
        <RangeSetting label={t("settings.attentionIntensity")} when={plate} value={config.attentionPlateIntensity} min={0} max={100} step={1} unit="%" onChange={(v) => set("attentionPlateIntensity", Math.round(v))} />
        <RangeSetting
          label={t("settings.attentionSpeed")}
          description={still ? t("settings.animationsOff") : t("settings.attentionSpeedDescription")}
          disabled={still}
          when={custom && (config.attentionEffect === "pulse" || config.attentionEffect === "pulseThenLit")}
          value={config.attentionSpeed}
          min={200}
          max={2000}
          step={20}
          unit=" ms"
          onChange={(v) => set("attentionSpeed", Math.round(v))}
        />
        <Setting label={t("settings.attentionBorder")} when={plate}>
          <Choice
            value={config.attentionBorder}
            options={[
              { value: "none", label: t("settings.attentionBorderNone") },
              { value: "thin", label: t("settings.attentionBorderThin") },
              { value: "thick", label: t("settings.attentionBorderThick") },
            ]}
            onChange={(v) => set("attentionBorder", v)}
          />
        </Setting>
        <Setting label={t("settings.attentionPillLength")} when={custom}>
          <Choice
            value={config.attentionPillLength}
            options={[
              { value: "standard", label: t("settings.attentionPillStandard") },
              { value: "long", label: t("settings.attentionPillLong") },
            ]}
            onChange={(v) => set("attentionPillLength", v)}
          />
        </Setting>
        <Setting label={t("settings.attentionMotion")} description={still ? t("settings.animationsOff") : undefined} when={custom}>
          <Choice
            value={config.attentionMotion}
            options={[
              { value: "none", label: t("settings.attentionMotionNone") },
              { value: "bounce", label: t("settings.attentionMotionBounce") },
              { value: "shake", label: t("settings.attentionMotionShake") },
            ]}
            onChange={(v) => set("attentionMotion", v)}
          />
        </Setting>
      </Card>
    </Column>
  );
}

// ---------- system ----------

/** Version, update state and the one action that fits it. */
function UpdateSetting() {
  const s = updater.status;
  const description =
    s === "unsupported"
      ? t("settings.automaticUpdatesWorkIn")
      : s === "checking"
        ? t("settings.checking")
        : s === "current"
          ? t("settings.youreOnLatestVersion")
          : s === "available"
            ? t("settings.versionAvailable", { version: updater.version })
            : s === "downloading"
              ? t("settings.downloadingVersion", { version: updater.version, p1: Math.round(updater.progress * 100) })
              : s === "ready"
                ? t("settings.versionReadyToInstall", { version: updater.version })
                : s === "error"
                  ? t("settings.couldntCheck", { error: updater.error })
                  : undefined;
  return (
    <Setting label={t("settings.version", { APP_VERSION })} description={description}>
      {s === "ready" ? (
        <Button label={t("settings.restartAndUpdate")} onClick={restartToUpdate} />
      ) : s === "available" ? (
        <Button label={t("settings.download")} onClick={() => void download()} />
      ) : s === "unsupported" || s === "downloading" || s === "checking" ? (
        <View />
      ) : (
        <Button label={t("settings.checkNow")} onClick={() => void checkNow()} />
      )}
    </Setting>
  );
}

export function SystemPage() {
  return (
    <Column style={{ gap: 16 }}>
      <Card>
        <UpdateSetting />
        <ToggleSetting
          label={t("settings.downloadUpdatesAutomatically")}
          description={t("settings.newVersionIsInstalled")}
          checked={config.autoUpdate}
          onChange={(v) => set("autoUpdate", v)}
        />
      </Card>
      <Card>
        <ToggleSetting
          label={t("settings.startWithWindows")}
          checked={config.autostart}
          onChange={setStartWithWindows}
        />
        <Setting label={t("settings.language")} description={languagePending() ? t("settings.interfaceLanguageAppliesAfter") : undefined}>
          <Row style={{ gap: 8, align: "center" }}>
            {languagePending() ? <Button label={t("settings.restartNow")} onClick={restartApp} /> : null}
            <Select
              id="language"
              value={config.language}
              options={[
                { value: "pt-BR", label: "Português" },
                { value: "en-US", label: "English" },
                { value: "ja-JP", label: "日本語" },
                { value: "zh-CN", label: "简体中文" },
                { value: "system", label: t("settings.asWindows") },
              ]}
              onValueChange={(v) => set("language", v as DockConfig["language"])}
              // Each language in its own script: a Windows font without 简 draws a box in its place.
              style={{ width: 180, fontFamily: `${UI_FONT}, Microsoft YaHei UI` }}
            />
          </Row>
        </Setting>
        <Setting label={t("settings.windowsTaskbarSettings")}>
          <Button label={t("settings.open")} onClick={() => launch("ms-settings:taskbar")} />
        </Setting>
      </Card>
      <Card>
        <Setting label={t("settings.restoreDefaults")} description={t("settings.resetsEveryOptionOn")}>
          <Button
            label={t("settings.restore")}
            danger
            onClick={() => {
              const { widgets: _widgets, secondaryWidgets: _secondaryWidgets, autostart: _autostart, version: _version, ...defaults } = defaultConfig();
              Object.assign(config, defaults);
              saveConfig();
            }}
          />
        </Setting>
      </Card>
    </Column>
  );
}
