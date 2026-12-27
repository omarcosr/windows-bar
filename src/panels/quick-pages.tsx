import { Image, Row, Text, component, memo, onMount, store, type Child } from "@tarve/core";
import { Input, View } from "../menu/page-controls";
import { backPage, closePanel, panelPage, panelProxy, panelState, showPage } from "../menu/panel";
import { Card, EmptyState, Glyph, IconButton, Meter, PanelButton, PanelHeader, PanelSlider, RowItem, SectionTitle, Segmented, Switch, accent, corner, loadColor, motion, space, textSize, tone } from "../menu/panel-kit";
import type { BluetoothDevice, WifiNetwork } from "../native/radios";
import { mixer, mixerPoller, selectOutput, setSessionMuted, setSessionVolume, type MixerSession } from "../services/audio-mixer";
import { iconFor } from "../services/icons";
import { power, powerPoller, setPowerMode, setPowerPlan, type PowerMode } from "../services/power-mode";
import { connectDevice, devicesPoller, disconnectDevice, forgetNetwork, joinNetwork, leaveNetwork, networksPoller, radios, radiosPoller, setBluetooth, setWifi } from "../services/radios";
import { restart, shutDown, signOut, sleep } from "../services/session";
import { changeVolume, status, statusPoller } from "../services/status";
import { launch } from "../services/windows";
import { devicePx, legible, MARK_CONTRAST, numeric, ui, veil } from "../theme";
import { volumeGlyph } from "../widgets/builtin/actions/shared";
import {
  deviceButton,
  deviceFailureText,
  devicePageError,
  joinStep,
  mixerMove,
  networkActions,
  networkTileKind,
  passwordFits,
  powerName,
  sendsKey,
  sortDevices,
  sortNetworks,
  timeLeft,
  wifiGlyph,
  type DeviceBusy,
  type DeviceFailure,
} from "./quick-logic";

import { t } from "../i18n";
import { formatDuration } from "../native/locale-format";
import { panelValues } from "./options";

/** A slider's value text, unless the user hid the values (sliderValues). */
export const sliderText = () => (panelValues("quick").sliderValues ? (v: number) => `${v}` : undefined);

/**
 * The quick settings panel's pages past the first (quick.tsx draws the first): Wi-Fi, Bluetooth,
 * sound, power, and Start's power menu with its confirmations. A page holds the pollers of what it
 * shows while it is drawn (holdsNow); the scans and lists (networks, devices, mixer) start once its
 * entrance is over (holds).
 */

const ellipsis = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 } as const;

/** What the pages remember while the panel is open (the window renders on store changes only), each surface its own (menu/panel.tsx panelState). */
const quickNow = panelState(() =>
  store({
    /** The network picked on the Wi-Fi page: its actions show under it. */
    picked: "",
    /** Its password is asked for (a new secured network, or Windows refused the saved one). */
    asking: false,
    /** Something is typed in the password field. */
    typed: false,
    /** The password typed is one Windows can take (passwordFits). */
    passwordOk: false,
    showPassword: false,
    /** The network the forget page is about. */
    forgetting: "",
    /** The Bluetooth device being connected or disconnected, and which was clicked. */
    busyDevice: null as DeviceBusy,
    /** The device whose last request failed, with the text its row shows. */
    deviceFailure: null as DeviceFailure,
    /** The power mode asked for, shown until Windows answers. */
    modeAsked: null as PowerMode | null,
    /** What the last action on a page could not do; "" when nothing failed. */
    notice: "",
    /** The Wi-Fi page's poller runs (until then an empty list means not read yet). */
    listening: false,
    /** The panel's entrance settled (see quickOpened). */
    entered: false,
  }),
);
export const quick = panelProxy(quickNow);

/**
 * Each surface's opening: the password being typed (never in a store: nothing renders it but its
 * field; dropped once refused, joined or left), whether the entrance settled (quickPanel.onOpened)
 * since it opened, and what waits for that.
 */
const entryNow = panelState(() => ({ password: "", settled: false, whenSettled: new Set<() => void>() }));

/** Back to nothing picked and nothing typed (a page left, the panel closed), on the surface of `q` and `e`. */
export function forgetEntry(q = quickNow(), e = entryNow()) {
  e.password = "";
  if (q.picked) q.picked = "";
  if (q.asking) q.asking = false;
  if (q.typed) q.typed = false;
  if (q.passwordOk) q.passwordOk = false;
  if (q.showPassword) q.showPassword = false;
}

/** The screenshot harness turns the pollers off, so its demo data stays. */
export const quickRuntime = { live: true };

/**
 * A page pushed while the panel is open shows what its pollers last read at once and starts them
 * once its slide (panel.tsx pageMotion, ~200 ms) is over: their first answers redraw the page, which
 * would hold up the frames the slide is stepped in. A page the panel opens on waits for onOpened.
 */
const PAGE_SETTLE_MS = 300;

/** The panel opens: page work waits for its entrance to settle. */
export function quickOpening() {
  entryNow().settled = false;
  if (quick.entered) quick.entered = false;
}

/** The entrance settled: what waited for it starts. */
export function quickOpened() {
  const e = entryNow();
  e.settled = true;
  if (!quick.entered) quick.entered = true;
  const waiting = [...e.whenSettled];
  e.whenSettled.clear();
  for (const start of waiting) start();
}

/**
 * Read while a page draws (its setup): what runs a function once that surface's entrance settled
 * (at once when it has), returning the cancel; for its mounts, which run after the drawing.
 */
export function entranceWaiter(): (start: () => void) => () => void {
  const e = entryNow();
  return (start) => {
    if (e.settled) {
      start();
      return () => {};
    }
    e.whenSettled.add(start);
    return () => e.whenSettled.delete(start);
  };
}

/** Holds `pollers` while the page that calls it during setup is drawn, from its first frame: what the page shows as it comes. */
export function holdsNow(...pollers: { acquire(): () => void }[]) {
  onMount(() => {
    if (!quickRuntime.live) return;
    const releases = pollers.map((poller) => poller.acquire());
    return () => releases.forEach((release) => release());
  });
}

/** Holds `poller` while the page that calls it during setup is drawn, from once it came (see PAGE_SETTLE_MS); `started` says when it runs. */
function holds(poller: { acquire(): () => void }, started?: (on: boolean) => void) {
  const e = entryNow();
  const afterEntrance = entranceWaiter();
  onMount(() => {
    if (!quickRuntime.live) return;
    let release: (() => void) | undefined;
    const start = () => {
      release = poller.acquire();
      started?.(true);
    };
    const timer = e.settled ? setTimeout(start, PAGE_SETTLE_MS) : undefined;
    const cancel = timer ? () => clearTimeout(timer) : afterEntrance(start);
    return () => {
      cancel();
      release?.();
      started?.(false);
    };
  });
}

/** Closes the panel, then runs `act` once it is off the screen (a screen capture or a lock must not show it); not when it opened again first. */
export function afterClose(act: () => void) {
  void closePanel().then((closed) => {
    if (closed) act();
  });
}

/** Closes the panel and opens `uri` (a page of Settings). */
export function openSettings(uri: string) {
  closePanel();
  launch(uri);
}

/** A line saying what could not be done. */
export function Notice(props: { text: string; action?: Child }) {
  return (
    <Row style={{ gap: space(8), align: "start", padding: { left: 4, right: 4 } }}>
      <Glyph code={0xe7ba /* Warning */} size={14} color={legible(ui.amber, MARK_CONTRAST)} />
      <View style={{ flex: 1, minWidth: 0, gap: space(6), align: "start" }}>
        <Text size={textSize(12)} color={ui.text}>
          {props.text}
        </Text>
        {props.action ?? null}
      </View>
    </Row>
  );
}

// ---------- Wi-Fi ----------

function networkLine(n: WifiNetwork) {
  if (radios.joining === n.ssid) return t("panels.quick.connecting");
  const parts: string[] = [];
  if (n.connected) parts.push(status.network === "wifi" && status.ssid === n.ssid && !status.internet ? t("panels.quick.noInternet") : t("panels.quick.connected"));
  parts.push(n.secured ? t("panels.quick.secured") : t("panels.quick.open"));
  if (n.known && !n.connected) parts.push(t("panels.quick.saved"));
  return parts.join(" · ");
}

async function join(n: WifiNetwork) {
  const q = quickNow();
  const e = entryNow();
  const result = await joinNetwork(n.ssid, sendsKey(n, q.asking) ? e.password : undefined);
  switch (joinStep(result, n.ssid, q.picked)) {
    case "ask":
      e.password = "";
      q.typed = false;
      q.passwordOk = false;
      q.asking = true;
      break;
    case "done":
      forgetEntry(q, e);
      break;
    // "retry": the field keeps what was typed, which Connect sends again; "moved": another row is picked now.
  }
}

function typed(value: string) {
  entryNow().password = value;
  const ok = passwordFits(value);
  if (quick.passwordOk !== ok) quick.passwordOk = ok;
  if (quick.typed !== !!value) quick.typed = !!value;
}

function PasswordForm(props: { n: WifiNetwork }) {
  const busy = !!radios.joining;
  return (
    <View style={{ gap: space(8) }}>
      <View style={{ position: "relative", height: 36 }}>
        <Input
          id="qs-password"
          type={quick.showPassword ? "text" : "password"}
          aria-label={t("panels.quick.password", { ssid: props.n.ssid })}
          placeholder={t("panels.quick.passwordPlaceholder")}
          value={entryNow().password}
          maxLength={64}
          autoFocus
          disabled={busy}
          onChange={typed}
          onSubmit={() => quick.passwordOk && !radios.joining && void join(props.n)}
          style={{
            height: 36,
            radius: corner(11, 18),
            borderWidth: 1,
            borderColor: tone.controlEdge(),
            background: tone.control(),
            padding: { left: 12, right: 40 },
            outlineWidth: 0,
            focus: { borderColor: accent().fill },
          }}
        />
        <View style={{ position: "absolute", right: 4, top: 4 }}>
          <IconButton
            id="qs-password-eye"
            glyph={quick.showPassword ? 0xed1a /* Hide */ : 0xe890 /* View */}
            label={quick.showPassword ? t("panels.quick.hidePassword") : t("panels.quick.showPassword")}
            size={28}
            onClick={() => (quick.showPassword = !quick.showPassword)}
          />
        </View>
      </View>
      {quick.typed && !quick.passwordOk ? (
        <Text size={textSize(11.5)} color={ui.muted} style={{ padding: { left: 4 } }}>
          {t("panels.quick.passwordLength")}
        </Text>
      ) : null}
      <Row style={{ gap: space(8), justify: "end" }}>
        <PanelButton id="qs-join-cancel" label={t("panels.quick.cancel")} onClick={forgetEntry} />
        <PanelButton id="qs-join" label={t("panels.quick.connect")} variant="accent" disabled={!quick.passwordOk || busy} onClick={() => void join(props.n)} />
      </Row>
    </View>
  );
}

function NetworkActions(props: { n: WifiNetwork }) {
  const n = props.n;
  const a = networkActions(n);
  const busy = !!radios.joining;
  return (
    <View style={{ padding: { left: 50, right: 10, bottom: 10 }, gap: space(8) }}>
      {sendsKey(n, quick.asking) ? (
        <PasswordForm n={n} />
      ) : (
        <Row style={{ gap: space(8), justify: "end" }}>
          {a.forget ? (
            <PanelButton
              id="qs-forget"
              label={t("panels.quick.forget")}
              destructive
              disabled={busy}
              onClick={() => {
                quick.forgetting = n.ssid;
                showPage("forget");
              }}
            />
          ) : null}
          {a.disconnect ? <PanelButton id="qs-leave" label={t("panels.quick.disconnect")} disabled={busy} onClick={() => void leaveNetwork()} /> : null}
          {a.connect ? <PanelButton id="qs-connect" label={radios.joining === n.ssid ? t("panels.quick.connecting") : t("panels.quick.connect")} variant="accent" disabled={busy} onClick={() => void join(n)} /> : null}
        </Row>
      )}
    </View>
  );
}

/** A network's signal as the taskbar draws it, the lit arcs over the whole set dimmed, on the list's icon plate. */
function SignalIcon(props: { signal: number }) {
  return (
    <View style={{ width: 32, height: 32, radius: corner(10, 16), background: veil(0.06), align: "center", justify: "center", shrink: 0 }}>
      <View style={{ position: "relative", width: 16, height: 16 }}>
        <View style={{ position: "absolute", left: 0, top: 0 }}>
          <Glyph code={0xe701 /* Wifi */} size={16} color={veil(0.3)} />
        </View>
        <View style={{ position: "absolute", left: 0, top: 0 }}>
          <Glyph code={wifiGlyph(props.signal)} size={16} />
        </View>
      </View>
    </View>
  );
}

function NetworkRow(props: { n: WifiNetwork }) {
  const n = props.n;
  const picked = quick.picked === n.ssid;
  return (
    <View layout style={{ transition: { layout: motion(200, 380, 0.2) } }}>
      <RowItem
        id={`qs-net-${n.ssid}`}
        icon={<SignalIcon signal={n.signal} />}
        title={n.ssid}
        subtitle={networkLine(n)}
        trailing={n.secured ? <Glyph code={0xe72e /* Lock */} size={12} color={ui.muted} /> : undefined}
        onClick={() => {
          const next = picked ? "" : n.ssid;
          forgetEntry();
          quick.picked = next;
        }}
      />
      {picked ? <NetworkActions n={n} /> : null}
    </View>
  );
}

/** The location error the network list leaves: Windows hides networks from apps without location. */
const isLocationError = (text: string) => text === t("services.radios.location");

function WiredContent() {
  const kind = status.network;
  const state = kind === "none" ? t("panels.quick.notConnected") : status.internet ? t("panels.quick.internetAccess") : t("panels.quick.noInternet");
  return (
    <>
      <PanelHeader title={t("panels.quick.network")} />
      <Card padding={4} gap={0}>
        <RowItem
          id="qs-wired-row"
          icon={kind === "none" ? 0xf384 /* NetworkOffline */ : status.internet ? 0xe839 /* Ethernet */ : 0xeb55 /* EthernetError */}
          title={kind === "ethernet" ? t("panels.quick.ethernet") : t("panels.quick.network")}
          subtitle={state}
        />
      </Card>
      <Card padding={4} gap={0}>
        <RowItem id="qs-network-settings" icon={0xe713 /* Settings */} title={t("panels.quick.networkSettings")} chevron onClick={() => openSettings("ms-settings:network")} />
      </Card>
    </>
  );
}

function WifiContent() {
  if (networkTileKind(radios.wifi, radios.ready, status.network) === "wired") return <WiredContent />;
  const on = radios.wifi ?? status.network === "wifi";
  const list = sortNetworks(radios.networks);
  const error = radios.error;
  return (
    <>
      <PanelHeader
        title={t("panels.quick.wifi")}
        subtitle={on && radios.scanning ? t("panels.quick.searching") : undefined}
        trailing={<Switch id="qs-wifi-switch" label={t("panels.quick.wifi")} checked={on} disabled={radios.wifi === null} onChange={(v) => void setWifi(v)} />}
      />
      {error ? (
        <Notice
          text={error}
          action={isLocationError(error) ? <PanelButton id="qs-location" label={t("panels.quick.locationSettings")} onClick={() => openSettings("ms-settings:privacy-location")} /> : undefined}
        />
      ) : null}
      {!on ? (
        <Card>
          <EmptyState glyph={0xe701 /* Wifi */} title={t("panels.quick.wifiOff")} text={t("panels.quick.wifiOffText")} />
        </Card>
      ) : list.length ? (
        <Card padding={4} gap={0}>
          {list.map((n) => (
            <NetworkRow key={n.ssid} n={n} />
          ))}
        </Card>
      ) : (
        <Card>
          <EmptyState glyph={0xe701} title={radios.scanning || !quick.listening ? t("panels.quick.searching") : t("panels.quick.noNetworks")} />
        </Card>
      )}
      <Card padding={4} gap={0}>
        <RowItem id="qs-wifi-settings" icon={0xe713} title={t("panels.quick.wifiSettings")} chevron onClick={() => openSettings("ms-settings:network-wifi")} />
      </Card>
    </>
  );
}

const WifiPage = component(() => {
  holdsNow(radiosPoller, statusPoller);
  const q = quickNow();
  const e = entryNow();
  holds(networksPoller, (on) => (q.listening = on));
  onMount(() => () => forgetEntry(q, e));
  return () => <WifiContent />;
});

function ForgetPage() {
  const ssid = quick.forgetting;
  return (
    <>
      <PanelHeader title={t("panels.quick.forgetTitle", { ssid })} />
      <Card>
        <Row style={{ gap: space(10), align: "start" }}>
          <Glyph code={0xe7ba} size={18} color={legible(ui.amber, MARK_CONTRAST)} />
          <Text size={textSize(12.5)} color={ui.text} style={{ flex: 1, minWidth: 0 }}>
            {t("panels.quick.forgetWarning")}
          </Text>
        </Row>
      </Card>
      <ConfirmButtons>
        <PanelButton id="qs-forget-cancel" label={t("panels.quick.cancel")} grow onClick={() => backPage()} />
        <PanelButton
          id="qs-forget-confirm"
          label={t("panels.quick.forget")}
          variant="danger"
          destructive
          grow
          onClick={() => {
            forgetEntry();
            backPage();
            void forgetNetwork(ssid);
          }}
        />
      </ConfirmButtons>
    </>
  );
}

// ---------- Bluetooth ----------

const DEVICE_GLYPHS: Record<BluetoothDevice["kind"], number> = {
  audio: 0xe7f6 /* Headphone */,
  keyboard: 0xe765 /* Keyboard */,
  mouse: 0xe962 /* Mouse */,
  gamepad: 0xe7fc /* Game */,
  phone: 0xe8ea /* CellPhone */,
  computer: 0xe7f8 /* Laptop */,
  other: 0xe702 /* Bluetooth */,
};

async function switchDevice(d: BluetoothDevice) {
  if (quick.busyDevice) return;
  const connect = !d.connected;
  quick.busyDevice = { id: d.id, connect };
  quick.deviceFailure = null;
  const result = await (connect ? connectDevice(d.id) : disconnectDevice(d.id));
  quick.busyDevice = null;
  if (result === "failed" && radios.error) quick.deviceFailure = { id: d.id, text: radios.error };
  // Windows connects some devices only from its own page.
  if (result === "unsupported") openSettings("ms-settings:bluetooth");
}

function DeviceRow(props: { d: BluetoothDevice }) {
  const d = props.d;
  const parts = [d.connected ? t("panels.quick.connected") : t("panels.quick.paired")];
  if (d.battery !== undefined) parts.push(t("panels.quick.deviceBattery", { pct: d.battery }));
  const button = deviceButton(d.connected, d.id, quick.busyDevice);
  const failure = deviceFailureText(d.id, quick.deviceFailure, radios.error);
  const meter = d.battery !== undefined ? <Meter value={d.battery / 100} height={4} color={loadColor(100 - d.battery, 80, 90)} label={t("panels.quick.deviceBattery", { pct: d.battery })} /> : null;
  return (
    <RowItem
      id={`qs-dev-${d.id}`}
      layout
      icon={DEVICE_GLYPHS[d.kind] ?? DEVICE_GLYPHS.other}
      title={d.name}
      subtitle={parts.join(" · ")}
      below={
        meter || failure ? (
          <View style={{ gap: space(8) }}>
            {meter}
            {failure ? <Notice text={failure} /> : null}
          </View>
        ) : undefined
      }
      trailing={<PanelButton id={`qs-dev-act-${d.id}`} label={t(`panels.quick.${button.label}`)} disabled={button.disabled} onClick={() => void switchDevice(d)} />}
    />
  );
}

function BluetoothContent() {
  const missing = radios.ready && radios.bluetooth === null;
  const on = !!radios.bluetooth;
  const list = sortDevices(radios.devices);
  return (
    <>
      <PanelHeader title={t("panels.quick.bluetooth")} trailing={<Switch id="qs-bt-switch" label={t("panels.quick.bluetooth")} checked={on} disabled={radios.bluetooth === null} onChange={(v) => void setBluetooth(v)} />} />
      {devicePageError(quick.deviceFailure, radios.error) ? <Notice text={radios.error} /> : null}
      {missing ? (
        <Card>
          <EmptyState glyph={0xe702} title={t("panels.quick.noBluetooth")} text={t("panels.quick.noBluetoothText")} />
        </Card>
      ) : !on ? (
        <Card>
          <EmptyState glyph={0xe702} title={t("panels.quick.bluetoothOff")} text={t("panels.quick.bluetoothOffText")} />
        </Card>
      ) : list.length ? (
        <Card padding={4} gap={0}>
          {list.map((d) => (
            <DeviceRow key={d.id} d={d} />
          ))}
        </Card>
      ) : (
        <Card>
          <EmptyState glyph={0xe702} title={t("panels.quick.noDevices")} text={t("panels.quick.noDevicesText")} />
        </Card>
      )}
      <Card padding={4} gap={0}>
        <RowItem id="qs-bt-settings" icon={0xe710 /* Add */} title={t("panels.quick.addDevice")} chevron onClick={() => openSettings("ms-settings:bluetooth")} />
      </Card>
    </>
  );
}

const BluetoothPage = component(() => {
  holdsNow(radiosPoller);
  holds(devicesPoller);
  return () => <BluetoothContent />;
});

// ---------- Sound ----------

/** Programs whose mixer icon was asked for: drawn from the start of an opening. */
const iconsAsked = new Set<string>();

/** An app's mixer icon; one never asked for is looked up once the entrance settled (its answer would redraw the row while it plays). */
function mixerIcon(s: MixerSession) {
  if (!s.path || (!quick.entered && !iconsAsked.has(s.path))) return undefined;
  iconsAsked.add(s.path);
  return iconFor(s.path, devicePx(24, true));
}

function AppIcon(props: { session: MixerSession }) {
  const s = props.session;
  const size = devicePx(24, true);
  const icon = mixerIcon(s);
  return (
    <View style={{ width: 28, height: 28, align: "center", justify: "center", shrink: 0 }}>
      {s.id === "system" ? (
        <Glyph code={0xe7f5 /* Speakers */} size={18} color={ui.text} />
      ) : icon ? (
        <Image src={icon} width={size} height={size} fit="contain" style={{ radius: 0 }} />
      ) : (
        <View style={{ width: 24, height: 24, radius: corner(7, 12), background: ui.track, align: "center", justify: "center" }}>
          <Text size={textSize(12)} weight={700} color={ui.muted}>
            {s.name.slice(0, 1).toUpperCase()}
          </Text>
        </View>
      )}
    </View>
  );
}

function moveApp(s: MixerSession, value: number) {
  const move = mixerMove(s, value);
  if (move.unmute) void setSessionMuted(s.id, false);
  void setSessionVolume(s.id, move.volume);
}

/** The icon an app's mixer row draws now (iconFor gives another size's until its own is read). */
function iconKey(s: MixerSession) {
  const icon = mixerIcon(s);
  return typeof icon === "object" ? (icon.cacheKey ?? "pixels") : (icon ?? "");
}

function MixerHead(props: { session: MixerSession }) {
  const s = props.session;
  return (
    <Row style={{ align: "center", gap: space(8) }}>
      <AppIcon session={s} />
      <Text size={textSize(13)} weight={500} color={s.playing ? ui.text : ui.muted} style={{ flex: 1, ...ellipsis }}>
        {s.name}
      </Text>
      <IconButton
        id={`qs-mute-${s.id}`}
        glyph={volumeGlyph(s.volume, s.muted)}
        label={s.muted ? t("panels.quick.unmuteApp", { name: s.name }) : t("panels.quick.muteApp", { name: s.name })}
        color={s.muted ? ui.muted : ui.text}
        size={28}
        onClick={() => void setSessionMuted(s.id, !s.muted)}
      />
    </Row>
  );
}

function MixerRow(props: { session: MixerSession; look: string }) {
  const s = props.session;
  const sig = props.look + JSON.stringify([s.id, s.name, s.path, s.playing, s.muted, s.volume, iconKey(s)]);
  return (
    <View layout style={{ gap: space(6), padding: { top: 4, bottom: 4 }, transition: { layout: motion(200, 380, 0.2) } }}>
      <Settled
        sig={sig}
        draw={() => (
          <>
            <MixerHead session={s} />
            <PanelSlider
              id={`qs-mix-${s.id}`}
              label={t("panels.quick.appVolume", { name: s.name })}
              value={s.volume}
              glyph={(v) => volumeGlyph(v, s.muted)}
              valueText={sliderText()}
              onChange={(v) => moveApp(s, v)}
            />
          </>
        )}
      />
    </View>
  );
}

async function chooseOutput(id: string, name: string) {
  quick.notice = "";
  if (!(await selectOutput(id))) quick.notice = t("panels.quick.outputFailed", { name });
}

function SoundHead() {
  return <PanelHeader title={t("panels.quick.sound")} trailing={<IconButton id="qs-sound-settings" glyph={0xe713} label={t("panels.quick.soundSettings")} onClick={() => openSettings("ms-settings:sound")} />} />;
}

function SoundVolume() {
  if (!status.hasAudio) return null;
  return <PanelSlider id="qs-sound-volume" label={t("panels.quick.volume")} value={status.volume} glyph={(v) => volumeGlyph(v, status.muted)} valueText={sliderText()} onChange={changeVolume} />;
}

function SoundOutputs() {
  return (
    <>
      {quick.notice ? <Notice text={quick.notice} /> : null}
      <SectionTitle title={t("panels.quick.output")} />
      {mixer.outputs.length ? (
        <Card padding={4} gap={0}>
          {mixer.outputs.map((o) => (
            <RowItem
              key={o.id}
              id={`qs-out-${o.id}`}
              layout
              icon={o.headphones ? 0xe7f6 /* Headphone */ : 0xe7f5 /* Speakers */}
              title={o.name}
              subtitle={o.active ? t("panels.quick.inUse") : undefined}
              trailing={o.active ? <Glyph code={0xe73e /* CheckMark */} size={14} color={legible(accent().fill, MARK_CONTRAST)} /> : undefined}
              onClick={() => !o.active && void chooseOutput(o.id, o.name)}
            />
          ))}
        </Card>
      ) : (
        <Card>
          <EmptyState glyph={0xe7f5} title={mixer.ready || !quickRuntime.live ? t("panels.quick.noOutputs") : t("panels.quick.reading")} />
        </Card>
      )}
      <SectionTitle title={t("panels.quick.apps")} />
    </>
  );
}

function SoundLinks() {
  return (
    <Card padding={4} gap={0}>
      <RowItem id="qs-mixer-settings" icon={0xe995 /* Volume3 */} title={t("panels.quick.volumeMixer")} chevron onClick={() => openSettings("ms-settings:apps-volume")} />
    </Card>
  );
}

/** The sound page, in Settled parts: a drag redraws only its slider's part. */
const SoundPage = component<{ look: string }>(() => {
  holdsNow(statusPoller);
  holds(mixerPoller);
  onMount(() => () => (quick.notice = ""));
  return ({ look }) => (
    <>
      <Settled sig={look} draw={SoundHead} />
      <Settled sig={look + JSON.stringify([status.hasAudio, status.volume, status.muted])} draw={SoundVolume} />
      <Settled sig={look + JSON.stringify([quick.notice, mixer.outputs, mixer.ready, quickRuntime.live])} draw={SoundOutputs} />
      {mixer.sessions.length ? (
        <Card padding={{ left: 10, right: 10, top: 6, bottom: 6 }} gap={4}>
          {mixer.sessions.map((s) => (
            <MixerRow key={s.id} session={s} look={look} />
          ))}
        </Card>
      ) : (
        <Card>
          <EmptyState glyph={0xe8d6 /* MusicNote */} title={mixer.ready || !quickRuntime.live ? t("panels.quick.noApps") : t("panels.quick.reading")} />
        </Card>
      )}
      <Settled sig={look} draw={SoundLinks} />
    </>
  );
});

// ---------- Power ----------

/** "1 h 20 min left", or none when Windows has no estimate. */
export function timeLeftText(seconds: number | null) {
  const left = timeLeft(seconds);
  if (!left) return "";
  return t("panels.quick.timeLeft", { time: formatDuration(left.h * 60 + left.m) });
}

/** The battery's state as Windows words it: charging, plugged in, charged, or on battery with the time left. */
export function batteryState() {
  if (status.charging) return t("panels.quick.charging");
  if (status.plugged) return status.battery >= 100 ? t("panels.quick.charged") : t("panels.quick.pluggedIn");
  return timeLeftText(status.batterySeconds) || t("panels.quick.onBattery");
}

export const modeLabel = (mode: PowerMode, long = false) =>
  mode === "efficiency" ? (long ? t("panels.quick.efficiencyLong") : t("panels.quick.efficiency")) : mode === "performance" ? (long ? t("panels.quick.performanceLong") : t("panels.quick.performance")) : t("panels.quick.balanced");

/** The power tile's line: energy saver, the mode, or the plan. */
export function powerLine() {
  if (power.saver) return t("panels.quick.energySaverOn");
  const name = powerName(power.mode, power.plans);
  if (!name) return power.ready ? "" : t("panels.quick.reading");
  return "mode" in name ? modeLabel(name.mode, true) : name.plan;
}

async function chooseMode(mode: PowerMode) {
  quick.notice = "";
  quick.modeAsked = mode;
  const done = await setPowerMode(mode);
  if (quick.modeAsked === mode) quick.modeAsked = null;
  if (!done) quick.notice = t("panels.quick.modeFailed");
}

async function choosePlan(id: string) {
  quick.notice = "";
  if (!(await setPowerPlan(id))) quick.notice = t("panels.quick.planFailed");
}

function BatteryCard() {
  const pct = Math.round(status.battery);
  return (
    <Card gap={space(8)}>
      <Row style={{ align: "end", gap: space(10) }}>
        <Text size={textSize(30)} weight={600} color={ui.text} style={{ ...numeric, lineHeight: 1 }}>
          {`${pct}%`}
        </Text>
        <Text size={textSize(12)} color={ui.muted} style={{ flex: 1, padding: { bottom: 2 }, ...ellipsis }}>
          {batteryState()}
        </Text>
      </Row>
      <Meter value={pct / 100} color={status.plugged ? ui.green : loadColor(100 - pct, 80, 90)} label={t("panels.quick.battery")} />
    </Card>
  );
}

function PowerContent() {
  const mode = quick.modeAsked ?? power.mode;
  return (
    <>
      <PanelHeader title={t("panels.quick.power")} trailing={<IconButton id="qs-power-settings" glyph={0xe713} label={t("panels.quick.powerSettings")} onClick={() => openSettings("ms-settings:powersleep")} />} />
      {status.hasBattery ? <BatteryCard /> : null}
      <SectionTitle title={t("panels.quick.powerMode")} />
      {power.saver ? (
        <Notice text={t("panels.quick.saverKeepsMode")} />
      ) : mode ? (
        <Segmented
          id="qs-mode"
          label={t("panels.quick.powerMode")}
          value={mode}
          options={(["efficiency", "balanced", "performance"] as const).map((value) => ({ value, label: modeLabel(value) }))}
          onChange={(v) => v !== mode && void chooseMode(v)}
        />
      ) : power.ready ? (
        <Text size={textSize(12)} color={ui.muted} style={{ padding: { left: 4, right: 4 } }}>
          {t("panels.quick.noModes")}
        </Text>
      ) : null}
      {quick.notice ? <Notice text={quick.notice} /> : null}
      {power.plans.length > 1 ? (
        <>
          <SectionTitle title={t("panels.quick.plans")} />
          <Card padding={4} gap={0}>
            {power.plans.map((p) => (
              <RowItem
                key={p.id}
                id={`qs-plan-${p.id}`}
                icon={0xec4a /* Speedometer */}
                title={p.name}
                subtitle={p.active ? t("panels.quick.inUse") : undefined}
                trailing={p.active ? <Glyph code={0xe73e} size={14} color={legible(accent().fill, MARK_CONTRAST)} /> : undefined}
                onClick={() => !p.active && void choosePlan(p.id)}
              />
            ))}
          </Card>
        </>
      ) : null}
    </>
  );
}

const PowerPage = component(() => {
  holdsNow(powerPoller, statusPoller);
  onMount(() => () => (quick.notice = ""));
  return () => <PowerContent />;
});

// ---------- Start's power menu ----------

function SessionPage() {
  return (
    <>
      <PanelHeader title={t("panels.quick.sessionTitle")} />
      <Card padding={4} gap={0}>
        <RowItem id="qs-sleep" icon={0xe708 /* QuietHours */} title={t("panels.quick.sleep")} destructive onClick={() => afterClose(sleep)} />
        <RowItem id="qs-signout" icon={0xf3b1 /* SignOut */} title={t("panels.quick.signOut")} destructive onClick={() => afterClose(signOut)} />
        <RowItem id="qs-restart" icon={0xe777 /* UpdateRestore */} title={t("panels.quick.restart")} chevron destructive onClick={() => showPage("restart")} />
        <RowItem id="qs-shutdown" icon={0xe7e8 /* PowerButton */} title={t("panels.quick.shutDown")} chevron destructive onClick={() => showPage("shutdown")} />
      </Card>
      {/* At the foot, over the footer's power button that opened the page: the harmless choice. */}
      <Row style={{ justify: "end" }}>
        <PanelButton id="qs-session-cancel" label={t("panels.quick.cancel")} onClick={() => backPage()} />
      </Row>
    </>
  );
}

/** A confirmation's buttons, each half the row. */
function ConfirmButtons(props: { children: Child }) {
  return <Row style={{ gap: space(8) }}>{props.children}</Row>;
}

/**
 * Restart or shut down asked for: first as Start asks; then, only when Windows refused because
 * another account is still signed in, once more about that account's work (`others`), which goes on
 * past it (this account's apps are still asked to close).
 */
const ConfirmPage = component<{ kind: "restart" | "shutdown"; others: boolean }>(() => {
  onMount(() => () => (quick.notice = ""));
  return ({ kind, others }) => {
    const again = kind === "restart";
    const go = () => {
      const result = again ? restart(others) : shutDown(others);
      if (result === "started") closePanel();
      else if (result === "othersSignedIn" && !others) showPage(again ? "restartOthers" : "shutdownOthers");
      else quick.notice = t("panels.quick.sessionFailed");
    };
    const confirm = others ? (again ? t("panels.quick.restartAnyway") : t("panels.quick.shutDownAnyway")) : again ? t("panels.quick.restart") : t("panels.quick.shutDown");
    return (
      <>
        <PanelHeader title={again ? t("panels.quick.restartTitle") : t("panels.quick.shutDownTitle")} />
        <Card>
          <Row style={{ gap: space(10), align: "start" }}>
            <Glyph code={0xe7ba} size={18} color={legible(ui.amber, MARK_CONTRAST)} />
            <Text size={textSize(12.5)} color={ui.text} style={{ flex: 1, minWidth: 0 }}>
              {others ? t("panels.quick.othersWarning") : t("panels.quick.sessionWarning")}
            </Text>
          </Row>
        </Card>
        {quick.notice ? <Notice text={quick.notice} /> : null}
        {/* Ids of its page's name: a confirmation closed still fades out beside the next one. */}
        {/* Asked again, Cancel takes the half the first asking's confirm had. */}
        <ConfirmButtons>
          {others ? (
            <>
              <PanelButton id={`qs-${panelPage()}-confirm`} label={confirm} variant="danger" destructive grow onClick={go} />
              <PanelButton id={`qs-${panelPage()}-cancel`} label={t("panels.quick.cancel")} grow onClick={() => backPage()} />
            </>
          ) : (
            <>
              <PanelButton id={`qs-${panelPage()}-cancel`} label={t("panels.quick.cancel")} grow onClick={() => backPage()} />
              <PanelButton id={`qs-${panelPage()}-confirm`} label={confirm} variant="danger" destructive grow onClick={go} />
            </>
          )}
        </ConfirmButtons>
      </>
    );
  };
});

/** What page `name` (past the first, but sound) shows. */
function subpageSignature(name: string): string {
  const own = [quick.picked, quick.asking, quick.typed, quick.passwordOk, quick.showPassword, quick.forgetting, quick.busyDevice, quick.deviceFailure, quick.modeAsked, quick.notice, quick.listening];
  switch (name) {
    case "wifi":
      return JSON.stringify([own, radios.wifi, radios.ready, radios.networks, radios.scanning, radios.joining, radios.error, status.network, status.ssid, status.internet]);
    case "bluetooth":
      return JSON.stringify([own, radios.bluetooth, radios.ready, radios.devices, radios.error]);
    case "power":
      return JSON.stringify([own, power.mode, power.plans, power.saver, power.ready, status.hasBattery, status.battery, status.plugged, status.charging, status.batterySeconds]);
    default:
      return JSON.stringify(own);
  }
}

/**
 * A part of a page drawn again only when what it shows changed (`sig`), not on each of the panel's
 * own renders: those come with its entrance, each page's height and each page moving in or out,
 * while the window still steps its fade on the JS thread.
 */
export const Settled = memo((props: { sig: string; draw: () => Child }) => <>{props.draw()}</>, (a, b) => a.sig === b.sig);

/** The page `name` past the first, or null for the first; `look` is what colours every page (the material, the accent). */
export function quickSubpage(name: string, look: string): Child | null {
  const settled = (draw: () => Child) => <Settled sig={look + subpageSignature(name)} draw={draw} />;
  switch (name) {
    case "wifi":
      return settled(() => <WifiPage />);
    case "forget":
      return settled(() => <ForgetPage />);
    case "bluetooth":
      return settled(() => <BluetoothPage />);
    case "sound":
      return <SoundPage look={look} />;
    case "power":
      return settled(() => <PowerPage />);
    case "session":
      return settled(() => <SessionPage />);
    case "restart":
    case "shutdown":
      return settled(() => <ConfirmPage kind={name} others={false} />);
    case "restartOthers":
      return settled(() => <ConfirmPage kind="restart" others />);
    case "shutdownOthers":
      return settled(() => <ConfirmPage kind="shutdown" others />);
    default:
      return null;
  }
}
