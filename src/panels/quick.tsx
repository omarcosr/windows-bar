import { Image, Row, Text, component, onMount } from "@tarve/core";
import { mixer, readMixerOnce } from "../services/audio-mixer";
import { Pressable, View } from "../menu/page-controls";
import { config, onConfigSaved } from "../config";
import { pickColor } from "../menu/color-picker";
import { hideTip, hoverTipAt } from "../menu/hover-tip";
import { closePanel, pageAct, panelLookNow, panelNodeRect, panelOnDock, panelPage, showPage, togglePanel, type PanelSpec } from "../menu/panel";
import { Divider, EmptyState, Glyph, IconButton, PanelButton, PanelSlider, SectionTitle, SmallTile, WideTile, corner, fade, space, textSize, tone } from "../menu/panel-kit";
import { systemScale } from "../native/shell-icon";
import { cursorPos } from "../native/win32";
import { actions, brightnessPoller, changeBrightness, micPoller, themePoller, toggleMicMute, toggleTheme } from "../services/actions-state";
import { powerPoller } from "../services/power-mode";
import { privacy, privacyPoller, type PrivacyUser } from "../services/privacy";
import { quiet, quietPoller, setDnd } from "../services/quiet";
import { devicesPoller, radios, radiosPoller, readNetworksOnce, readRadiosOnce, setBluetooth, setWifi } from "../services/radios";
import { dockCovered, onDockCoveredChange } from "../services/poller";
import { lock, openCast, openScreenSnip } from "../services/session";
import { changeVolume, status, statusPoller, toggleMute } from "../services/status";
import { endTrayPopup, tray, type TrayIcon } from "../services/taskbar-host";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { devicePx, numeric, ui } from "../theme";
import { volumeGlyph } from "../widgets/builtin/actions/shared";
import { flyoutIcon, hiddenTray, hoverFloatingIcon, leftClickTrayIcon, rightClickTrayIcon, trayIconLabel } from "../widgets/builtin/tray";
import { openPanelSettings, panelOfWidget, panelOptions, panelValues, sharedLook, visibleIds } from "./options";
import {
  backgroundIcons,
  balancedRows,
  batteryGlyph,
  footerRow,
  itemWorks,
  keyClickAnchor,
  mainPollers,
  networkTileKind,
  wifiGlyph,
  type FooterCell,
  type MainPoller,
  type QuickHardware,
  type QuickPage,
} from "./quick-logic";
import { Notice, Settled, afterClose, batteryState, entranceWaiter, forgetEntry, holdsNow, openSettings, powerLine, quick, quickOpened, quickOpening, quickRuntime, quickSubpage, sliderText } from "./quick-pages";

import { t } from "../i18n";

/**
 * The quick settings panel, opened by the network, volume and battery tiles: Wi-Fi, Bluetooth,
 * sound and power mode as wide tiles with their pages, brightness and volume, the quick actions,
 * the notification-area icons kept behind the tray's arrow, and the battery with lock, Settings and
 * the power menu, the way Windows 11's quick settings has them. Which of them it shows, in what
 * order and how, is the user's (panels/options.ts); an item this PC has no hardware for is left out.
 */

const WIDTH = 384;

// ---------- tiles ----------

function NetworkTile() {
  // The connection in use is what the tile shows: on a cable, that one, also with a Wi-Fi radio.
  if (status.network !== "ethernet" && networkTileKind(radios.wifi, radios.ready, status.network) === "wifi") {
    const on = radios.wifi ?? status.network === "wifi";
    const connected = on && status.network === "wifi";
    const line = !on ? t("panels.quick.off") : connected ? status.ssid || t("panels.quick.connected") : t("panels.quick.notConnected");
    return (
      <WideTile
        id="qs-wifi"
        glyph={connected ? wifiGlyph(status.signal) : 0xe701 /* Wifi */}
        title={t("panels.quick.wifi")}
        subtitle={line}
        on={on}
        onToggle={() => void setWifi(!on)}
        onMore={() => showPage("wifi")}
        moreLabel={t("panels.quick.wifiMore")}
      />
    );
  }
  const kind = status.network;
  return (
    <WideTile
      id="qs-wired"
      glyph={kind === "none" ? 0xf384 /* NetworkOffline */ : status.internet ? 0xe839 /* Ethernet */ : 0xeb55 /* EthernetError */}
      title={kind === "ethernet" ? t("panels.quick.ethernet") : t("panels.quick.network")}
      subtitle={kind === "none" ? t("panels.quick.notConnected") : status.internet ? t("panels.quick.connected") : t("panels.quick.noInternet")}
      lit={kind !== "none"}
      onToggle={() => showPage("wifi")}
    />
  );
}

function BluetoothTile() {
  const on = !!radios.bluetooth;
  const linked = radios.devices.filter((d) => d.connected);
  const line = !on ? t("panels.quick.off") : linked.length === 1 ? linked[0]!.name : linked.length ? t("panels.quick.devices", { count: linked.length }) : t("panels.quick.notConnected");
  return (
    <WideTile
      id="qs-bt"
      glyph={0xe702 /* Bluetooth */}
      title={t("panels.quick.bluetooth")}
      subtitle={line}
      on={on}
      onToggle={() => void setBluetooth(!on)}
      onMore={() => showPage("bluetooth")}
      moreLabel={t("panels.quick.bluetoothMore")}
    />
  );
}

function SoundTile() {
  const has = status.hasAudio;
  return (
    <WideTile
      id="qs-sound"
      glyph={volumeGlyph(status.volume, status.muted || !has)}
      title={t("panels.quick.sound")}
      subtitle={!has ? t("panels.quick.noOutput") : status.muted ? t("panels.quick.mutedDevice", { device: status.audioDevice || t("panels.quick.speakers") }) : status.audioDevice || t("panels.quick.speakers")}
      on={has && !status.muted}
      disabled={!has}
      onToggle={toggleMute}
      onMore={() => showPage("sound")}
      moreLabel={t("panels.quick.soundMore")}
    />
  );
}

function PowerTile() {
  return (
    <WideTile
      id="qs-power"
      glyph={0xec4a /* Speedometer */}
      title={t("panels.quick.powerMode")}
      subtitle={powerLine()}
      onToggle={() => showPage("power")}
    />
  );
}

function TileCell(props: { id: string }) {
  const tile = props.id === "network" ? <NetworkTile /> : props.id === "bluetooth" ? <BluetoothTile /> : props.id === "sound" ? <SoundTile /> : <PowerTile />;
  return <View style={{ flex: 1, minWidth: 0 }}>{tile}</View>;
}

/** The wide tiles two to a row (an odd one alone, full width), and what the radios could not do. */
function TilesBlock(props: { ids: readonly string[] }) {
  const error = radios.error && radios.error !== t("services.radios.location") ? radios.error : "";
  return (
    <>
      <View style={{ gap: space(8) }}>
        {balancedRows(props.ids, 2).map((row) => (
          <Row key={row.join()} style={{ gap: 8 }}>
            {row.map((id) => (
              <TileCell key={id} id={id} />
            ))}
          </Row>
        ))}
      </View>
      {error ? <Notice text={error} /> : null}
    </>
  );
}

function SlidersBlock(props: { ids: readonly string[] }) {
  const valueText = sliderText();
  return (
    <View style={{ gap: space(10) }}>
      {props.ids.map((id) =>
        id === "brightness" ? (
          <PanelSlider key={id} id="qs-brightness" label={t("panels.quick.brightness")} value={actions.brightness} glyph={0xe706 /* Brightness */} valueText={valueText} onChange={changeBrightness} />
        ) : (
          <PanelSlider key={id} id="qs-volume" label={t("panels.quick.volume")} value={status.volume} glyph={(v) => volumeGlyph(v, status.muted)} valueText={valueText} onChange={changeVolume} />
        ),
      )}
    </View>
  );
}

// ---------- quick actions ----------

/** A switch with `on`, else a button; the tiles of a row share its width, whichever are shown. */
function ActionTile(props: { id: string; glyph: number; label: string; on?: boolean; labels: boolean; act: () => void }) {
  return <SmallTile id={props.id} glyph={props.glyph} label={props.label} on={props.on} hideLabel={!props.labels} onToggle={props.act} style={{ flex: 1, minWidth: 0 }} />;
}

function ActionCell(props: { id: string; labels: boolean }) {
  const labels = props.labels;
  switch (props.id) {
    case "dnd":
      return <ActionTile id="qs-dnd" glyph={0xe7ed /* RingerSilent */} label={t("panels.quick.dnd")} on={!!quiet.dnd} labels={labels} act={() => void setDnd(!quiet.dnd)} />;
    case "darkMode":
      return <ActionTile id="qs-theme" glyph={0xe708 /* QuietHours */} label={t("panels.quick.darkMode")} on={!actions.lightTheme} labels={labels} act={toggleTheme} />;
    case "micMute":
      return <ActionTile id="qs-mic" glyph={actions.micMuted ? 0xec54 /* MicOff */ : 0xe720 /* Microphone */} label={t("panels.quick.micMute")} on={actions.micMuted} labels={labels} act={toggleMicMute} />;
    case "screenshot":
      return <ActionTile id="qs-snip" glyph={0xf7ed /* ScreenClip */} label={t("panels.quick.screenshot")} labels={labels} act={() => afterClose(openScreenSnip)} />;
    case "colorPicker":
      return <ActionTile id="qs-picker" glyph={0xef3c /* Eyedropper */} label={t("panels.quick.colorPicker")} labels={labels} act={() => afterClose(() => void pickColor())} />;
    default:
      return (
        <ActionTile
          id="qs-cast"
          glyph={0xec15 /* Cast */}
          label={t("panels.quick.cast")}
          labels={labels}
          act={() => {
            closePanel();
            openCast();
          }}
        />
      );
  }
}

/** The quick actions in the user's order, in rows of at most the columns chosen, as even as they go. */
function ActionsBlock(props: { ids: readonly string[] }) {
  const { columns, labels } = panelValues("quick");
  return (
    <View style={{ gap: space(labels ? 10 : 8) }}>
      {balancedRows(props.ids, columns).map((row) => (
        <Row key={row.join()} style={{ gap: 8 }}>
          {row.map((id) => (
            <ActionCell key={id} id={id} labels={labels} />
          ))}
        </Row>
      ))}
    </View>
  );
}

// ---------- in the background ----------

const CELL = 38;
/** Where the pointer last was in each icon's cell (logical px), to place its tip and its app's popup on screen. */
const pointerIn = new Map<string, { x: number; y: number }>();

/** An icon's box on screen (physical px), from the pointer's place on screen and in the cell. */
function cellOnScreen(key: string) {
  const at = cursorPos();
  const p = pointerIn.get(key) ?? { x: CELL / 2, y: CELL / 2 };
  const s = systemScale();
  return { x: Math.round(at.x - p.x * s), y: Math.round(at.y - p.y * s), width: Math.round(CELL * s), height: Math.round(CELL * s) };
}

function BackgroundIcon(props: { icon: TrayIcon }) {
  const icon = props.icon;
  const id = `qs-bg-${icon.key}`;
  const cell = () => cellOnScreen(icon.key);
  const size = devicePx(16);
  return (
    <Pressable
      id={id}
      aria-label={trayIconLabel(icon)}
      onClick={pageAct((e) => {
        // From the keyboard the icon is where its app's popup anchors, not the pointer.
        const keyAt = keyClickAnchor(e?.clickCount ?? 0, panelNodeRect(id));
        leftClickTrayIcon(icon, keyAt ? panelNodeRect(id) : cell(), keyAt);
      })}
      onContextMenu={() => rightClickTrayIcon(icon, cell())}
      onHover={(hovered) => hoverFloatingIcon(icon, hovered, cell, `tip:quick-bg:${icon.key}`)}
      // From the keyboard, its name above it, as the pointer's tip.
      onFocus={() => hoverTipAt(`tip:quick-bg:${icon.key}`, () => [trayIconLabel(icon)], true, () => panelNodeRect(id))}
      onBlur={() => hoverTipAt(`tip:quick-bg:${icon.key}`, () => [trayIconLabel(icon)], false, null)}
      onPointerMove={(p) => pointerIn.set(icon.key, p)}
      style={{
        width: CELL,
        height: CELL,
        radius: corner(10, CELL / 2),
        align: "center",
        justify: "center",
        cursor: "pointer",
        hover: { background: tone.hover() },
        active: { background: tone.press() },
        transition: { background: fade(130) },
      }}
    >
      <Image src={flyoutIcon(icon)} width={size} height={size} fit="contain" style={{ radius: 0 }} />
    </Pressable>
  );
}

function BackgroundBlock(props: { icons: readonly TrayIcon[] }) {
  return (
    <View style={{ gap: space(6) }}>
      <SectionTitle title={t("panels.quick.inTheBackground")} />
      <View style={{ direction: "row", wrap: true, gap: 2 }}>
        {props.icons.map((icon) => (
          <BackgroundIcon key={icon.key} icon={icon} />
        ))}
      </View>
    </View>
  );
}

// ---------- footer ----------

function BatteryButton() {
  const pct = Math.round(status.battery);
  const state = batteryState();
  return (
    <Pressable
      id="qs-battery"
      aria-label={t("panels.quick.batteryLabel", { pct, state })}
      onClick={pageAct(() => showPage("power"))}
      style={{
        direction: "row",
        align: "center",
        gap: space(8),
        height: 32,
        minWidth: 0,
        padding: { left: 8, right: 10 },
        radius: corner(10, 16),
        cursor: "pointer",
        hover: { background: tone.hover() },
        active: { background: tone.press() },
        transition: { background: fade(130) },
      }}
    >
      <Glyph code={batteryGlyph(pct, status.charging)} size={16} />
      <Text size={textSize(12.5)} weight={600} color={ui.text} style={numeric}>
        {`${pct}%`}
      </Text>
      <Text size={textSize(12)} color={ui.muted} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>
        {state}
      </Text>
    </Pressable>
  );
}

/** "Discord is using the microphone": what Windows' privacy indicator says; a click opens the device's privacy settings. */
function PrivacyLine(props: { device: "microphone" | "camera"; users: PrivacyUser[] }) {
  const names = [...new Set(props.users.map((user) => user.name))];
  const mic = props.device === "microphone";
  const say = (app: string) =>
    names.length > 1
      ? t(mic ? "panels.quick.micInUseMany" : "panels.quick.cameraInUseMany", { app, count: names.length - 1 })
      : t(mic ? "panels.quick.micInUse" : "panels.quick.cameraInUse", { app });
  const text = say(names[0]!);
  // A long name is cut, never the words around it, wherever the language puts the name.
  const [before = "", after = ""] = say("\u0000").split("\u0000");
  const words = (part: string) =>
    part ? (
      <Text size={textSize(12)} color={ui.muted} style={{ shrink: 0, whiteSpace: "pre" }}>
        {part}
      </Text>
    ) : null;
  return (
    <Pressable
      id={`qs-privacy-${props.device}`}
      aria-label={text}
      aria-description={t("panels.quick.privacyHint")}
      onClick={pageAct(() => openSettings(mic ? "ms-settings:privacy-microphone" : "ms-settings:privacy-webcam"))}
      style={{
        direction: "row",
        align: "center",
        gap: space(8),
        height: 28,
        minWidth: 0,
        padding: { left: 8, right: 10 },
        radius: corner(10, 14),
        cursor: "pointer",
        hover: { background: tone.hover() },
        active: { background: tone.press() },
        transition: { background: fade(130) },
      }}
    >
      <Glyph code={mic ? 0xe720 /* Microphone */ : 0xe722 /* Camera */} size={14} />
      <Row style={{ flex: 1, minWidth: 0, align: "center" }}>
        {words(before)}
        <Text size={textSize(12)} color={ui.muted} style={{ shrink: 1, minWidth: 0, whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis" }}>
          {names[0]}
        </Text>
        {words(after)}
      </Row>
    </Pressable>
  );
}

const customise = () => openPanelSettings("quick");

function FooterCellView(props: { cell: FooterCell }) {
  switch (props.cell) {
    case "battery":
      return (
        <Row style={{ flex: 1, minWidth: 0 }}>
          <BatteryButton />
        </Row>
      );
    case "lock":
      return <IconButton id="qs-lock" glyph={0xe72e /* Lock */} label={t("panels.quick.lock")} onClick={() => afterClose(lock)} />;
    case "settings":
      return <IconButton id="qs-settings" glyph={0xe713 /* Settings */} label={t("panels.quick.allSettings")} onClick={() => openSettings("ms-settings:")} />;
    case "power":
      return <IconButton id="qs-session" glyph={0xe7e8 /* PowerButton */} label={t("panels.quick.sessionTitle")} onClick={() => showPage("session")} />;
    default:
      return <IconButton id="qs-customise" glyph={0xe70f /* Edit */} label={t("panels.options.customise")} onClick={customise} />;
  }
}

/** The footer's row; the buttons keep to the right when there is no battery to take the room. */
function FooterRow(props: { cells: readonly FooterCell[] }) {
  return (
    <Row style={{ align: "center", gap: 2 }}>
      {props.cells.includes("battery") ? null : <View style={{ flex: 1 }} />}
      {props.cells.map((cell) => (
        <FooterCellView key={cell} cell={cell} />
      ))}
    </Row>
  );
}

/** The privacy line above the footer's row; a divider when blocks come before it. */
function FooterBlock(props: { cells: readonly FooterCell[]; privacy: boolean; divider: boolean }) {
  return (
    <View style={{ gap: space(8) }}>
      {props.divider ? <Divider /> : null}
      {props.privacy ? (
        <View>
          {privacy.microphone.length ? <PrivacyLine device="microphone" users={privacy.microphone} /> : null}
          {privacy.camera.length ? <PrivacyLine device="camera" users={privacy.camera} /> : null}
        </View>
      ) : null}
      <FooterRow cells={props.cells} />
    </View>
  );
}

// ---------- the first page ----------

/** What this PC has, as the services read it (see itemWorks); Bluetooth counts as there until the radios are read. */
export function quickHardware(): QuickHardware {
  const source = actions.brightnessSource;
  return {
    bluetooth: radios.ready ? radios.bluetooth !== null : true,
    brightness: source === null ? null : source === "panel" || source === "ddc",
    audio: status.hasAudio,
    microphone: actions.hasMic,
    dnd: quiet.checked ? quiet.canSetDnd && quiet.dnd !== null : null,
    battery: status.hasBattery,
  };
}

/** For the settings page: whether an item of Quick Settings cannot work on this PC (its service said so). */
export const quickUnavailable = (list: string, item: string) => itemWorks(list, item, quickHardware()) === false;

/** For the settings page: holds what tells which items this PC has, while it lists them. */
export const quickHardwarePoller = {
  acquire(): () => void {
    if (!quickRuntime.live) return () => {};
    const releases = [statusPoller, radiosPoller, brightnessPoller, micPoller, quietPoller].map((poller) => poller.acquire());
    return () => releases.forEach((release) => release());
  },
};

type Block = "tiles" | "sliders" | "actions" | "background" | "footer";

/**
 * The first page as the user set it: the items chosen in the blocks shown (what is polled), those
 * this PC has (what is drawn), and the blocks that have something to draw, in the user's order.
 */
function mainLayout() {
  const blocks = visibleIds("quick", "blocks");
  const chosen = <L extends "tiles" | "sliders" | "actions" | "footer">(list: L): string[] => (blocks.includes(list) ? visibleIds("quick", list) : []);
  const picked = { tiles: chosen("tiles"), sliders: chosen("sliders"), actions: chosen("actions"), footer: chosen("footer") };
  const hw = quickHardware();
  const working = (list: "tiles" | "sliders" | "actions") => picked[list].filter((item) => itemWorks(list, item, hw) === true);
  const tiles = working("tiles");
  const sliders = working("sliders");
  const actionIds = working("actions");
  const icons = blocks.includes("background") ? backgroundIcons(hiddenTray.icons, tray.icons) : [];
  const privacyShown = picked.footer.includes("privacy") && (privacy.microphone.length > 0 || privacy.camera.length > 0);
  const row = footerRow(picked.footer, hw.battery === true);
  const has: Record<Block, boolean> = { tiles: tiles.length > 0, sliders: sliders.length > 0, actions: actionIds.length > 0, background: icons.length > 0, footer: privacyShown || row.length > 1 };
  return { picked, drawn: blocks.filter((b) => has[b]), tiles, sliders, actions: actionIds, icons, privacyShown, row };
}

/** Everything the first page shows but its sliders (they draw themselves, and their values change at every step of a drag): see Settled. */
function mainSignature(layout: ReturnType<typeof mainLayout>) {
  return JSON.stringify([
    layout.drawn,
    layout.tiles,
    layout.actions,
    layout.row,
    status.network,
    status.internet,
    status.signal,
    status.ssid,
    status.hasAudio,
    status.audioDevice,
    volumeGlyph(status.volume, status.muted || !status.hasAudio),
    status.muted,
    status.battery,
    status.plugged,
    status.charging,
    status.batterySeconds,
    radios.wifi,
    radios.bluetooth,
    radios.ready,
    radios.error,
    radios.devices.filter((d) => d.connected).map((d) => d.name),
    actions.lightTheme,
    actions.micMuted,
    quiet.dnd,
    powerLine(),
    layout.icons.map((icon) => [icon.key, icon.image, icon.tip, flyoutIcon(icon) === icon.image]),
    layout.privacyShown ? [privacy.microphone.map((user) => user.name), privacy.camera.map((user) => user.name)] : null,
  ]);
}

const POLLERS: Record<Exclude<MainPoller, "privacy">, { acquire(): () => void }> = {
  status: statusPoller,
  radios: radiosPoller,
  devices: devicesPoller,
  brightness: brightnessPoller,
  theme: themePoller,
  quiet: quietPoller,
  power: powerPoller,
  mic: micPoller,
};

/** Holds `poller` while drawn. */
const Hold = component<{ poller: { acquire(): () => void } }>((props) => {
  holdsNow(props.poller);
  return () => null;
});

/** Holds the privacy line's reader while drawn; its process list (JS-thread work, in slices) waits for the entrance to settle. */
const PrivacyHold = component(() => {
  const afterEntrance = entranceWaiter();
  onMount(() => {
    if (!quickRuntime.live) return;
    let entered = () => {};
    const entrance = new Promise<void>((resolve) => (entered = resolve));
    const cancel = afterEntrance(entered);
    const release = privacyPoller.acquire(entrance);
    return () => {
      cancel();
      entered();
      release();
    };
  });
  return () => null;
});

/** The first page: the user's blocks in their order, the pollers of what they chose, and Customise always within reach. */
function MainPage(props: { look: string; sliders: string }) {
  const layout = mainLayout();
  const sig = props.look + mainSignature(layout);
  const block = (id: Block, first: boolean) => {
    switch (id) {
      case "tiles":
        return <TilesBlock ids={layout.tiles} />;
      case "sliders":
        return <SlidersBlock ids={layout.sliders} />;
      case "actions":
        return <ActionsBlock ids={layout.actions} />;
      case "background":
        return <BackgroundBlock icons={layout.icons} />;
      default:
        return <FooterBlock cells={layout.row} privacy={layout.privacyShown} divider={!first} />;
    }
  };
  const polls = mainPollers(layout.picked);
  return (
    <>
      {[...polls].map((p) => (p === "privacy" ? null : <Hold key={p} poller={POLLERS[p]} />))}
      {polls.has("privacy") ? <PrivacyHold /> : null}
      {layout.drawn.map((id, i) => (
        <Settled key={id} sig={`${id === "sliders" ? props.sliders : sig}|${i}`} draw={() => block(id, i === 0)} />
      ))}
      {layout.drawn.includes("footer") ? null : layout.drawn.length ? (
        <FooterRow cells={["customise"]} />
      ) : (
        <EmptyState
          glyph={0xe70f /* Edit */}
          title={t("panels.quick.emptyTitle")}
          text={t("panels.quick.emptyText")}
          action={<PanelButton id="qs-customise-empty" label={t("panels.options.customise")} glyph={0xe70f} onClick={customise} />}
        />
      )}
    </>
  );
}

export const quickPanel: PanelSpec = {
  id: "quick",
  width: WIDTH,
  acquire() {
    if (!quickRuntime.live) return () => {};
    quickOpening();
    // Each page holds the pollers of what it shows.
    return () => {
      forgetEntry();
      if (!panelOnDock()) return;
      hideTip();
      endTrayPopup();
    };
  },
  onOpened: quickOpened,
  View() {
    const page = panelPage();
    // The bar's material, Windows' accent colour and the user's options colour and shape every page.
    const look = `${config.material}|${taskbarPrefs.accent}|${JSON.stringify(panelOptions("quick"))}|${JSON.stringify(sharedLook())}|${JSON.stringify(panelLookNow())}|`;
    if (page === "main") {
      return <MainPage look={look} sliders={look + JSON.stringify([actions.brightnessSource, actions.brightness, status.hasAudio, status.volume, status.muted])} />;
    }
    return quickSubpage(page, look);
  },
};

/**
 * What decides which of the first page's items this PC has (quickHardware) and how they are drawn, by
 * the reader that tells it: each read once, held for that read only (it reads at once, or its answer
 * lands whether held or not; the radios let go after their answer or a failure). The others (theme,
 * devices, privacy) change no item's presence. `networks`: the Wi-Fi page's list, as the WLAN
 * service last saw it (no scan is asked for).
 */
const READ_ONCE: Partial<Record<MainPoller | "networks", () => void>> = {
  status: () => statusPoller.acquire()(),
  brightness: () => void (actions.brightnessSource === null && brightnessPoller.acquire()()),
  mic: () => micPoller.acquire()(),
  quiet: () => quietPoller.acquire()(),
  power: () => powerPoller.acquire()(),
  radios: readRadiosOnce,
  networks: readNetworksOnce,
};
const readOnce = new Set<MainPoller | "networks">();
/** What the Wi-Fi page shows (quick-pages.tsx WifiContent), which the network tile opens Quick Settings on. */
const WIFI_PAGE = ["status", "radios", "networks"] as const;

/**
 * From the bar's start, with `widgets()` on it, again each time the config is saved (a tile added,
 * its click or Quick Settings' items changed) and once the dock is uncovered (pollers rest while it
 * is covered): while one opens Quick Settings, what its first page shows is read once, for the sound
 * page its outputs and the apps playing when none was read yet, and for the Wi-Fi page what it shows
 * (the lists stay), so its first opening shows them from its first frame, as a reopening does.
 * Returns the function that stops following.
 */
export function prepareQuick(widgets: () => readonly { type: string; config: { click?: unknown } }[]): () => void {
  const sync = () => {
    if (!quickRuntime.live || dockCovered()) return;
    const opens = widgets().filter((w) => panelOfWidget(w.type) === "quick" && w.config.click !== "windows" && w.config.click !== "mute");
    if (!opens.length) return;
    const readers = new Set<MainPoller | "networks">(mainPollers(mainLayout().picked));
    if (opens.some((w) => w.type === "hardware-network")) for (const reader of WIFI_PAGE) readers.add(reader);
    for (const reader of readers) {
      if (readOnce.has(reader) || !READ_ONCE[reader]) continue;
      readOnce.add(reader);
      READ_ONCE[reader]!();
    }
    if (opens.some((w) => w.type === "actions-audio-output") && !mixer.ready && !mixer.outputs.length) readMixerOnce();
  };
  sync();
  const offs = [onConfigSaved(sync), onDockCoveredChange(sync)];
  return () => offs.forEach((off) => off());
}

/** A bar tile's click: the panel above dock node `anchor` (the tile's tip id), on `page`; closed when it is open from that tile. */
export function toggleQuick(anchor: string, page: QuickPage = "main") {
  if (quick.notice) quick.notice = "";
  togglePanel(quickPanel, anchor, { page });
}
