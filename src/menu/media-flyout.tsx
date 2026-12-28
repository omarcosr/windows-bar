import { Image, Pressable, Row, Slider, Text, View, store, type AppHandle, type Child } from "@tarve/core";
import { Window } from "../window";
import { dockUi, widgetDrag } from "../dock/state";
import { DockWindow } from "../native/dock-window";
import { POPUP_RENDERER, surfaceChanged } from "../dock/surfaces";
import { cycleSource, media, mediaControls, mediaPosition, openPlayer, playerIcon, selectSource, sourceName } from "../services/media";
import { coverPicture } from "../services/picture-color";
import { changeVolume, status, statusPoller, toggleMute } from "../services/status";
import { legible, MARK_CONTRAST, seesThrough, ui, veil, onWhite } from "../theme";
import { glyphs } from "../widgets/ui";
import { hideTip } from "./hover-tip";
import { mayOpenOnHover, registerSurface, surfaceOpened } from "./on-screen";
import { heldRests } from "./hover-blocks";
import { mouseButtonDown } from "../native/win32";
import { createDockPopup, leaveAfter } from "./dock-popup";
import { popupTheme, popupHover, popupSurface } from "./popup";
import { accent, corner, space, textSize, textWidth } from "./look";

import { t } from "../i18n";
/**
 * The media flyout over the now-playing tile, like the one Windows 11 shows in quick settings:
 * the player and its sessions, artwork, timeline, transport buttons and the master volume. It opens
 * a moment after the pointer rests on the tile and stays while the pointer is on the tile or on it.
 */

const TITLE = "WindowsBar Media";
const WIDTH = 340;
const ART = 84;
const FONT = "Segoe Fluent Icons, Segoe MDL2 Assets";
const SURFACE = "media-surface";

const flyout = store({ anchor: "", showVolume: true });

/** Above the dock, centred on the tile, kept on screen. */
const popup = createDockPopup(SURFACE, { center: () => DockWindow.nodeCenter(flyout.anchor) });
let hovered = "";
let showTimer: ReturnType<typeof setTimeout> | undefined;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
let releaseStatus: (() => void) | undefined;

const time = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

function Fluent(props: { code: number; size?: number; color?: string }) {
  return (
    <Text size={props.size ?? 14} color={props.color ?? ui.text} style={{ fontFamily: FONT, lineHeight: 1 }}>
      {String.fromCharCode(props.code)}
    </Text>
  );
}

function IconButton(props: { onClick: () => void; size?: number; background?: string; disabled?: boolean; children: Child }) {
  const size = props.size ?? 32;
  return (
    <Pressable
      onClick={props.disabled ? undefined : props.onClick}
      style={{
        width: size,
        height: size,
        radius: size / 2,
        align: "center",
        justify: "center",
        shrink: 0,
        opacity: props.disabled ? 0.35 : 1,
        background: props.background ?? veil(0),
        cursor: props.disabled ? "default" : "pointer",
        hover: props.disabled ? undefined : { background: props.background ? props.background : veil(0.08), transform: "scale(1.05)" },
        active: props.disabled ? undefined : { transform: "scale(0.92)" },
      }}
    >
      {props.children}
    </Pressable>
  );
}

function Artwork() {
  if (media.art) return <Image src={coverPicture(media.art, ART) ?? media.art} width={ART} height={ART} fit="cover" style={{ radius: corner(8), shrink: 0 }} />;
  const icon = playerIcon(media.app, 48);
  return (
    <View style={{ width: ART, height: ART, radius: corner(8), shrink: 0, background: veil(0.06), align: "center", justify: "center" }}>
      {icon ? <Image src={icon} width={44} height={44} fit="contain" style={{ radius: 0 }} /> : <Fluent code={0xe8d6 /* MusicNote */} size={30} color={ui.muted} />}
    </View>
  );
}

/** The player's icon and name, with the arrows that page through sessions when there are several. */
function Header() {
  const icon = playerIcon(media.app, 16);
  const count = media.sources.length;
  const index = media.sources.findIndex((s) => s.appId === media.app);
  return (
    <Row style={{ align: "center", gap: 8, minHeight: 24 }}>
      <Pressable onClick={() => openPlayer()} style={{ direction: "row", align: "center", gap: 8, flex: 1, minWidth: 0, cursor: "pointer", radius: corner(4) }}>
        {icon ? <Image src={icon} width={16} height={16} fit="contain" style={{ radius: 0 }} /> : null}
        <Text size={textSize(12)} color={ui.muted} style={{ flex: 1, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
          {media.app ? sourceName(media.app) : ""}
        </Text>
      </Pressable>
      {count > 1 ? (
        <Row style={{ align: "center", gap: 2 }}>
          <IconButton size={24} onClick={() => cycleSource(-1)}>
            <Fluent code={0xe76b /* ChevronLeft */} size={10} />
          </IconButton>
          <Text size={textSize(11)} color={ui.muted}>{`${index + 1}/${count}`}</Text>
          <IconButton size={24} onClick={() => cycleSource(1)}>
            <Fluent code={0xe76c /* ChevronRight */} size={10} />
          </IconButton>
        </Row>
      ) : null}
    </Row>
  );
}

/** Moves with `mediaClock` (services/media.ts), which mediaPosition() reads: once a second while playing. */
function Timeline() {
  if (!media.duration) return null;
  const position = mediaPosition();
  const ratio = Math.min(1, position / media.duration);
  return (
    <View style={{ gap: space(4) }}>
      <View style={{ height: 4, radius: 2, background: veil(0.14) }}>
        <View style={{ width: `${Math.round(ratio * 1000) / 10}%`, height: 4, radius: 2, background: accent().fill }} />
      </View>
      <Row style={{ justify: "between" }}>
        <Text size={textSize(11)} color={ui.muted}>{time(position)}</Text>
        <Text size={textSize(11)} color={ui.muted}>{time(media.duration)}</Text>
      </Row>
    </View>
  );
}

/** Volume0-3 (E992-E995) or Mute (E74F), the glyphs of the quick settings speaker button. */
function volumeGlyph() {
  if (!status.hasAudio || status.muted) return 0xe74f;
  const v = status.volume;
  return v === 0 ? 0xe992 : v <= 33 ? 0xe993 : v <= 66 ? 0xe994 : 0xe995;
}

function Volume() {
  if (!status.hasAudio) return null;
  return (
    <Row style={{ align: "center", gap: 8 }}>
      <IconButton size={30} onClick={toggleMute}>
        <Fluent code={volumeGlyph()} size={15} />
      </IconButton>
      <View style={{ flex: 1, minWidth: 0 }}>
        {/* The whole row between the speaker and the number: Tarve's Slider is 160 px wide unless told. */}
        <Slider value={status.muted ? 0 : status.volume} min={0} max={100} step={1} onValueChange={changeVolume} style={{ width: "100%", borderColor: veil(0.16), foreground: accent().fill }} />
      </View>
      <Text size={textSize(12)} color={ui.muted} style={{ width: textWidth(26), textAlign: "right" }}>
        {String(status.muted ? 0 : status.volume)}
      </Text>
    </Row>
  );
}

function FlyoutView() {
  const active = media.active && !!media.title;
  // Instead of a 500 ms check: this view renders again when what blocks the flyout changes (a menu,
  // the window preview, edit mode, a drag) and when the dock lays out again (the tile may move).
  if (popup.shown) {
    const block = blocked();
    queueMicrotask(() => {
      if (!popup.shown) return;
      if (block) giveWay();
      else popup.place();
    });
  }
  return (
    <Window
      title={TITLE}
      width={textWidth(WIDTH) + 40}
      height={400}
      frameless
      resizable={false}
      skipTaskbar
      level="alwaysOnTop"
      backdrop="transparent"
      visible={false}
      chrome="none"
      theme={popupTheme()}
      style={popup.frame()}
    >
      {popup.layer()}
      <View
        id={SURFACE}
        onPointerMove={() => clearTimeout(leaveTimer)}
        onPointerLeave={checkPointer}
        onSize={popup.resized}
        style={{
          ...popupSurface({
            alignSelf: "start",
            shrink: 0,
            width: textWidth(WIDTH),
            gap: space(10),
            padding: space(13),
          }),
          ...popup.surface(),
        }}
      >
        <Header />
        <Row style={{ gap: 12, align: "center" }}>
          <Pressable onClick={() => openPlayer()} style={{ cursor: "pointer", radius: corner(8) }}>
            <Artwork />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0, gap: space(3) }}>
            <Text size={textSize(14)} weight={650} color={ui.text} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
              {active ? media.title : t("menu.mediaFlyout.nothingPlaying")}
            </Text>
            {media.artist ? (
              <Text size={textSize(12)} color={ui.muted} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
                {media.artist}
              </Text>
            ) : null}
            {media.album && media.album !== media.title ? (
              // Dimmer than the artist, but not where the desktop shows through: there its ink is already as faint as reads (theme.ts legible).
              <Text size={textSize(12)} color={ui.muted} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden", opacity: seesThrough() ? 1 : 0.8 }}>
                {media.album}
              </Text>
            ) : null}
          </View>
        </Row>
        <Timeline />
        <Row style={{ align: "center", justify: "center", gap: 14 }}>
          <IconButton size={36} disabled={!active} onClick={mediaControls.previous}>
            {glyphs.previous(16)}
          </IconButton>
          <IconButton size={40} background={ui.text} disabled={!active} onClick={mediaControls.playPause}>
            {media.playing ? glyphs.pause(18, onWhite() ? "#ffffff" : "#16181f") : glyphs.play(18, onWhite() ? "#ffffff" : "#16181f")}
          </IconButton>
          <IconButton size={36} disabled={!active} onClick={mediaControls.next}>
            {glyphs.next(16)}
          </IconButton>
        </Row>
        {flyout.showVolume ? <Volume /> : null}
        {media.sources.length > 1 ? <Sources /> : null}
      </View>
    </Window>
  );
}

/** Every player with a session, to switch which one the tile and the buttons follow. */
function Sources() {
  return (
    <View style={{ gap: space(2) }}>
      <View style={{ height: 1, background: veil(0.07), margin: { bottom: space(4) } }} />
      {media.sources.map((s, i) => {
        const icon = playerIcon(s.appId, 16);
        const selected = s.appId === media.app;
        return (
          <Pressable
            // One app can hold several sessions (two YouTube Music players): a duplicate key makes the
            // renderer fail and retry on every frame (measured ~45% of a core).
            key={`${s.appId}#${i}`}
            onClick={() => selectSource(s.appId)}
            style={{
              direction: "row",
              align: "center",
              gap: 8,
              minHeight: space(30),
              padding: { left: 8, right: 8 },
              radius: corner(9),
              cursor: "pointer",
              background: selected ? veil(0.07) : veil(0),
              ...popupHover(),
            }}
          >
            {icon ? <Image src={icon} width={16} height={16} fit="contain" style={{ radius: 0 }} /> : <Fluent code={0xe8d6} size={14} color={ui.muted} />}
            <Text size={textSize(12)} color={ui.text} style={{ flex: 1, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
              {s.title ? `${s.title}${s.artist ? " · " + s.artist : ""}` : sourceName(s.appId)}
            </Text>
            {s.playing ? <Fluent code={0xe768 /* Play */} size={10} color={legible(accent().fill, MARK_CONTRAST)} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function blocked() {
  return !mayOpenOnHover("flyout") || dockUi.editing || !!widgetDrag.source;
}

/** What a rest ending finds: nothing opens over those, nor while a button is held (a press on the tile is its click's). */
const opensBlocked = () => blocked() || mouseButtonDown();

/** The rest of the tile hovered (MediaHover's delay). */
let restMs = 0;
/** A rest a menu, a drag or a held button ended rests again once it lets go; a click on the tile spends it. */
const rests = heldRests({
  blocked: opensBlocked,
  hovered: () => hovered,
  rest: (id) => {
    clearTimeout(showTimer);
    showTimer = setTimeout(() => void open(id), popup.shown ? 0 : restMs);
  },
  stop: () => clearTimeout(showTimer),
});

/** Closes a moment after the pointer left both the tile and the flyout (the moment covers the gap); one opened by a click stays. */
function checkPointer() {
  clearTimeout(leaveTimer);
  if (!popup.shown || clicked || hovered || popup.pointerOver()) return;
  leaveAfter(300, () => !!hovered || popup.pointerOver(), popup.onWay, hideMediaFlyout, (timer) => (leaveTimer = timer));
}

async function open(id: string) {
  if (hovered !== id) return;
  if (opensBlocked()) return rests.hold(id);
  if (!(await popup.locate(() => hovered === id && !blocked()))) return;
  flyout.anchor = id;
  hideTip();
  if (!(await popup.measure(() => flyout.anchor === id))) return;
  // The pointer left meanwhile: no later leave would close it.
  if (blocked() || (hovered !== id && !popup.pointerOver())) return hideMediaFlyout();
  releaseStatus ??= statusPoller.acquire();
  clicked = false;
  // A hover flyout: the app in use keeps the foreground (a click on the flyout activates it).
  popup.show({ activate: false });
  surfaceChanged();
  surfaceOpened("flyout");
}

/** Opened by a click (toggleMediaFlyout): it stays until a second click, Esc or a click elsewhere, as the panels. */
let clicked = false;

/**
 * A click on a media tile (node `id`) where the flyout does not open on hover, or its menu's entry:
 * opens the flyout over it and takes the keyboard, or puts it away when it is open from there.
 */
export async function toggleMediaFlyout(id: string, showVolume = true) {
  if (popup.shown && flyout.anchor === id) return hideMediaFlyout();
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  clicked = true;
  flyout.anchor = id;
  flyout.showVolume = showVolume;
  hideTip();
  const still = () => clicked && flyout.anchor === id;
  if (!(await popup.locate(still)) || !(await popup.measure(still))) return;
  releaseStatus ??= statusPoller.acquire();
  popup.show();
  surfaceChanged();
  surfaceOpened("flyout");
}

export function hideMediaFlyout() {
  clearTimeout(showTimer);
  clearTimeout(leaveTimer);
  releaseStatus?.();
  releaseStatus = undefined;
  flyout.anchor = "";
  clicked = false;
  if (!popup.shown) return;
  popup.leave();
  surfaceChanged();
}

/** Something else takes the screen (a menu, a flyout opened by a click, a drag): the flyout goes, and opens again after a fresh rest once that lets go, the pointer still on its tile. */
function giveWay() {
  if (popup.shown && hovered && !clicked) rests.hold(hovered);
  hideMediaFlyout();
}

export function mediaFlyoutOpen() {
  return popup.shown;
}
registerSurface("flyout", { shown: mediaFlyoutOpen, clicked: () => clicked, close: giveWay });

/** The pointer entered (or left) a now-playing tile. */
function hoverMedia(id: string, on: boolean, delay: number) {
  if (!on) {
    if (hovered === id) {
      hovered = "";
      rests.moved();
    }
    clearTimeout(showTimer);
    checkPointer();
    return;
  }
  clearTimeout(leaveTimer);
  if (hovered === id) return;
  hovered = id;
  rests.moved();
  restMs = delay;
  // One opened by a click is not taken over by a hover, as no hover surface opens beside it.
  if (popup.shown && (flyout.anchor === id || clicked)) return;
  clearTimeout(showTimer);
  showTimer = setTimeout(() => void open(id), popup.shown ? 0 : delay);
}

export async function initMediaFlyout(app: AppHandle) {
  const handle = app.openWindow(FlyoutView, { id: "media", renderer: POPUP_RENDERER, closeBehavior: "hide", keyboardEvents: true, pointerEvents: true });
  await handle.ready;
  popup.attach(handle);
  handle.onEvent((event) => {
    if (event.type === "keyboard" && (event as { key?: string }).key === "Escape") hideMediaFlyout();
  });
  // Light dismiss of one opened by a click, as the dock menu: a press on its tile is that click's toggle.
  handle.onFocusChange((focused, change) => {
    if (focused || !clicked || !popup.shown) return;
    if (change.to === "main" && DockWindow.pressedOn(flyout.anchor, change.pointerTarget)) return;
    hideMediaFlyout();
  });
}

/**
 * Wraps the now-playing tile so resting the pointer on it opens the flyout. `id` must be unique in
 * the dock (it anchors the flyout); `disabled` (the gallery preview, the option off) draws the child as is.
 * `name`: the tile's name, as the flyout stands in for its tip.
 */
export function MediaHover(props: { id: string; disabled?: boolean; showVolume?: boolean; delay?: number; name?: string; children: Child }) {
  if (props.disabled) return <>{props.children}</>;
  return (
    <View
      id={props.id}
      aria-label={props.name}
      onPointerMove={() => {
        if (flyout.showVolume !== (props.showVolume ?? true)) flyout.showVolume = props.showVolume ?? true;
        hoverMedia(props.id, true, props.delay ?? 450);
      }}
      onPointerLeave={() => hoverMedia(props.id, false, 0)}
      style={{ direction: "row", align: "center", shrink: 0 }}
    >
      {props.children}
    </View>
  );
}
