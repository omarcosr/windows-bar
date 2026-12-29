import { Circle, Image, Path, Polyline, Pressable, Row, Svg, SvgRect, Text, View, component, layoutText, signal, type Child, type DraggableProps, type DropTargetProps, type Style } from "@tarve/core";
import { Fragment } from "@tarve/core/jsx-runtime";
import { COMPACT_PAD, devicePx, lightMode, litPlate, numeric, ui, veil, onWhite } from "../theme";
import { elastic, motionMs, move } from "../motion";
import { config, glassBar, type GlowColor, type HoverEffect } from "../config";
import { dockEdge, dockVertical, taskbarPrefs } from "../services/taskbar-prefs";
import { HoverTip, hideTip, hoverTip, tipName } from "../menu/hover-tip";
import { hidePeek } from "../menu/widget-peek";
import { toggleDockMenu, type DockMenuSpec } from "../menu/dock-menu";
import { fullForm } from "./form";
import { formatDatePicture, formatTime } from "../native/locale-format";
import { tileDragProps } from "../dock/state";
import { glassUi } from "../glass/state";
import { systemScale } from "../native/shell-icon";
import { litPicture, litSlices, type Lit, type Paint } from "./lit-picture";

import { t, language, latinLength, UI_FONT } from "../i18n";
/**
 * The graphite card every dock widget sits on. Its content is one row, centred vertically, padded
 * 10 px on both sides (8 px on the left when it starts with a round icon or ring: `lead="round"`).
 *
 * With `onClick` it answers the pointer like a Windows 11 taskbar button: a lighter fill on hover
 * (a lighter or darker shade of a tile's own colour), dimmed while pressed, the hand cursor. Without one it
 * draws no hover at all (no affordance where a click does nothing). `tip` shows the dock's hover tip
 * (the taskbar's info popup) after a moment: the lines that explain what the numbers are.
 */
export function Tile(props: {
  width?: number;
  padding?: Style["padding"];
  /** "round": the tile starts with a round icon or ring, which sits 8 px from the edge. */
  lead?: "round";
  background?: string;
  gap?: number;
  onClick?: () => void;
  onContextMenu?: () => void;
  /** The hover tip: `id` unique in the dock (use the instance id), `lines` read while it shows. */
  tip?: { id: string; lines: () => string[] };
  /** The panel the click opens, also on hover when its look says so (menu/panel.tsx panelHover); undefined: none. */
  panelHover?: (on: boolean) => void;
  /** The gallery preview: no tip. */
  preview?: boolean;
  /**
   * On a side edge: "full" keeps everything the tile shows, stacked (the taskbar's own items:
   * tray, status icons, clock, language); by default the tile is minimal (see minimalTree) and
   * the dock shows the whole widget beside it on hover (menu/widget-peek.tsx).
   */
  side?: "full";
  /** The minimal tile's icon (a tool's mark, see brand-icons.tsx) instead of the tile's first element. */
  icon?: Child;
  /** The data under the minimal tile's icon: the percentage, the count, the balance; or lines of it (timeValue). */
  value?: string | ColumnLines;
  valueColor?: string;
  style?: Style;
  children?: Child;
}) {
  // Joined widgets sit on one shared card (the dock draws it); a tile with its own colour keeps it.
  // On a bar of glass the glass is the card.
  const inDock = !props.preview && !fullForm();
  const joined = config.joinWidgets === true || (inDock && glassBar());
  // On a side edge the dock's own tiles take their compact form (see compactTile); the gallery's
  // previews and the hover peek keep the full one.
  const compact = compactView(!!props.preview);
  const minimal = compact && props.side !== "full";
  // A minimal tile's details are the peek; the peek itself shows no tips over it.
  const tip = props.preview || minimal || fullForm() ? undefined : props.tip;
  // A minimal tile with its own icon sits on the dock's tile colour (a white calendar page would hide it).
  const own_bg = minimal && props.icon ? undefined : props.background;
  const value = typeof props.value === "string" ? { lines: [props.value], size: VALUE.size } : props.value;
  // A value in two lines under its icon (a 12-hour time too wide for the column) takes more than the square.
  const style: Style = compact ? compactTile(own_bg ?? (joined ? "rgba(0,0,0,0)" : ui.tile.background), joined, minimal, !!props.icon && (value?.lines.length ?? 0) > 1) : {
    width: props.width,
    height: ui.tile.height,
    radius: ui.tile.radius,
    background: props.background ?? (joined ? "rgba(0,0,0,0)" : ui.tile.background),
    borderWidth: joined ? 0 : 1,
    borderColor: ui.tile.border,
    padding: props.padding ?? { left: props.lead === "round" ? ui.tile.inset.round : ui.tile.inset.side, right: ui.tile.inset.side },
    gap: props.gap ?? 8,
    direction: "row",
    align: "center",
    overflow: "hidden",
    // One line per text (inherited): a tile is a single row, and a label that wrapped to a second
    // line pushed the rows under it out of the tile ("demo" tags, reset times, model names).
    whiteSpace: "nowrap",
    shrink: 0,
  };
  // A widget's own sizes and padding are made for the row; the compact tile keeps its own.
  const own = compact ? withoutBox(props.style) : props.style;
  const valueLine = (line: string | undefined) =>
    line ? (
      <Text size={value!.size} weight={VALUE.weight} color={props.valueColor ?? ui.text} style={{ ...numeric, lineHeight: 1 }}>
        {line}
      </Text>
    ) : null;
  const children = minimal
    ? props.icon
      ? compactTree(
          <View style={{ align: "center", gap: 3 }}>
            {props.icon}
            {valueLine(value?.lines[0])}
            {valueLine(value?.lines[1])}
          </View>,
        )
      : minimalTree(props.children)
    : compact
      ? compactTree(props.children)
      : props.children;
  // Without its tip (a minimal tile) the dock's tile keeps the id: a panel opened from it is anchored to it.
  const panelHover = inDock ? props.panelHover : undefined;
  const hovering = tip || panelHover
    ? (hovered: boolean) => {
        if (tip) hoverTip(tip.id, tip.lines, hovered);
        panelHover?.(hovered);
      }
    : undefined;
  const hoverProps = hovering ? { onPointerMove: () => hovering(true), onPointerLeave: () => hovering(false) } : {};
  // Its name is its tip's first line, as the taskbar's buttons are named by their tooltips.
  const named = inDock && props.tip ? { "aria-label": tipName(props.tip.lines) } : {};
  const tipProps = tip ? { id: tip.id, ...named, ...hoverProps } : inDock && props.tip ? { id: props.tip.id, ...named, ...hoverProps } : hoverProps;
  if (!props.onClick && !props.onContextMenu)
    return (
      <View {...tipProps} style={{ ...style, ...own }}>
        {children}
      </View>
    );
  const clickable = !!props.onClick;
  // In the dock the tile carries its widget when dragged, as the widget's slot does elsewhere.
  const drag = inDock ? tileDragProps() : {};
  const onClick = props.onClick
    ? () => {
        hideTip();
        hidePeek();
        props.onClick!();
      }
    : undefined;
  const edged = inDock && !!style.borderWidth;
  const lit = clickable ? <HoverLight radius={ui.tile.radius - (Number(style.borderWidth) || 0)} over={props.background} part={edged ? "fill" : undefined} /> : null;
  if (clickable && inDock) {
    // As the taskbar's clock: the bar's whole height (HitReach) and the tile's square corners take the
    // pointer. The rounded, clipping card is a child, so its corners and clip do not cut them away.
    return (
      <Pressable
        {...tipProps}
        {...drag}
        {...dockButton}
        onClick={onClick}
        onContextMenu={props.onContextMenu}
        style={{
          position: "relative",
          shrink: 0,
          radius: 0,
          group: true,
          cursor: "pointer",
          active: { opacity: 0.8 },
          transition: { opacity: { duration: 90, easing: "easeOut" } },
        }}
      >
        <HitReach
          height={compact ? compactTileWidth() : ui.tile.height}
          onClick={onClick}
          onContextMenu={props.onContextMenu}
          onHover={hovering}
          drag={drag}
        />
        <HoverGlow radius={ui.tile.radius} />
        <View style={{ ...style, ...own }}>
          {lit}
          {children}
        </View>
        {edged ? <HoverLight radius={ui.tile.radius} over={props.background} part="line" /> : null}
      </Pressable>
    );
  }
  return (
    <Pressable
      {...tipProps}
      {...drag}
      {...dockButton}
      onClick={onClick}
      onContextMenu={props.onContextMenu}
      style={{
        ...style,
        // The hand and the press feedback only where a left click does something.
        cursor: clickable ? "pointer" : "default",
        group: true,
        active: clickable ? { opacity: 0.8 } : undefined,
        transition: { opacity: { duration: 90, easing: "easeOut" } },
        // A widget's own hover/active (style) wins over the defaults above.
        ...own,
      }}
    >
      {clickable ? <HoverGlow radius={ui.tile.radius} /> : null}
      {lit}
      {children}
    </Pressable>
  );
}

/**
 * The click of a dock button that opens a menu (`spec`) from node `anchor`, its id: a second click
 * on that button puts the menu away, as the taskbar's flyouts. Every menu a left click opens goes
 * through here.
 */
export function menuClick(anchor: string, spec: () => DockMenuSpec & { id: string }) {
  return () => toggleDockMenu(spec(), anchor);
}

/**
 * The compact tile of a dock on a side edge, the way Windows draws its vertical taskbar: as wide
 * as the bar's tiles, its content (icon, ring, the number) stacked and centred, as tall as it needs.
 * Text that is still wider is cut at the tile's edge.
 */
function compactTile(background: string, joined: boolean, minimal: boolean, tall = false): Style {
  return {
    width: compactTileWidth(),
    // Minimal: a square, like the app icons' slots around it; `tall`, at least one.
    ...(minimal ? (tall ? { minHeight: compactTileWidth() } : { height: compactTileWidth() }) : { minHeight: ui.tile.height }),
    radius: ui.tile.radius,
    background,
    borderWidth: joined ? 0 : 1,
    borderColor: ui.tile.border,
    padding: { top: 6, bottom: 6, left: 2, right: 2 },
    gap: 3,
    direction: "column",
    align: "center",
    justify: "center",
    overflow: "hidden",
    whiteSpace: "nowrap",
    shrink: 0,
  };
}

/**
 * The tile's content for the compact tile, rewritten before it renders (elements are plain
 * { type, props } until then): Lines, Meter and Sparkline get `compact` (the value alone; tracks
 * and charts no wider than the tile); rows become centred columns, so what sat side by side
 * stacks; a box wider than the tile narrows to it; text ends in an ellipsis at the tile's edge
 * instead of being cut through a letter. Components a widget defines itself are left as they are.
 */
function compactTree(node: Child): Child {
  if (Array.isArray(node)) return node.map((n) => compactTree(n as Child)) as Child;
  if (!node || typeof node !== "object" || !("type" in node)) return node;
  const vnode = node as { type: unknown; props: Record<string, unknown>; key?: unknown };
  const props = vnode.props ?? {};
  const kids = props.children === undefined ? undefined : compactTree(props.children as Child);
  const next: Record<string, unknown> = { ...props, ...(kids !== undefined ? { children: kids } : {}) };
  let type = vnode.type;
  const room = compactWidth();
  const style = (props.style ?? {}) as Style;
  if (type === Lines || type === Meter || type === Sparkline) next.compact = true;
  else if (type === Text) {
    next.style = { ...style, maxWidth: room, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "center" };
    const text = typeof props.children === "string" || typeof props.children === "number" ? String(props.children) : null;
    const size = typeof props.size === "number" ? props.size : 13;
    const sized = columnSize(text, size);
    if (sized !== size) next.size = sized;
  } else if (type === Row || type === View || type === Pressable) {
    const row = type === Row || style.direction === "row";
    const wide = typeof style.width === "number" && style.width > room;
    if (row || wide) {
      if (type === Row) type = View;
      next.style = {
        ...style,
        ...(row ? { direction: "column", align: "center", gap: Math.min(2, Number(style.gap ?? 2)) } : {}),
        ...(wide ? { width: room } : {}),
      };
    }
  }
  return { ...vnode, type, props: next } as unknown as Child;
}

/**
 * The type compactTree gives a text of `size` px in the compact tile: smaller where it would not fit
 * the tile (about 0.58 em a character), down to 8 px; past that it ends in an ellipsis.
 */
function columnSize(text: string | null, size: number) {
  const room = compactWidth();
  const fit = text ? Math.floor(room / (Math.max(1, latinLength(text)) * 0.58)) : size;
  const capped = size > 13 ? Math.max(13, Math.min(size, Math.round(room * 0.4))) : size;
  return Math.min(capped, fit) !== size ? Math.max(8, Math.min(capped, fit)) : size;
}

/** The type of the data under a minimal tile's icon (Tile `value`). */
const VALUE = { size: 11, weight: 700 } as const;

/** Lines one under another in a compact tile, each in the type the longest of them gets there. */
export type ColumnLines = { lines: string[]; size: number };

/**
 * A time as a side-edge column's tile draws it: whole where it fits the tile in the type compactTree
 * gives it, as the renderer lays it out; else its digits and its day period ("1:31" over "AM", "오후"
 * over "1:31"), in the order they are read, as Windows' narrow vertical taskbar wraps its clock.
 * `bare` is the time without its day period: the same for a 24-hour time, which stays whole. `size`
 * and `weight` as the time is drawn, in tabular figures.
 */
export function columnTime(time: string, bare: string, size: number, weight: number): ColumnLines {
  const at = bare === time ? -1 : time.indexOf(bare);
  if (at < 0) return { lines: [time], size };
  const layout = layoutText(time, { style: { fontFamily: UI_FONT, fontSize: columnSize(time, size), fontWeight: weight, ...numeric, whiteSpace: "nowrap" } });
  const width = layout.width;
  layout.free();
  if (width <= compactWidth()) return { lines: [time], size };
  const before = time.slice(0, at).trim();
  const lines = before ? [before, bare] : [bare, time.slice(at + bare.length).trim()];
  return { lines, size: Math.min(...lines.map((line) => columnSize(line, size))) };
}

/** Windows' short time of `d` as a Tile's `value`: in a minimal tile, in the lines columnTime gives it. */
export function timeValue(d: Date): string | ColumnLines {
  const time = formatTime(d);
  return compactView(false) ? columnTime(time, formatTime(d, { marker: false }), VALUE.size, VALUE.weight) : time;
}

/**
 * The minimal tile of a side-edge dock: its first element alone (the icon, ring, badge or the
 * time), in its compact form; the rest is in the hover peek.
 */
function minimalTree(node: Child): Child {
  const first = (n: Child): Child => {
    if (Array.isArray(n)) {
      for (const item of n) {
        const hit = first(item as Child);
        if (hit !== null && hit !== undefined && hit !== false) return hit;
      }
      return null;
    }
    if (n === null || n === undefined || n === false || n === true || n === "") return null;
    if (typeof n === "object" && "type" in n && ((n as { type: unknown }).type === Fragment || (n as { type: unknown }).type === "fragment")) return first((n as { props: { children?: Child } }).props.children);
    // A row lays things side by side (art, then title and artist): its first one is the essential.
    // A column (the time over the date) stays whole.
    if (typeof n === "object" && "type" in n) {
      const v = n as { type: unknown; props: { style?: Style; children?: Child } };
      if (v.type === Row || ((v.type === View || v.type === Pressable) && v.props.style?.direction === "row")) {
        const inner = first(v.props.children);
        // A pressable row keeps its press (the media tile's click) around the one element.
        if (inner !== null) return v.type === Pressable ? ({ ...v, props: { ...v.props, children: inner } } as unknown as Child) : inner;
      }
    }
    return n;
  };
  return compactTree(first(node));
}

/** A widget's style without the box it sets for the row (size, padding, direction). */
function withoutBox(style: Style | undefined): Style | undefined {
  if (!style) return style;
  const { width: _w, height: _h, minWidth: _mw, padding: _p, direction: _d, gap: _g, ...rest } = style as Style & Record<string, unknown>;
  return rest as Style;
}

/**
 * A calendar's mark for the minimal tile of a side-edge dock: the weekday over the day of the
 * month, in Windows' own weekday abbreviation.
 */
export function DayMark(props: { now?: Date }) {
  const now = props.now ?? new Date();
  return (
    <View style={{ align: "center", gap: 0 }}>
      <Text size={9} weight={700} color={ui.red} style={{ lineHeight: 1.1, textTransform: "uppercase" }}>
        {formatDatePicture(now, "ddd", language).replace(/\.$/, "")}
      </Text>
      <Text size={16} weight={700} color={ui.text} style={{ ...numeric, lineHeight: 1.1 }}>
        {String(now.getDate())}
      </Text>
    </View>
  );
}

/**
 * Whether a widget draws its compact form: in the dock (not a gallery preview) on a side edge,
 * where its tile is as wide as the bar's tiles. Widgets show the essential there: icon and number.
 */
export function compactView(preview: boolean) {
  return !preview && !fullForm() && dockVertical();
}

/**
 * A compact tile's width: the side-edge bar less 3 px each side (the column's padding, see
 * Dock.tsx), so the time and numbers get the room Windows gives them on its 60 px vertical taskbar.
 */
export function compactTileWidth() {
  return ui.dock.height - 2 * COMPACT_PAD;
}

export { COMPACT_PAD };

/** Room inside a compact tile (see compactTile), for text, meters and charts. */
export function compactWidth() {
  return compactTileWidth() - 6;
}

/**
 * A slot's box from its length along the dock and its thickness across it: width x height in a
 * row, the other way round in the column of a side-edge dock.
 */
export function axisBox(along: number, across: number): { width: number; height: number } {
  return dockVertical() ? { width: across, height: along } : { width: along, height: across };
}

/**
 * Two text lines of a metric (label above, value below, or the reverse with `valueFirst`), on the
 * bar's line metrics (ui.tile.lines) so both always fit the tile from 40 to 80 px; numbers use
 * tabular figures so they do not jitter as they tick.
 */
export function Lines(props: {
  label: Child;
  value: Child;
  valueColor?: string;
  labelColor?: string;
  valueFirst?: boolean;
  align?: "start" | "end" | "center";
  width?: number;
  flex?: number;
  /** After the label, on its line: the DemoTag. */
  tag?: Child;
  /** In a compact tile (set by Tile, see compactTree). */
  compact?: boolean;
}) {
  const l = ui.tile.lines;
  // The compact tile of a side-edge dock shows the essential: the value alone, centred.
  if (props.compact) {
    return (
      <Text size={l.secondary} weight={650} color={props.valueColor ?? ui.text} style={{ ...numeric, lineHeight: l.lineHeight }}>
        {props.value}
      </Text>
    );
  }
  const labelText = (
    <Text size={l.secondary} weight={500} color={props.labelColor ?? ui.muted} style={{ ...numeric, lineHeight: l.lineHeight }}>
      {props.label}
    </Text>
  );
  const label = props.tag ? (
    <Row style={{ align: "center", gap: 4, minWidth: 0 }}>
      {labelText}
      {props.tag}
    </Row>
  ) : (
    labelText
  );
  const value = (
    <Text size={l.primary} weight={650} color={props.valueColor ?? ui.text} style={{ ...numeric, lineHeight: l.lineHeight }}>
      {props.value}
    </Text>
  );
  return (
    <View
      style={{
        direction: "column",
        gap: l.gap,
        justify: "center",
        align: props.align ?? "start",
        width: props.width,
        flex: props.flex,
        minWidth: 0,
        shrink: props.width ? 0 : 1,
      }}
    >
      {props.valueFirst ? value : label}
      {props.valueFirst ? label : value}
    </View>
  );
}

/** A line chart scaled into width x height with a dot on the latest value. */
export function Sparkline(props: { values: readonly number[]; width: number; height: number; color: string; compact?: boolean }) {
  const { values, height, color } = props;
  const width = props.compact ? Math.min(props.width, compactWidth()) : props.width;
  if (values.length < 2) return <View style={{ width, height }} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pad = 3;
  const pts = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (width - pad * 2);
    const y = pad + (1 - (v - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const last = pts[pts.length - 1]!;
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `M ${pts[0]![0]} ${height} L ${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L ")} L ${last[0]} ${height} Z`;
  return (
    <Svg width={width} height={height} viewBox={[0, 0, width, height]}>
      <Path d={area} fill={color} fill-opacity={0.14} stroke="none" />
      <Polyline points={line} fill="none" stroke={color} stroke-width={1.8} stroke-linejoin="round" stroke-linecap="round" />
      <Circle cx={last[0]} cy={last[1]} r={2.6} fill={color} stroke="none" />
    </Svg>
  );
}

/** A thin rounded progress track. */
export function Meter(props: { value: number; width: number; color?: string; height?: number; compact?: boolean }) {
  const h = props.height ?? 5;
  const width = props.compact ? Math.min(props.width, compactWidth()) : props.width;
  const fill = Math.max(0, Math.min(1, props.value)) * width;
  return (
    <View style={{ width, height: h, radius: h / 2, background: ui.track, overflow: "hidden", shrink: 0 }}>
      <View
        style={{
          width: Math.max(fill, h),
          height: h,
          radius: h / 2,
          background: props.color ?? ui.green,
          transition: { width: { duration: 400, easing: "easeOut" } },
        }}
      />
    </View>
  );
}

/**
 * Round icon button inside a widget: it grows a little under the pointer, the block's own hover (config.blockHover) stays the widget's. `quiet` has no disc.
 * `tip`: its own hover tip and name, where the widget's tip does not already cover it.
 */
export function RoundButton(props: { size?: number; background?: string; quiet?: boolean; tip?: { id: string; lines: () => string[] }; onClick: () => void; children: Child }) {
  const size = props.size ?? ui.tile.control;
  // On glass a lighter spot of it, not a disc laid over it.
  const bg = props.quiet ? veil(0) : props.background ?? (glassBar() || onWhite() ? veil(0.13) : "#2a2a2e");
  const button = (
    <Pressable
      {...dockButton}
      aria-label={props.tip ? tipName(props.tip.lines) : undefined}
      onClick={props.onClick}
      style={{
        width: size,
        height: size,
        radius: size / 2,
        background: bg,
        align: "center",
        justify: "center",
        cursor: "pointer",
        shrink: 0,
        position: "relative",
        ...(elastic() ? { transition: { transform: move(0, 300) } } : {}),
        hover: { transform: props.quiet ? "scale(1.12)" : "scale(1.06)" },
        active: elastic() ? { transform: "scale(0.82)" } : { opacity: 0.8 },
      }}
    >
      {props.children}
    </Pressable>
  );
  return props.tip ? (
    <HoverTip id={props.tip.id} tip={props.tip.lines} disabled={fullForm()}>
      {button}
    </HoverTip>
  ) : (
    button
  );
}

/** A media button's mark on a 14 unit grid; `px` gives a length of it that is whole device pixels at this size. */
function mediaMark(size: number, draw: (px: (units: number, even?: boolean) => number) => Child) {
  const side = devicePx(size, true);
  return (
    <Svg width={side} height={side} viewBox="0 0 14 14">
      {draw((units, even) => (devicePx((units * side) / 14, even) * 14) / side)}
    </Svg>
  );
}
export const glyphs = {
  play: (size: number, color: string = ui.text) =>
    mediaMark(size, () => <Path d="M4 2.6v8.8a.9.9 0 0 0 1.37.77l7.04-4.4a.9.9 0 0 0 0-1.54L5.37 1.83A.9.9 0 0 0 4 2.6Z" fill={color} stroke="none" />),
  pause: (size: number, color: string = ui.text) =>
    mediaMark(size, (px) => {
      const bar = { y: px(2), width: px(3), height: 14 - 2 * px(2), rx: 0.8, fill: color, stroke: "none" };
      const gap = px(2, true);
      return (
        <>
          <SvgRect x={7 - gap / 2 - bar.width} {...bar} />
          <SvgRect x={7 + gap / 2} {...bar} />
        </>
      );
    }),
  next: (size: number, color: string = ui.text) =>
    mediaMark(size, (px) => (
      <>
        <Path d="M2 3.2v7.6a.7.7 0 0 0 1.09.58l5.6-3.8a.7.7 0 0 0 0-1.16l-5.6-3.8A.7.7 0 0 0 2 3.2Z" fill={color} stroke="none" />
        <SvgRect x={14 - 2 * px(2)} y={px(2)} width={px(2)} height={14 - 2 * px(2)} rx={0.6} fill={color} stroke="none" />
      </>
    )),
  previous: (size: number, color: string = ui.text) =>
    mediaMark(size, (px) => (
      <>
        <Path d="M12 3.2v7.6a.7.7 0 0 1-1.09.58l-5.6-3.8a.7.7 0 0 1 0-1.16l5.6-3.8A.7.7 0 0 1 12 3.2Z" fill={color} stroke="none" />
        <SvgRect x={px(2)} y={px(2)} width={px(2)} height={14 - 2 * px(2)} rx={0.6} fill={color} stroke="none" />
      </>
    )),
};

/**
 * Four rounded squares, silver on graphite, like the lumabar start tile. With `gradient` (top-left to
 * bottom-right) one gradient runs across all four, as on the Windows 11 Start button; that one is
 * drawn as SVG bytes, since the Svg nodes take only plain fills.
 */
/** `fills`: it takes the size of the View around it, for a logo that View grows. */
export function WindowsLogo(props: { size: number; color?: string; gradient?: readonly [string, string]; fills?: boolean }) {
  const s = props.size;
  const fill = props.color ?? "#e9e9ee";
  const q = s * 0.44;
  const g = s - q * 2;
  if (props.gradient) {
    const [from, to] = props.gradient;
    const rect = (x: number, y: number) => `<rect x="${x}" y="${y}" width="${q}" height="${q}" rx="${s * 0.05}" fill="url(#g)"/>`;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}">` +
      `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${s}" y2="${s}"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>` +
      rect(0, 0) + rect(q + g, 0) + rect(0, q + g) + rect(q + g, q + g) +
      "</svg>";
    return <Image src={{ bytes: new TextEncoder().encode(svg), mediaType: "image/svg+xml", cacheKey: `winlogo:${s}:${from}:${to}` }} width={s} height={s} fit="fill" style={{ radius: 0, ...(props.fills ? { width: "100%", height: "100%" } : {}) }} />;
  }
  if (props.fills) {
    const pane = { position: "absolute", width: "44%", height: "44%", radius: s * 0.05, background: fill } as const;
    return (
      <View style={{ position: "relative", width: "100%", height: "100%" }}>
        <View style={{ ...pane, left: 0, top: 0 }} />
        <View style={{ ...pane, right: 0, top: 0 }} />
        <View style={{ ...pane, left: 0, bottom: 0 }} />
        <View style={{ ...pane, right: 0, bottom: 0 }} />
      </View>
    );
  }
  const square = (x: number, y: number) => <SvgRect x={x} y={y} width={q} height={q} rx={s * 0.05} fill={fill} stroke="none" />;
  return (
    <Svg width={s} height={s} viewBox={[0, 0, s, s]}>
      {square(0, 0)}
      {square(q + g, 0)}
      {square(0, q + g)}
      {square(q + g, q + g)}
    </Svg>
  );
}

export function Dot(props: { color: string; size?: number; width?: number }) {
  const size = props.size ?? 4;
  return (
    <View
      style={{
        width: props.width ?? size,
        height: size,
        radius: size / 2,
        background: props.color,
        transition: { width: { duration: 180, easing: "easeOut" } },
      }}
    />
  );
}

export function Spacer() {
  return <Row style={{ flex: 1 }} />;
}

/** A service's mark: a disc of its colour with its letter; `BADGE.lead` beside a two-row tile's rows, `BADGE.inline` on a title row. */
export const BADGE = { inline: 14, lead: 22 } as const;
export function Badge(props: { color: string; letter: string; size?: number; fg?: string }) {
  const size = props.size ?? BADGE.inline;
  return (
    <View style={{ width: size, height: size, radius: size / 2, background: props.color, align: "center", justify: "center", shrink: 0 }}>
      <Text size={Math.round(size * 0.62)} weight={800} color={props.fg ?? "#fff"} style={{ lineHeight: 1 }}>
        {props.letter}
      </Text>
    </View>
  );
}

/**
 * "demo" (sample data), the short error or "partial" after a title, on its line. It narrows and
 * goes before the title gives way: the name stays readable on a short tile.
 */
export function DemoTag(props: { demo: boolean; error?: string; partial?: string }) {
  const text = props.error || (props.demo ? t("widgets.demo") : props.partial);
  if (!text) return null;
  return (
    <Text size={10} color={props.error ? ui.danger : ui.faint} style={{ shrink: 1000, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
      {text}
    </Text>
  );
}

/** Every ring's diameter (progress, battery, loads, timers, heat): the tile less 5 px above and below, on even device pixels, so it grows with the bar. */
export function ringSize() {
  return devicePx(ui.tile.height - 10, true);
}

/** Whether `text` fits a side-edge column's tile at its smallest type, by compactTree's own measure (0.58 em a character, 8 px). */
const fitsColumn = (text: string) => latinLength(text) * 0.58 * 8 <= compactWidth();
/** The minimal tile's value: the first of `forms` (fullest first) that fits the column, else the last. */
export function columnValue(...forms: string[]) {
  return forms.find(fitsColumn) ?? forms[forms.length - 1]!;
}

export const hoverEffects: { value: HoverEffect; label: string }[] = [
  { value: "zoom", label: t("widgets.ui.zoom") },
  { value: "macos", label: "macOS" },
  { value: "wave", label: t("widgets.ui.wave") },
  { value: "lift", label: t("widgets.ui.lift") },
  { value: "glow", label: t("widgets.ui.glow") },
  { value: "highlight", label: t("widgets.ui.windowsHighlight") },
  { value: "none", label: t("widgets.ui.none") },
];

/**
 * The hover and press styles of a dock icon (apps, Start, tray), after config.hoverEffect:
 * zoom grows the icon a little, lift raises it, glow lights it in the accent colour, highlight
 * only tints its slot. Animated both ways.
 */
export const glowColors: { value: GlowColor; label: string; color: string | null }[] = [
  { value: "accent", label: t("widgets.ui.windowsAccent"), color: null },
  { value: "white", label: t("widgets.ui.white"), color: "#ffffff" },
  { value: "blue", label: t("widgets.ui.blue"), color: "#0a84ff" },
  { value: "purple", label: t("widgets.ui.purple"), color: "#bf5af2" },
  { value: "green", label: t("widgets.ui.green"), color: "#30d158" },
  { value: "orange", label: t("widgets.ui.orange"), color: "#ff9f0a" },
];

export function glowColor(): string {
  return glowColors.find((g) => g.value === config.glowColor)?.color ?? taskbarPrefs.accent;
}

const HEX = /^#[0-9a-f]{6}$/i;
const channels = (hex: string) => hex.slice(1).match(/../g)!.map((h) => parseInt(h, 16));

/** The hover of a widget or a tray icon (config.blockHover): its colour, and how strong it is there. */
function blockHover(over?: string) {
  const strength = Math.max(0.25, Math.min(2, Number(config.blockHoverIntensity ?? 100) / 100));
  // White on a white bar would not show: there it is the automatic one.
  const white = config.blockHoverColor === "white";
  const chosen = config.blockHoverColor === "auto" || (white && onWhite()) ? undefined : (glowColors.find((g) => g.value === config.blockHoverColor)?.color ?? taskbarPrefs.accent);
  // On a light colour of its own a lighter wash would not show.
  const [r, g, b] = over && HEX.test(over) ? channels(over) : [0, 0, 0];
  const dark = !chosen && r! * 0.2126 + g! * 0.7152 + b! * 0.0722 > 150;
  // Nor on the light bar's near-white tiles: there it greys them a little, as Windows 11's light controls do.
  const wash = !chosen && !dark && lightMode();
  const colour = chosen ? channels(chosen) : dark || wash ? [22, 26, 43] : [255, 255, 255];
  const base = chosen ? 0.18 : dark ? 0.08 : wash ? 0.06 : onWhite() ? 0.55 : 0.08;
  const at = (k: number) => Math.min(1, k * strength);
  return { a: (k: number) => `rgba(${colour},${at(k).toFixed(3)})`, lit: ([top, bottom]: readonly [number, number], own = colour): Paint => ({ colour: own, top: at(top), bottom: at(bottom) }), base, plain: !chosen && !dark && !wash, wash, ink: dark || wash, white: white && !!chosen };
}

/**
 * How strong the fill and the line of "plate" and "outline" are at their top and at their bottom: light
 * falls on them from above, as on the plate of the app in front, and on a pale ground their line is
 * the shade under them instead.
 */
const LIT = {
  dark: { plate: { fill: [0.15, 0.05], line: [0.26, 0.06] }, outline: { fill: [0.05, 0], line: [0.46, 0.1] } },
  white: { plate: { fill: [0.2, 0.08], line: [0.36, 0.09] }, outline: { fill: [0.07, 0], line: [0.62, 0.14] } },
  colour: { plate: { fill: [0.3, 0.12], line: [0.6, 0.18] }, outline: { fill: [0.1, 0], line: [0.85, 0.28] } },
  pale: { plate: { fill: [0.03, 0.08], line: [0.07, 0.2] }, outline: { fill: [0, 0.02], line: [0.14, 0.34] } },
} as const;

/** Fades in whole over the button (a `group`) it lies in: a colour fading in from none would pass through grey. */
const fadesIn = (): Style => {
  const duration = motionMs(Math.max(0, Math.min(600, Number(config.blockHoverSpeed ?? 140))));
  return {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    pointerEvents: "none",
    opacity: 0,
    transition: { opacity: { duration, easing: "easeOut" }, ...(elastic() ? { transform: move(duration, Math.max(260, duration * 2)) } : {}) },
    ...(elastic() ? { transform: "scale(0.9)" } : {}),
    groupHover: { opacity: 1, ...(elastic() ? { transform: "scale(1)" } : {}) },
  };
};

/** The hover's plate, behind what the button shows; `over` is the button's own colour, `inset` px it keeps from the button's top and bottom. A button with a border of its own clips what lies in it inside that: there the `part`s go apart, the "line" over the border from outside it. */
export function HoverLight(props: { radius: number; over?: string; inset?: number; part?: "fill" | "line" }) {
  const style = config.blockHover;
  if (style === "none" || style === "glow") return null;
  const { a, lit, base, plain, ink, white } = blockHover(props.over);
  const { part, inset = 0, radius } = props;
  if (style === "soft") return part === "line" ? null : <View style={{ ...fadesIn(), top: inset, bottom: inset, radius, background: a(base) }} />;
  const look = (): { fill: Paint | null; edge: Paint } => {
    // On a bar of white glass a plate is whiter still, over a shade of its own.
    if (plain && onWhite()) return style === "plate" ? { fill: lit([0.9, 0.55]), edge: lit([0.2, 0.42], SHADE) } : { fill: null, edge: lit([0.24, 0.6], SHADE) };
    const { fill, line } = LIT[ink ? "pale" : plain ? "dark" : white ? "white" : "colour"][style];
    return { fill: lit(fill), edge: lit(line) };
  };
  const { fill, edge } = look();
  return <LitHover inset={inset} radius={radius} ground={litGround(props.over)} fill={part === "line" ? null : fill} edge={part === "fill" ? null : edge} />;
}

/** The shade under a plate of white glass. */
const SHADE = [96, 110, 160];
/** About what the blocks of a dark and of a light bar show. */
const DARK_CARD = [44, 45, 50];
const PALE_CARD = [242, 243, 248];
/** What a lit box lies on in the dock (lit-picture.ts), on a block of the colour `over` or of none. */
export function litGround(over?: string): Lit["ground"] {
  if (over && HEX.test(over)) return channels(over);
  // On the bar of glass that is another window: the glass.
  if (!over && glassUi.refracting && glassUi.linear) return null;
  return onWhite() ? PALE_CARD : DARK_CARD;
}

/** That plate, drawn px by px (lit-picture.ts) once its size is known. */
const LitHover = component((_: { inset: number; radius: number; ground: readonly number[] | null; fill: Paint | null; edge: Paint | null }) => {
  const size = signal({ width: 0, height: 0 });
  return ({ inset, radius, ground, fill, edge }) => {
    const scale = systemScale();
    const [width, height] = [Math.round(size.value.width * scale), Math.round(size.value.height * scale)];
    return (
      <View
        style={{ ...fadesIn(), top: inset, bottom: inset }}
        onSize={({ borderBox }) => {
          if (borderBox.width !== size.value.width || borderBox.height !== size.value.height) size.value = { width: borderBox.width, height: borderBox.height };
        }}
      >
        {width > 0 && height > 0 && (fill || edge) ? (
          <Image src={litPicture({ width, height, radius: radius * scale, line: Math.max(1, scale), ground, fill, edge })} width={width / scale} height={height / scale} fit="fill" style={{ position: "absolute", left: 0, top: 0, radius: 0, pointerEvents: "none" }} />
        ) : null}
      </View>
    );
  };
});

/** "glow": light around the button, behind it. */
export function HoverGlow(props: { radius: number }) {
  if (config.blockHover !== "glow") return null;
  const { a, plain, wash } = blockHover();
  // White light would not show on a white bar: there it is a bright plate in a soft halo.
  const [plate, halo] = wash ? ["rgba(255,255,255,0.9)", veil(0.3)] : plain && onWhite() ? [a(0.8), veil(0.3)] : plain ? [a(0.1), a(0.3)] : [a(0.2), a(0.6)];
  return <View style={{ ...fadesIn(), radius: props.radius, background: plate, boxShadow: { blur: 12, color: halo } }} />;
}

/** Two-digit hex alpha for 0..1. */
const alpha = (a: number) =>
  Math.round(Math.max(0, Math.min(1, a)) * 255)
    .toString(16)
    .padStart(2, "0");

/**
 * A dock button's own props: it never keeps the keyboard, like the taskbar's buttons (Enter after a
 * click must not press it again), and it is still a button to UI Automation, which leaves a
 * Pressable that takes no focus out of its tree (with its name) unless its role says it is one.
 */
export const dockButton = { focusable: false, role: "button" } as const;

/**
 * The taskbar's buttons answer over the bar's whole height (Fitts's law: the pointer pushed against
 * the screen's bottom edge still hits the icon). A button in the dock is the tile's height, inside
 * the bar's padding: this transparent child reaches from the bar's top to its bottom edge and takes
 * the same press, right-click and hover. Place it as the button's first child (`position:
 * "relative"` button); `height` is the button's own height.
 *
 * Never move or shrink it, nor the button around it: Tarve hit-tests against a node as it is drawn,
 * so a lifted or shrunken HitReach loses the hover and the clicks on the screen's last pixel rows
 * and at the slot's edges. The effects go on the button's look instead (iconLook, pressLook).
 */
export function HitReach(props: {
  height: number;
  onClick?: () => void;
  onContextMenu?: () => void;
  onHover?: (hovered: boolean) => void;
  /**
   * The button's drag-and-drop props: the press lands on this child, and a drag only starts from
   * the pressed node (and drops reach the innermost target), so a draggable button passes them here too.
   */
  drag?: DraggableProps & DropTargetProps;
}) {
  const reach = Math.max(0, (ui.dock.height - props.height) / 2);
  if (!reach) return null;
  // Across the bar: up and down in a row, left and right in the column of a side-edge dock.
  const box = dockVertical() ? { left: -reach, right: -reach, top: 0, bottom: 0 } : { top: -reach, bottom: -reach, left: 0, right: 0 };
  return (
    <Pressable
      aria-hidden
      focusable={false}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
      onHover={props.onHover}
      {...props.drag}
      // Square: a Pressable's default radius also rounds the area it takes presses in, and its
      // corners are where the bar's edges meet the slot's sides.
      style={{ position: "absolute", ...box, radius: 0, cursor: "pointer" }}
    />
  );
}

/**
 * `magnified`: the icon sits in a magnifying row (Start and the apps), which draws the "macos"
 * effect itself; elsewhere (tray) "macos" falls back to a plain zoom.
 */
/**
 * The Windows 11 taskbar button's hover: a faint plate with a hairline edge, faded in. Drawn as
 * its own node behind the icon (`plate` box), shown when the pointer is over the button: the
 * button must be a `group`.
 */
export function windowsHoverPlate(): Style {
  const k = Math.max(0.25, Math.min(2, Number(config.hoverIntensity ?? 100) / 100));
  const ms = motionMs(Math.max(0, Math.min(600, Number(config.hoverSpeed ?? 120))));
  const small = elastic() ? { transform: "scale(0.7)" } : {};
  const full = elastic() ? { transform: "scale(1)" } : {};
  const grows = elastic() ? { transform: move(ms, Math.max(260, ms * 2)) } : {};
  if (glassBar()) return { ...litPlate(Math.min(1, 0.6 * k)), ...small, opacity: 0, transition: { opacity: { duration: ms, easing: "easeOut" }, ...grows }, groupHover: { opacity: 1, ...full } };
  const white = (a: number) => veil(Number(Math.min(0.3, a * k).toFixed(3)));
  return {
    background: veil(0),
    borderWidth: 1,
    borderColor: veil(0),
    ...small,
    transition: { background: { duration: ms, easing: "easeOut" }, borderColor: { duration: ms, easing: "easeOut" }, ...grows },
    groupHover: { background: white(0.06), borderColor: white(0.04), ...full },
  };
}

/** "highlight" draws the Windows 11 plate: buttons that have one (apps, Start) draw it themselves. */
export const windowsHighlight = () => config.hoverEffect === "highlight";

/** Away from the screen edge the dock sits on: up from the bottom, right from the left edge… */
const inward = (n: number) => ({ bottom: `translateY(-${n}px)`, top: `translateY(${n}px)`, left: `translateX(${n}px)`, right: `translateX(-${n}px)` })[dockEdge()];

export function iconHover(options?: { magnified?: boolean; plate?: boolean }): Style {
  const effect = config.hoverEffect ?? "zoom";
  // 1 is the default look; the slider goes from a quarter to twice as strong.
  const k = Math.max(0.25, Math.min(2, Number(config.hoverIntensity ?? 100) / 100));
  const ms = motionMs(Math.max(0, Math.min(600, Number(config.hoverSpeed ?? 170))));
  const transition: Style["transition"] = {
    transform: move(ms, Math.max(260, ms * 2)),
    background: { duration: ms, easing: "easeOut" },
    boxShadow: { duration: Math.round(ms * 1.2), easing: "easeOut" },
  };
  const active = config.pressEffect === false ? undefined : { transform: "scale(0.9)" };
  const px = (n: number) => Math.round(n * k * 10) / 10;
  // On glass a zoomed icon stays in the middle of its plate.
  const centred = glassBar() && !!options?.plate;
  if ((effect === "macos" || effect === "wave") && options?.magnified) return { active };
  if (effect === "highlight" && options?.plate) return { active };
  switch (effect) {
    case "macos":
    case "wave":
    case "zoom":
      return { transition, hover: { transform: `${centred ? "" : `${inward(px(2))} `}scale(${(1 + 0.14 * k).toFixed(3)})` }, active };
    // Resting at the same colour, clear: from no background at all it would fade through black.
    case "lift":
      return {
        transition,
        background: veil(0),
        boxShadow: { y: px(6), blur: px(12), color: "#00000000" },
        hover: {
          transform: inward(px(4)),
          background: veil(Number((0.05 * k).toFixed(3))),
          boxShadow: { y: px(6), blur: px(12), color: `#000000${alpha(0.5 * k)}` },
        },
        active,
      };
    case "glow":
      return {
        transition,
        background: veil(0),
        boxShadow: { blur: px(16), spread: -2, color: `${glowColor()}00` },
        hover: {
          background: veil(Number((0.08 * Math.min(k, 1.5)).toFixed(3))),
          boxShadow: { blur: px(16), spread: -2, color: `${glowColor()}${alpha(0.53 * Math.min(k, 1.8))}` },
        },
        active,
      };
    case "highlight":
      // Buttons without a plate of their own: the Windows 11 plate's tint over the whole button.
      return { transition, radius: devicePx(8), background: veil(0), hover: { background: veil(Number(Math.min(0.2, 0.06 * k).toFixed(3))) }, active };
    default:
      return { active };
  }
}

/**
 * iconHover for a dock button's look: a box over the button's content that the pointer passes
 * through, showing the effect while the button (`group: true`) is hovered. Tarve hit-tests a node
 * as drawn, so on the button itself a lift would move its hit area off the screen's last rows and
 * a zoom over its neighbours' edges. The press is pressLook's.
 */
export function iconLook(options?: { magnified?: boolean; plate?: boolean }): Style {
  const { hover, active: _press, ...look } = iconHover(options);
  return { ...look, pointerEvents: "none", ...(hover ? { groupHover: hover } : {}) };
}

/**
 * iconHover's press, for the icon inside a dock button (`group: true`) while the button or its
 * HitReach is held: the icon shrinks, as on the taskbar, while the button keeps its size.
 */
export function pressLook(): Style {
  const press = iconHover().active;
  if (!elastic()) return press ? { groupActive: press } : {};
  // It squashes and springs back; "highlight", which moves only the plate, lifts it a little too.
  return {
    transform: { scale: 1 },
    transition: { transform: move(0, 300) },
    ...(windowsHighlight() ? { groupHover: { transform: { scale: 1 + 0.16 * Math.min(1.5, (Number(config.hoverIntensity) || 100) / 100) } } } : {}),
    ...(press ? { groupActive: { transform: { scaleX: 1.02, scaleY: 0.82 } } } : {}),
  };
}

/** How a plate behind an icon looks: a style, or lit from above, drawn px by px (lit-picture.ts). */
export type PlateLook = { style: Style; lit?: undefined } | { lit: Lit & { radius: number }; style?: undefined };

/** Its box's style: a lit one keeps the border's place, which what lies on the plate counts from. */
const plateStyle = (look: PlateLook): Style => look.style ?? { radius: look.lit.radius, borderWidth: 1, borderColor: "rgba(0,0,0,0)" };

/** A lit plate `height` high over all of the box it lies in, whose border it covers, as wide as that is at each moment. */
function LitPlate(props: { lit: Lit & { radius: number }; height: number; style?: Style }) {
  const { radius, ...paints } = props.lit;
  const scale = systemScale();
  const end = Math.ceil(radius * scale) + 2;
  const [left, middle, right] = litSlices({ ...paints, width: 2 * end + 2, height: Math.round(props.height * scale), radius: radius * scale, line: Math.max(1, scale) });
  const side = end / scale;
  const box = { position: "absolute", top: 0, bottom: 0 } as const;
  const fills = { width: "100%", height: "100%", radius: 0 } as const;
  return (
    <View style={{ position: "absolute", left: -1, right: -1, top: -1, bottom: -1, pointerEvents: "none", ...props.style }}>
      <View style={{ ...box, left: 0, width: side }}><Image src={left} width={side} height={props.height} fit="fill" style={fills} /></View>
      <View style={{ ...box, left: side, right: side }}><Image src={middle} width={side} height={props.height} fit="fill" style={fills} /></View>
      <View style={{ ...box, right: 0, width: side }}><Image src={right} width={side} height={props.height} fit="fill" style={fills} /></View>
    </View>
  );
}

/** A plate that stays where it is, in `box`. */
export function Plate(props: { box: Style & { height: number }; look: PlateLook; children?: Child }) {
  return (
    <View style={{ ...props.box, ...plateStyle(props.look) }}>
      {props.look.lit ? <LitPlate lit={props.look.lit} height={props.box.height} /> : null}
      {props.children}
    </View>
  );
}

/** Where each sliding plate is, and which way it last went; `jump`: it appears there instead of going. `lits`: how it is lit (`on`) and was before, which it fades from. */
const plates = new Map<string, { key: string; at: number; forward: boolean; jump: boolean; hiddenAt: number; look: PlateLook; lits: (PlateLook["lit"] | undefined)[]; on: 0 | 1; children?: Child }>();
const PLATE_GO_MS = 400;
const PLATE_FADE_MS = 120;
const PLATE_COLOUR_MS = 260;
/** Room past any row, which the plate's far side is measured from: it stays put when the row grows. */
const PLATE_FIELD = 6000;

/**
 * The plate behind the selected icon of a row, one for all of them: on another icon it goes there
 * on springs, the side ahead first, so it stretches on the way. `selected` is that icon's key and
 * its slot, or null while none is. `onGo` hears that it sets out, whether to be shown, and how long it takes (ms).
 */
export function SlidingPlate(props: { onGo?: (shown: boolean, ms: number) => void; id: string; selected: { key: string; at: number } | null; slot: number; plate: number; height: number; out?: number; look: PlateLook; children?: Child }) {
  const now = performance.now();
  let state = plates.get(props.id);
  const { selected } = props;
  if (!selected) {
    if (!state) return null;
    if (!state.hiddenAt) props.onGo?.(false, PLATE_FADE_MS);
    state.hiddenAt ||= now;
  } else if (!state || state.key !== selected.key || state.at !== selected.at) {
    // Not when the same icon got another place (an app closed before it): the icons jump there too.
    // A moment without any (Alt+Tab's window in front) does not count as gone.
    const gone = !state || (state.hiddenAt > 0 && now - state.hiddenAt > 400);
    state = { key: selected.key, at: selected.at, forward: selected.at > (state?.at ?? 0), jump: gone || state!.key === selected.key, hiddenAt: 0, look: state?.look ?? props.look, lits: state?.lits ?? [], on: state?.on ?? 0 };
    plates.set(props.id, state);
    props.onGo?.(true, state.jump || !elastic() ? PLATE_FADE_MS : PLATE_GO_MS);
  } else {
    if (state.hiddenAt) props.onGo?.(true, PLATE_FADE_MS);
    state.hiddenAt = 0;
  }
  // With none selected it fades out as it was.
  const recolours = !state.jump && elastic();
  if (selected) {
    if (JSON.stringify(props.look.lit) !== JSON.stringify(state.lits[state.on])) {
      if (recolours) state.on = state.on ? 0 : 1;
      state.lits[state.on] = props.look.lit;
    }
    Object.assign(state, { look: props.look, children: props.children });
  }
  const left = state.at * props.slot + (props.slot - props.plate) / 2;
  // No bounce: past its place it would lie crooked around the icon.
  const ahead = move(0, 260, 0);
  const behind = move(0, PLATE_GO_MS, 0);
  const transition: Style["transition"] = {
    opacity: { duration: PLATE_FADE_MS, easing: "easeOut" },
    ...(recolours ? { background: { duration: PLATE_COLOUR_MS, easing: "easeOut" }, borderColor: { duration: PLATE_COLOUR_MS, easing: "easeOut" } } : {}),
    ...(state.jump ? {} : { left: state.forward ? behind : ahead, right: state.forward ? ahead : behind }),
  };
  return (
    <View style={{ position: "absolute", left: 0, top: 0, width: PLATE_FIELD, height: props.height, pointerEvents: "none" }}>
      <View
        style={{
          position: "absolute",
          top: -(props.out ?? 0),
          bottom: -(props.out ?? 0),
          left,
          right: PLATE_FIELD - left - props.plate,
          radius: devicePx(8),
          ...plateStyle(state.look),
          opacity: selected ? 1 : 0,
          transition,
        }}
      >
        {[0, 1].map((n) => {
          const lit = state.lits[n];
          return lit ? <LitPlate key={`lit${n}`} lit={lit} height={props.height + 2 * (props.out ?? 0)} style={{ opacity: n === state.on ? 1 : 0, ...(recolours ? { transition: { opacity: { duration: PLATE_COLOUR_MS, easing: "easeOut" } } } : {}) }} /> : null;
        })}
        {state.children}
      </View>
    </View>
  );
}
