import { Row, Text, type AppHandle, type Child } from "@tarve/core";
import { devicePx, numeric, ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { DockWindow } from "../../../native/dock-window";
import { stepVolume, wheelNotchDelta } from "../../../native/status";
import { Tile } from "../../ui";

/**
 * The wheel over dock node `nodeId` steps the speaker's volume, one step a notch, as over the Windows 11
 * taskbar's speaker. Partial notches (fine-grained wheels) add up until a whole one, as WHEEL_DELTA does.
 */
export function volumeWheel(ctx: { readonly app: AppHandle; onDispose(fn: () => void): void }, nodeId: string) {
  let notches = 0;
  let off: (() => void) | null = null;
  let disposed = false;
  // The app handle is set right after the first render.
  queueMicrotask(() => {
    if (disposed) return;
    off = ctx.app.onEvent((event) => {
      if (event.type !== "pointer" || event.phase !== "wheel" || !event.deltaY) return;
      const dock = DockWindow.handle();
      if (!dock || !DockWindow.pointerOn(nodeId)) return;
      const delta = event.deltaY / wheelNotchDelta();
      if (Math.sign(delta) !== Math.sign(notches)) notches = 0;
      notches += delta;
      // Wheel up (negative deltaY) raises the volume.
      for (; Math.abs(notches) >= 1; notches -= Math.sign(notches)) stepVolume(dock, notches < 0);
    });
  });
  ctx.onDispose(() => {
    disposed = true;
    off?.();
  });
}

/** Segoe Fluent Icons (Segoe MDL2 Assets before Windows 11): the glyphs the taskbar and quick settings draw. */
export const FONT = "Segoe Fluent Icons, Segoe MDL2 Assets";

export const G = {
  volumeMute: 0xe74f,
  volume: [0xe992, 0xe993, 0xe994, 0xe995],
  mic: 0xe720,
  micOff: 0xec54,
  brightness: 0xe706,
  dim: 0xec8a,
  sun: 0xe706,
  moon: 0xe708,
  bell: 0xea8f,
  desktop: 0xe7f4,
  keyboard: 0xe765,
  snip: 0xe8c6,
  recycle: 0xe74d,
  photo: 0xeb9f,
  next: 0xe893,
  minus: 0xe738,
  plus: 0xe710,
  settings: 0xe713,
} as const;

/**
 * The default glyph size: 16 px as the taskbar draws its tray glyphs on the 48 px bar, growing with
 * taller bars (19 px at 64) so the glyph keeps its share of the tile, on whole device pixels.
 */
export const glyphSize = () => devicePx(Math.max(16, Math.round(ui.tile.height * 0.36)));

export function Glyph(props: { code: number; size?: number; color?: string }) {
  return (
    <Text size={props.size ?? glyphSize()} color={props.color ?? ui.text} style={{ fontFamily: FONT, lineHeight: 1 }}>
      {String.fromCharCode(props.code)}
    </Text>
  );
}

/** Speaker glyph by level, as the taskbar's (Volume0-3, Mute). */
export function volumeGlyph(level: number, muted: boolean) {
  if (muted) return G.volumeMute;
  return level === 0 ? G.volume[0] : level <= 33 ? G.volume[1] : level <= 66 ? G.volume[2] : G.volume[3];
}

export function Percent(props: { value: number; color?: string }) {
  return (
    <Text size={ui.tile.lines.primary} weight={600} color={props.color ?? ui.text} style={{ ...numeric }}>
      {`${Math.round(props.value)}%`}
    </Text>
  );
}

/** A square tile with one glyph: the shape of the taskbar's own single-action buttons. */
export function GlyphTile(props: { code: number; color?: string; onClick: () => void; tipId: string; tip: () => string[]; preview: boolean; panelHover?: (on: boolean) => void }) {
  return (
    <HoverTip id={props.tipId} tip={props.tip} panelHover={props.panelHover} disabled={props.preview}>
      <Tile width={ui.tile.height} padding={0} style={{ justify: "center" }} onClick={props.preview ? undefined : props.onClick}>
        <Glyph code={props.code} color={props.color} />
      </Tile>
    </HoverTip>
  );
}

export function Labeled(props: { children: Child }) {
  return <Row style={{ align: "center", gap: 8 }}>{props.children}</Row>;
}

export const fluent = (code: number) => ({ fluent: code });
