import { View, store, type Style } from "@tarve/core";
import { config, lightBar, pearlBar, waveBar } from "../config";
import { crestCut, edgeLine, edgePool, lightFollows, waveLive, wavePointer } from "../dock/wave-window";
import { pearlPointer, pearlPointerGone } from "../glass/pearl";
import { media, playerPath } from "../services/media";
import type { RGB } from "../services/main-colour";
import { coverColour, iconColour } from "../services/picture-color";
import { dockVertical } from "../services/taskbar-prefs";
import { devicePx, onWhite, ui } from "../theme";
import { desktop, flashing } from "../services/windows";
import type { Paint } from "./lit-picture";
import { spreading, whenPointerGone } from "./magnify";

/** The lights of the "light" bar: the app in front, the music and the pointer each cast one from its top edge. */

/** `alpha` at the strength set in Settings; a light falls deeper on a light bar, where a pale one would not show. */
const strong = (alpha: number) => Math.min(1, (alpha * (onWhite() ? 1.8 : 1) * Math.max(0, Number(config.lightStrength) || 0)) / 100);
const lit = ([r, g, b]: RGB, alpha: number) => `rgba(${r},${g},${b},${strong(alpha).toFixed(3)})`;
const pale = (rgb: RGB, white = 0.26) => rgb.map((v) => Math.round(v * (1 - white) + 255 * white)) as RGB;
/** On a light bar: the colour dark enough to tell from it (luminance at most 0.45), as accentMark does. */
const deep = (rgb: RGB) => {
  const light = (rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722) / 255;
  return light > 0.45 ? (rgb.map((v) => Math.round((v * 0.45) / light)) as RGB) : rgb;
};
/** The colour of a light's line and of the app's mark: paler on the dark bar, deeper on a light one. */
const shade = (rgb: RGB) => (onWhite() ? deep(rgb) : pale(rgb));

/** From a tile's top to the bar's. */
const aboveTile = () => (ui.dock.height - ui.tile.height) / 2;

/**
 * A pool of light falling from the bar's top edge, `reach` px to either side. The wave's crest goes on
 * in its light (dock/wave-window.tsx edgePool), which knows it by `name`: where its middle is across its
 * box once moved (`centre`, 0–1), how strong it is shown (`shown`, its style's opacity), and the
 * sliding plate it lies on (`plate`), which it moves and goes with.
 */
function Pool(props: { colour: RGB; alpha: number; reach: number; style: Style; name: string; centre?: number; shown?: number; plate?: string }) {
  const colour = onWhite() ? deep(props.colour) : props.colour;
  const { alpha } = props;
  return (
    <View
      ref={waveBar() ? edgePool(props.name, { colour: lit(colour, alpha), reach: props.reach, centre: props.centre ?? 0.5, shown: props.shown ?? 1, plate: props.plate }) : undefined}
      style={{
        position: "absolute",
        height: ui.dock.height,
        background: {
          type: "radial",
          at: { x: 0.5, y: 0 },
          size: [props.reach, ui.dock.height * POOL_DEEP],
          stops: [
            { color: lit(colour, alpha), offset: 0 },
            { color: lit(colour, alpha * POOL_MID), offset: POOL_AT },
            { color: lit(colour, 0), offset: 1 },
          ],
        },
        pointerEvents: "none",
        ...props.style,
      }}
    />
  );
}

/** How deep a pool falls, by the bar's height. */
export const POOL_DEEP = 0.85;
/** A pool's light, of its strength at its middle, at its middle stop. */
export const POOL_MID = 0.33;
export const POOL_AT = 0.45;

/** A lit stretch of the bar's top edge. */
const edge = (colour: RGB, alpha: number): Style => ({
  position: "absolute",
  height: devicePx(1),
  background: `linear-gradient(90deg, ${lit(colour, 0)}, ${lit(colour, alpha)}, ${lit(colour, 0)})`,
  pointerEvents: "none",
});

/** The colour the app in front lights the bar in, or null where it does not. */
export const appLight = (icon: string): RGB | null => (lightBar() && config.appLight ? iconColour(icon, ui.app.icon) : null);

/** That app's running mark. */
export const markLook = (colour: RGB): Style => ({ background: `rgb(${shade(colour).join(",")})` });

/** The plate of the app in front in its colour, lit from above. */
export function litAppPlate(colour: RGB): { radius: number; fill: Paint; edge: Paint } {
  return {
    radius: devicePx(10),
    fill: { colour, top: strong(0.15), bottom: strong(0.05) },
    edge: { colour: shade(colour), top: strong(0.24), bottom: strong(0.06) },
  };
}

/** What lies on that plate and travels with it: the light it casts, its mark, and a flash when the app has just opened. `plate`: the sliding plate's id, where it is one. */
export function AppLights(props: { colour: RGB; mark: boolean; opened: boolean; plate?: string }) {
  if (dockVertical()) return null;
  const { colour, plate } = props;
  const name = `${plate ?? ""}:${colour.join(",")}`;
  // Inside the plate's hairline border, which the box of an absolute child leaves out.
  const top = ui.app.plateOut - aboveTile() - 1;
  // Of its own width, around the plate's middle: the plate stretches on its way to another icon.
  const wide = (out: number): Style => ({ top, left: "50%", width: ui.app.plate - 2 + 2 * out, transform: { xPercent: -50 } });
  const width = ui.app.plate - 2 + 2 * 58;
  // It goes into the wave's crest (dock/wave-window.tsx edgeLine), which knows where it is by the plate's box.
  const cut = waveBar() ? edgeLine(`app-edge:${name}`, lit(shade(colour), 0.45), width / 2, plate) : null;
  const line = <View style={{ ...edge(shade(colour), 0.45), ...wide(58), ...(cut ? { background: cut.background } : {}) }} />;
  return (
    <>
      <Pool name={`app:${name}`} centre={0} plate={plate} colour={colour} alpha={0.14} reach={105} style={wide(88)} />
      {cut ? (
        <View ref={cut.ref} style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}>
          {line}
        </View>
      ) : (
        line
      )}
      {props.opened ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            radius: devicePx(9),
            background: lit(shade(colour), 0.18),
            opacity: 0,
            animation: { from: { opacity: 1 }, to: { opacity: 0 }, duration: 420, easing: "easeOut" },
            pointerEvents: "none",
          }}
        />
      ) : null}
      {props.mark ? <View style={{ position: "absolute", left: "30%", right: "30%", bottom: 0, height: devicePx(3), radius: devicePx(1), ...markLook(colour) }} /> : null}
    </>
  );
}

/** The light of the music's cover (or its player's icon) around it; fainter while paused. */
export function SongLight(props: { center: number }) {
  if (!lightBar() || !config.songLight || dockVertical() || !media.active) return null;
  const colour = media.art ? coverColour(media.art) : iconColour(playerPath(media.app), 28);
  const reach = 100;
  return (
    <Pool
      name="song"
      colour={colour ?? [255, 255, 255]}
      alpha={colour ? 0.14 : 0.06}
      reach={reach}
      shown={media.playing ? 1 : 0.35}
      style={{ top: -aboveTile(), left: props.center - reach, width: 2 * reach, opacity: media.playing ? 1 : 0.35, transition: { opacity: { duration: 300, easing: "easeOut" } } }}
    />
  );
}

/** `app`: key of the app whose icon it is on. */
const pointer = store({ x: 0, on: false, app: "" });
let stopWatching: (() => void) | undefined;

/** The pointer entered or left the icon of app `key`. */
export function pointerOnApp(key: string, on: boolean) {
  if (on) pointer.app = key;
  else if (pointer.app === key) pointer.app = "";
}

function pointerGone() {
  stopWatching?.();
  stopWatching = undefined;
  pearlPointerGone();
  wavePointer(null);
  if (pointer.on) pointer.on = false;
}

/** On the bar: follows the pointer along it, for the pearl's colours, the wave's crest and the pointer's light. */
export function pointerLightProps() {
  const pearl = pearlBar();
  const wave = waveBar();
  const light = !pearl && lightBar() && config.pointerLight && !dockVertical();
  if (!pearl && !wave && !light) return {};
  return {
    onPointerMove: (p: { x: number; y: number }) => {
      if (pearl) pearlPointer(p.x, p.y);
      if (wave) wavePointer(dockVertical() ? p.y : p.x);
      if (light) {
        pointer.x = p.x;
        pointer.on = true;
      }
      stopWatching ??= whenPointerGone(pointerGone);
    },
    onPointerLeave: pointerGone,
  };
}

/** How far the pointer's light reaches to either side of it. */
export const POINTER_REACH = 110;

/** A light on a light bar shows as Fluent's light reveal does: a soft ink line. */
const pointerLook = (): [RGB, number] => (onWhite() ? [[22, 26, 43], 0.12] : [[255, 255, 255], 0.28]);
const castsPointerLight = () => lightBar() && config.pointerLight && !dockVertical();

/** The pointer's light at its middle, or null where the bar casts none. */
export function pointerLightColour() {
  return castsPointerLight() ? lit(...pointerLook()) : null;
}

/** On the app in front that app's light is there already: both together reach further than either. */
function appLitHere() {
  const front = desktop.apps.find((a) => a.key === desktop.activeKey);
  return !!config.appLight && !spreading() && !!pointer.app && pointer.app === front?.key && !front.windows.some((w) => flashing(Number(w.hwnd)));
}

/** Whether the pointer's light is cast now (its strength fades to that). */
export const pointerLightShows = () => pointer.on && !appLitHere();

/** The pointer's light on the bar's top edge; on a wave's crest it goes where the crest is, as strong as the crest has it, and along its outline (dock/wave-window.tsx). */
export function PointerLight() {
  if (!castsPointerLight()) return null;
  const line: Style = { ...edge(...pointerLook()), top: 0, left: -POINTER_REACH, width: 2 * POINTER_REACH };
  if (waveLive()) {
    if (crestCut.shown.up) lightFollows();
    return (
      <View style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, pointerEvents: "none" }}>
        <View style={{ ...line, background: crestCut.light.background, opacity: crestCut.glow, transform: crestCut.at }} />
      </View>
    );
  }
  const lit = appLitHere();
  return (
    <View
      style={{
        ...line,
        opacity: pointer.on && !lit ? 1 : 0,
        transform: `translateX(${Math.round(pointer.x)}px)`,
        // Gives way as fast as the app's plate appears (SlidingPlate).
        transition: { opacity: { duration: lit ? 120 : 220, easing: "easeOut" }, transform: { duration: 60, easing: "easeOut" } },
      }}
    />
  );
}
