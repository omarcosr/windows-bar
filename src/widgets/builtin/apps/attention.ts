import type { Style } from "@tarve/core";
import { config, glassBar } from "../../../config";
import { devicePx, litPlate, ui, onWhite } from "../../../theme";
import { stillMotion } from "../../../motion";
import { taskbarPrefs } from "../../../services/taskbar-prefs";

/** A "#rgb" or "#rrggbb" colour (the # optional) as "#rrggbb", or undefined when it is not one. */
export function parseHexColor(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1]?.toLowerCase();
  if (!hex) return undefined;
  return "#" + (hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex);
}

/** The custom attention colour (config.attentionColor) as "#rrggbb". */
export function attentionColor(): string {
  if (config.attentionColor === "accent") return parseHexColor(taskbarPrefs.accent) ?? taskbarPrefs.accent;
  return parseHexColor(config.attentionColor) ?? "#ff99a4";
}

function withAlpha(hex: string, alpha: number) {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return hex + a.toString(16).padStart(2, "0");
}

/** The attention look built from the custom options (config.attention*). */
function customAttentionLook(): AttentionLook {
  const color = attentionColor();
  const effect = config.attentionEffect;
  const border = config.attentionBorder === "thick" ? 2 : config.attentionBorder === "thin" ? 1 : 0;
  const lit: Style = {
    background: withAlpha(color, (Number(config.attentionPlateIntensity) || 0) / 100),
    ...(border ? { borderWidth: border, borderColor: withAlpha(color, 0.55) } : {}),
  };
  const duration = Math.max(100, Number(config.attentionSpeed) || 840);
  const plate: Style | null =
    effect === "none"
      ? null
      : effect === "steady"
        ? lit
        : {
            ...lit,
            animation:
              effect === "pulseThenLit"
                ? { from: { opacity: 0.35 }, duration, iterations: 6, direction: "alternate", easing: "easeInOut" }
                : { from: { opacity: 0 }, duration, iterations: "infinite", direction: "alternate", easing: "easeInOut" },
          };
  return {
    plate,
    rowPlate: plate,
    pill: color,
    pillLength: config.attentionPillLength === "standard" ? devicePx(16, true) : devicePx((ui.app.plate * 31) / 40, true),
    glyph: color,
  };
}

interface AttentionLook {
  /** The plate behind the icon; null leaves the pill alone to mark the app. */
  plate: Style | null;
  /** The plate of a window's own button. */
  rowPlate: Style | null;
  pill: string;
  pillLength: number;
  /** The overflow button's glyph while one of the apps behind it asks. */
  glyph: string;
}

/**
 * How an app asking for attention is marked (config.attentionStyle). "windows" as measured on the
 * Windows 11 taskbar (dark theme): a #7F434A plate that pulses every 1.68 s for as long as the app
 * asks, no border, and a #FF99A4 pill 31 px long under its 40 px plate.
 */
export function attentionLook(): AttentionLook {
  const look = shaped();
  if (!stillMotion()) return look;
  // With Windows' animations off the plate stays lit, as Windows' own flashing button does.
  const still = (plate: Style | null) => (plate?.animation ? { ...plate, animation: undefined } : plate);
  return { ...look, plate: still(look.plate), rowPlate: still(look.rowPlate) };
}

function shaped(): AttentionLook {
  const look = plainAttentionLook();
  if (onWhite() && config.attentionStyle === "windows") Object.assign(look, { pill: "#c4314b", glyph: "#c4314b" });
  // The custom look is the user's own, on glass too.
  if (!glassBar() || !look.plate || config.attentionStyle === "custom") return look;
  // On glass the plate is a light of that colour, which breathes a few times and stays lit.
  const [r, g, b] = (parseHexColor(look.pill) ?? "#ff99a4").slice(1).match(/../g)!.map((h) => parseInt(h, 16));
  const plate: Style = {
    ...litPlate(1.4, `${r},${g},${b}`),
    ...(look.plate.animation
      ? { animation: { from: { opacity: 0.25 }, duration: (look.plate.animation as { duration?: number }).duration ?? 840, iterations: 5, direction: "alternate" as const, easing: "easeInOut" as const } }
      : {}),
  };
  return { ...look, plate, rowPlate: plate };
}

function plainAttentionLook(): AttentionLook {
  if (config.attentionStyle === "custom") return customAttentionLook();
  if (config.attentionStyle === "orange") {
    const rowPlate: Style = { background: "rgba(247,99,12,0.32)", borderWidth: 1, borderColor: "rgba(247,99,12,0.55)" };
    return {
      // Pulses a few times, then stays lit, like the taskbar's flashing button.
      plate: { ...rowPlate, animation: { from: { opacity: 0.35 }, duration: 600, iterations: 6, direction: "alternate", easing: "easeInOut" } },
      rowPlate,
      pill: "#f7630c",
      pillLength: devicePx(16, true),
      glyph: "#ff9f0a",
    };
  }
  const plate: Style = {
    background: "#7f434a",
    animation: { from: { opacity: 0 }, duration: 840, iterations: "infinite", direction: "alternate", easing: "easeInOut" },
  };
  return { plate, rowPlate: plate, pill: "#ff99a4", pillLength: devicePx((ui.app.plate * 31) / 40, true), glyph: "#ff99a4" };
}

/** How the icon of an app asking for attention moves (custom attention only): a style for a box around the icon. */
export function attentionMotion(attention: boolean): Style {
  if (!attention || config.attentionStyle !== "custom" || stillMotion()) return {};
  if (config.attentionMotion === "bounce") {
    return { animation: { from: { transform: { y: -devicePx(4) } }, to: { transform: { y: 0 } }, duration: 420, iterations: 6, direction: "alternate", easing: "easeInOut" } };
  }
  if (config.attentionMotion === "shake") {
    return { animation: { from: { transform: { rotate: -5 } }, to: { transform: { rotate: 5 } }, duration: 130, iterations: 7, direction: "alternate", easing: "easeInOut" } };
  }
  return {};
}
