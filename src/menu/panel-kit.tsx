import { Row, Svg, Polyline, Circle, Text, component, computed, createRef, darkTheme, lightTheme, onMount, rerender, signal, type Child, type MotionTransitions, type RefProp, type Style, type Transform } from "@tarve/core";
import { legible, numeric, onWhite, ui, veil } from "../theme";
import { hideTip, hoverTipAt } from "./hover-tip";
import { accent, corner, fade, lookNow, motion, space, textSize, withAlpha } from "./look";
import { Pressable, View } from "./page-controls";
import { backPage, pageAct, pagePressTakes, panelDepth, panelNodeRect, panelOnDock, panelPageKey } from "./panel";

import { t } from "../i18n";

/**
 * What the dock's panels (menu/panel.tsx) are made of: cards, rows, tiles, sliders, switches,
 * buttons, meters and a history chart, in the bar's material (light pearl or dark) and the look
 * (menu/look.ts: its accent, corners, text, density, motion and speed). Every control takes
 * the keyboard, names itself to assistive technology and answers the pointer with native transitions
 * only (hover, press, toggles), so nothing ticks while nothing moves.
 */

export { accent, corner, fade, motion, space, textSize, withAlpha };

/**
 * Whether a new sample slides and a reordered list moves: on the dock's popup. A preview (the
 * settings window's) shows each value at once, as its live values would keep that big window
 * repainting while nobody touches it.
 */
const moves = () => panelOnDock();

const FLUENT_FONT = "Segoe Fluent Icons, Segoe MDL2 Assets";
const TEXT_FONT = "Segoe UI Variable Text, Segoe UI";

/** A glyph of Segoe Fluent Icons by code point (0xe713 Settings…). */
export function Glyph(props: { code: number; size?: number; color?: string }) {
  const size = props.size ?? 16;
  return (
    <View style={{ width: size, height: size, align: "center", justify: "center", shrink: 0 }}>
      <Text size={size} color={props.color ?? ui.text} style={{ fontFamily: FLUENT_FONT, lineHeight: 1 }}>
        {String.fromCharCode(props.code)}
      </Text>
    </View>
  );
}

/** A card's fill and edge, a raised control's (an off tile), and what is under the pointer or pressed. */
export const tone = {
  card: () => (onWhite() ? "rgba(255,255,255,0.6)" : veil(0.05)),
  cardEdge: () => (onWhite() ? "rgba(255,255,255,0.92)" : veil(0.06)),
  control: () => (onWhite() ? "rgba(255,255,255,0.78)" : veil(0.075)),
  controlEdge: () => (onWhite() ? "rgba(70,84,130,0.16)" : veil(0.07)),
  hover: () => (onWhite() ? "rgba(255,255,255,0.86)" : veil(0.065)),
  press: () => (onWhite() ? "rgba(255,255,255,0.55)" : veil(0.04)),
};

/** Load colour, as the bar's tiles: green, amber from `warn`, red from `danger`. */
export const loadColor = (value: number, warn = 65, danger = 85) => (value >= danger ? ui.danger : value >= warn ? ui.amber : ui.green);

/** A pressable's look: `rest` fill, lighter under the pointer, sinking a little while pressed. */
function pressLook(radius: number, rest: string, hover: string, press: string, disabled?: boolean): Style {
  if (disabled) return { radius, background: rest, cursor: "default", opacity: 0.45 };
  return {
    radius,
    background: rest,
    cursor: "pointer",
    hover: { background: hover },
    active: { background: press, transform: { scale: 0.97 } },
    transition: { background: fade(130), transform: motion(90, 260, 0.4) },
  };
}

const ellipsis = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 } as const;

// ---------- structure ----------

/** A rounded card on the panel's surface. */
export function Card(props: { id?: string; padding?: Style["padding"]; gap?: number; style?: Style; children?: Child }) {
  return (
    <View
      id={props.id}
      style={{
        radius: corner(16, 24),
        background: tone.card(),
        borderWidth: 1,
        borderColor: tone.cardEdge(),
        padding: props.padding ?? space(12),
        gap: props.gap ?? space(8),
        ...(onWhite() ? { boxShadow: { y: 1, blur: 3, color: "rgba(40,52,96,0.08)" } } : {}),
        ...props.style,
      }}
    >
      {props.children}
    </View>
  );
}

/** A section's name over a group, with an optional trailing element (a count, a link). */
export function SectionTitle(props: { title: string; trailing?: Child }) {
  return (
    <Row style={{ align: "center", gap: 8, height: 20, padding: { left: 2, right: 2 } }}>
      <Text size={textSize(12)} weight={600} color={ui.muted} style={{ flex: 1, ...ellipsis }}>
        {props.title}
      </Text>
      {props.trailing ?? null}
    </Row>
  );
}

/**
 * A page's title row: a back button on pages past the first (or with `back`), the title, and a
 * trailing slot (buttons).
 */
export function PanelHeader(props: { title: string; subtitle?: string; back?: boolean; onBack?: () => void; trailing?: Child }) {
  const back = props.back ?? panelDepth() > 1;
  return (
    <Row style={{ align: "center", gap: 8, minHeight: 32 }}>
      {back ? <IconButton glyph={0xe72b /* Back */} label={t("panels.kit.back")} size={30} onClick={props.onBack ?? (() => backPage())} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 1, padding: { left: back ? 0 : 2 } }}>
        <Text size={textSize(15)} weight={600} color={ui.text} style={{ fontFamily: TEXT_FONT, ...ellipsis }} role="heading" aria-level={2}>
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text size={textSize(11.5)} color={ui.muted} style={ellipsis}>
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.trailing ? <Row style={{ align: "center", gap: 4, shrink: 0 }}>{props.trailing}</Row> : null}
    </Row>
  );
}

/**
 * A list row: icon (a glyph code or an element), title and subtitle, a trailing element. With
 * `onClick` it is a button (hover, press, keyboard); `chevron` marks one that opens a page.
 * `layout`: moves to its new place when the list reorders (keyed rows).
 */
export function RowItem(props: {
  id?: string;
  icon?: number | Child;
  title: string;
  subtitle?: string;
  trailing?: Child;
  /** Under the subtitle, as wide as the texts (a meter). */
  below?: Child;
  onClick?: () => void;
  label?: string;
  danger?: boolean;
  /** Ends the session, or destroys or asks to (page-controls' Pressable): a press where the one that changed the page went refused. */
  destructive?: boolean;
  disabled?: boolean;
  chevron?: boolean;
  layout?: boolean;
}) {
  const color = props.danger ? legible(ui.danger) : ui.text;
  const icon =
    typeof props.icon === "number" ? (
      <View style={{ width: 32, height: 32, radius: corner(10, 16), background: props.danger ? withAlpha(ui.danger, 0.12) : veil(0.06), align: "center", justify: "center", shrink: 0 }}>
        <Glyph code={props.icon} size={16} color={color} />
      </View>
    ) : (
      props.icon ?? null
    );
  const body = (
    <>
      {icon}
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text size={textSize(13)} weight={500} color={color} style={ellipsis}>
          {props.title}
        </Text>
        {props.subtitle ? (
          <Text size={textSize(11.5)} color={ui.muted} style={{ ...numeric, ...ellipsis }}>
            {props.subtitle}
          </Text>
        ) : null}
        {props.below ? <View style={{ margin: { top: 5 } }}>{props.below}</View> : null}
      </View>
      {props.trailing ?? null}
      {props.chevron ? <Glyph code={0xe76c /* ChevronRight */} size={11} color={ui.muted} /> : null}
    </>
  );
  const box: Style = { direction: "row", align: "center", gap: 10, minHeight: space(44), padding: { left: 8, right: 10, top: space(6), bottom: space(6) } };
  const layout = props.layout && moves();
  if (!props.onClick)
    return (
      <View id={props.id} layout={layout} style={{ ...box, ...(layout ? { transition: { layout: motion(220, 380, 0.2) } } : {}) }}>
        {body}
      </View>
    );
  return (
    <Pressable
      id={props.id}
      layout={layout}
      disabled={props.disabled}
      destructive={props.destructive}
      aria-label={props.label ?? (props.subtitle ? `${props.title}, ${props.subtitle}` : props.title)}
      onClick={taken(() => props.onClick?.())}
      style={{
        ...box,
        ...pressLook(corner(12, 22), veil(0), tone.hover(), tone.press(), props.disabled),
        ...(layout ? { transition: { background: fade(130), transform: motion(90, 260, 0.4), layout: motion(220, 380, 0.2) } } : {}),
      }}
    >
      {body}
    </Pressable>
  );
}

/** A thin line between rows. */
export function Divider() {
  return <View style={{ height: 1, background: veil(onWhite() ? 0.08 : 0.07), margin: { left: 4, right: 4 } }} />;
}

/** A control's click handler: `act` runs only on a click its page takes (pageAct). */
const taken = (act: () => void) => pageAct(act);

// ---------- tiles ----------

/**
 * A tile's accessibility and its tip: a switch when it has an on/off state, else a button; `hint`
 * describes it (aria-description) and shows as a tip above it while the pointer rests on it, as
 * the taskbar's. A tip needs a node id: the tile's, else one from its name.
 */
function tileRole(props: { id?: string; name: string; on?: boolean; hint?: string; tip?: string; onClick: () => void }) {
  const shown = props.hint ?? props.tip;
  const id = props.id ?? (shown ? kitId("tile", props.name) : undefined);
  return {
    id,
    role: props.on === undefined ? ("button" as const) : ("switch" as const),
    "aria-checked": props.on,
    "aria-label": props.name,
    "aria-description": props.hint,
    onClick: taken(() => {
      if (shown) hideTip();
      props.onClick();
    }),
    ...(shown && id ? tipOn(id, shown) : {}),
  };
}

/** A node id for a kit control without one, from its `name`: unique also among the pages a panel draws together (each page under the current one stays drawn). */
function kitId(kind: string, name: string) {
  const page = panelPageKey();
  return page ? `kit-${kind}:${page}:${name}` : `kit-${kind}:${name}`;
}

/** Shows `tip` above node `id` while the pointer rests on it or it has the keyboard focus. */
function tipOn(id: string, tip: string) {
  const show = (on: boolean) => hoverTipAt(id, () => [tip], on, () => panelNodeRect(id));
  // Enter and leave only: a handler that runs on every pointer move would re-render what holds it.
  return { onHover: show, onFocus: () => show(true), onBlur: () => show(false) };
}

/**
 * A wide tile (Quick Settings' Wi-Fi): an icon in a circle, title, subtitle, lit in the accent while
 * `on`. A click on its body toggles it (without `on` it is a button: `onToggle` is its action); with
 * `onMore` a chevron at its end opens a page.
 */
export function WideTile(props: {
  id?: string;
  glyph: number;
  title: string;
  subtitle?: string;
  on?: boolean;
  /** Drawn as on; for a button whose thing is in use (a cable's connection). */
  lit?: boolean;
  onToggle: () => void;
  onMore?: () => void;
  moreLabel?: string;
  /** Its accessible description and tip. */
  hint?: string;
  disabled?: boolean;
}) {
  const a = accent();
  const lit = props.lit ?? props.on === true;
  const ink = lit ? a.ink : ui.text;
  const over = (alpha: number) => (lit ? withAlpha(a.ink === "#ffffff" ? "#ffffff" : "#000000", alpha) : veil(alpha));
  return (
    <Row
      style={{
        height: 64,
        radius: corner(16, 32),
        align: "stretch",
        background: lit ? a.fill : tone.control(),
        borderWidth: 1,
        borderColor: lit ? withAlpha(a.fill, 0.6) : tone.controlEdge(),
        opacity: props.disabled ? 0.45 : 1,
        transition: { background: fade(170), borderColor: fade(170) },
      }}
    >
      <Pressable
        {...tileRole({ id: props.id, name: props.subtitle ? `${props.title}, ${props.subtitle}` : props.title, on: props.on, hint: props.hint, onClick: props.onToggle })}
        disabled={props.disabled}
        style={{
          flex: 1,
          minWidth: 0,
          direction: "row",
          align: "center",
          gap: 8,
          padding: { left: 10, right: 6 },
          ...pressLook(corner(15, 31), "rgba(0,0,0,0)", over(0.07), over(0.12), props.disabled),
        }}
      >
        <View
          style={{
            width: 34,
            height: 34,
            radius: 17,
            align: "center",
            justify: "center",
            shrink: 0,
            background: lit ? over(0.14) : veil(0.07),
            transition: { background: fade(170) },
          }}
        >
          <Glyph code={props.glyph} size={17} color={ink} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={textSize(13)} weight={600} color={ink} style={ellipsis}>
            {props.title}
          </Text>
          {props.subtitle ? (
            <Text size={textSize(11.5)} color={lit ? withAlpha(a.ink, 0.78) : ui.muted} style={ellipsis}>
              {props.subtitle}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {props.onMore ? (
        <>
          <View style={{ width: 1, margin: { top: 16, bottom: 16 }, background: lit ? over(0.2) : veil(0.1) }} />
          <Pressable
            aria-label={props.moreLabel ?? t("panels.kit.more", { title: props.title })}
            disabled={props.disabled}
            onClick={taken(() => props.onMore?.())}
            style={{ width: 34, align: "center", justify: "center", ...pressLook(corner(15, 31), "rgba(0,0,0,0)", over(0.07), over(0.12), props.disabled) }}
          >
            <Glyph code={0xe76c /* ChevronRight */} size={12} color={ink} />
          </Pressable>
        </>
      ) : null}
    </Row>
  );
}

/**
 * A small tile (Quick Settings' grid): an icon in a pill, its label under it, lit while `on`;
 * without `on` it is a button. Give it a width or `flex`.
 */
export function SmallTile(props: {
  id?: string;
  glyph: number;
  label: string;
  on?: boolean;
  onToggle: () => void;
  /** Its accessible description and tip. */
  hint?: string;
  disabled?: boolean;
  /** The name only for assistive technology, not under the tile. */
  hideLabel?: boolean;
  style?: Style;
}) {
  const a = accent();
  const lit = props.on === true;
  return (
    <View style={{ gap: 6, align: "stretch", ...props.style }}>
      <Pressable
        {...tileRole({ id: props.id, name: props.label, on: props.on, hint: props.hint, tip: props.hideLabel ? props.label : undefined, onClick: props.onToggle })}
        disabled={props.disabled}
        style={{
          height: 48,
          align: "center",
          justify: "center",
          borderWidth: 1,
          borderColor: lit ? withAlpha(a.fill, 0.6) : tone.controlEdge(),
          ...pressLook(corner(14, 24), lit ? a.fill : tone.control(), lit ? withAlpha(a.fill, 0.88) : tone.hover(), lit ? withAlpha(a.fill, 0.75) : tone.press(), props.disabled),
          transition: { background: fade(170), borderColor: fade(170), transform: motion(90, 260, 0.4) },
        }}
      >
        <Glyph code={props.glyph} size={18} color={lit ? a.ink : ui.text} />
      </Pressable>
      {props.hideLabel ? null : (
        <Text size={textSize(11.5)} color={ui.text} style={{ alignSelf: "center", maxWidth: "100%", minWidth: 0, textAlign: "center", lineClamp: 2, overflow: "hidden", textOverflow: "ellipsis", lineHeight: 1.2 }}>
          {props.label}
        </Text>
      )}
    </View>
  );
}

// ---------- controls ----------

/** A round button with a glyph; `label` is its accessible name and its tip. */
export function IconButton(props: { id?: string; glyph: number; label: string; onClick: () => void; size?: number; disabled?: boolean; color?: string }) {
  const size = props.size ?? 32;
  const id = props.id ?? kitId("icon", props.label);
  return (
    <Pressable
      id={id}
      aria-label={props.label}
      disabled={props.disabled}
      {...tipOn(id, props.label)}
      onClick={taken(() => {
        hideTip();
        props.onClick();
      })}
      style={{ width: size, height: size, align: "center", justify: "center", shrink: 0, ...pressLook(size / 2, veil(0), veil(0.08), veil(0.05), props.disabled) }}
    >
      <Glyph code={props.glyph} size={Math.round(size * 0.44)} color={props.color ?? ui.text} />
    </Pressable>
  );
}

/** A button: `accent` the main action, `danger` one that destroys; `grow` takes the row's free width. */
export function PanelButton(props: { id?: string; label: string; glyph?: number; onClick: () => void; variant?: "default" | "accent" | "danger"; destructive?: boolean; disabled?: boolean; grow?: boolean }) {
  const a = accent();
  const variant = props.variant ?? "default";
  const fill = variant === "accent" ? a.fill : variant === "danger" ? ui.danger : tone.control();
  const ink = variant === "accent" ? a.ink : variant === "danger" ? "#ffffff" : ui.text;
  const colored = variant !== "default";
  return (
    <Pressable
      id={props.id}
      aria-label={props.label}
      disabled={props.disabled}
      destructive={props.destructive}
      onClick={taken(() => props.onClick())}
      style={{
        direction: "row",
        align: "center",
        justify: "center",
        gap: 7,
        height: 34,
        padding: { left: 14, right: 14 },
        flex: props.grow ? 1 : undefined,
        minWidth: 0,
        borderWidth: 1,
        borderColor: colored ? withAlpha(fill, 0.6) : tone.controlEdge(),
        ...pressLook(corner(11, 17), fill, colored ? withAlpha(fill, 0.88) : tone.hover(), colored ? withAlpha(fill, 0.75) : tone.press(), props.disabled),
      }}
    >
      {props.glyph ? <Glyph code={props.glyph} size={14} color={ink} /> : null}
      <Text size={textSize(13)} weight={600} color={ink} style={ellipsis}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** A switch (Windows' toggle): the knob slides and grows as it turns on; `label` is its accessible name. */
export function Switch(props: { id?: string; checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }) {
  const a = accent();
  const on = props.checked;
  return (
    <Pressable
      id={props.id}
      role="switch"
      aria-checked={on}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={taken(() => props.onChange(!on))}
      style={{
        width: 40,
        height: 20,
        radius: 10,
        shrink: 0,
        justify: "center",
        cursor: props.disabled ? "default" : "pointer",
        opacity: props.disabled ? 0.45 : 1,
        background: on ? a.fill : veil(0),
        borderWidth: 1,
        borderColor: on ? a.fill : veil(onWhite() ? 0.55 : 0.6),
        hover: props.disabled ? undefined : { background: on ? withAlpha(a.fill, 0.88) : veil(0.06) },
        transition: { background: fade(150), borderColor: fade(150) },
      }}
    >
      <View
        style={{
          width: 12,
          height: 12,
          radius: 6,
          background: on ? a.ink : veil(onWhite() ? 0.7 : 0.75),
          transform: { x: on ? 23 : 3, scale: on ? 1.17 : 1 },
          transition: { transform: motion(150, 320, 0.6), background: fade(150) },
        }}
      />
    </Pressable>
  );
}

/** A segmented choice whose lit plate slides to the one picked. */
export function Segmented<T extends string>(props: { id?: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void; label: string }) {
  const index = Math.max(0, props.options.findIndex((o) => o.value === props.value));
  const n = props.options.length;
  return (
    <View role="tablist" aria-label={props.label} style={{ height: 34, radius: corner(12, 17), padding: 3, background: veil(onWhite() ? 0.06 : 0.07) }}>
      <Row style={{ flex: 1, position: "relative" }}>
        <View
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            bottom: 0,
            width: `${100 / n}%`,
            radius: corner(9, 14),
            background: onWhite() ? "rgba(255,255,255,0.95)" : veil(0.12),
            boxShadow: onWhite() ? { y: 1, blur: 3, color: "rgba(40,52,96,0.16)" } : undefined,
            transform: { xPercent: index * 100 },
            transition: { transform: motion(200, 360, 0.35) },
          }}
        />
        {props.options.map((o) => {
          const on = o.value === props.value;
          return (
            <Pressable
              key={o.value}
              id={props.id ? `${props.id}-${o.value}` : undefined}
              role="tab"
              aria-selected={on}
              aria-label={o.label}
              onClick={taken(() => props.onChange(o.value))}
              style={{ flex: 1, align: "center", justify: "center", radius: corner(9, 14), cursor: "pointer" }}
            >
              <Text size={textSize(12.5)} weight={on ? 600 : 500} color={on ? ui.text : ui.muted} style={{ whiteSpace: "nowrap" }}>
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </Row>
    </View>
  );
}

const HELD: MotionTransitions = {};

/** The ring a focused control shows: Tarve draws it on its own controls, not on a focusable view. */
function focusRing(): Style {
  const theme = onWhite() ? lightTheme : darkTheme;
  return { outlineColor: theme.colors.ring, ...theme.focusOutline };
}

/**
 * What a slider is to the keyboard and to assistive technology, one path for every slider of the
 * panels: Left/Down and Right/Up a step, Page Up/Down `big` (a tenth of the range unless given),
 * Home and End its ends, and increment, decrement and setValue alike, each heard as `onStep(value)`.
 * A focusable View with the slider's role and values around the Pressable that takes the pointer
 * (focusable={false}, aria-hidden): Tarve 0.17 hands keys only to a focusable view, never to a
 * Pressable (docs/tarve-gaps.md). A step starts from the value now, unless the last one is still
 * unanswered: then from the value it asked, so a held key and a slow service lose no step. A step
 * is answered once `value` is drawn other than when it was asked, or once the promise `onStep`
 * returns settles (a seek).
 */
export const SliderKeys = component<{
  id?: string;
  /** On the focusable node: a press on the Pressable inside gives it the keyboard (`keys.current.focus()`). */
  keys?: RefProp;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  big?: number;
  /** What a screen reader says for a value. */
  valueText?: (value: number) => string;
  disabled?: boolean;
  /** The value now, when it moves by itself between renders (a playing track's position): read in the render, its store's changes draw it. */
  now?: () => number;
  onStep: (value: number) => void | Promise<unknown>;
  radius?: number;
  children?: Child;
}>((first) => {
  let props = first;
  /** The last step's value while it is unanswered, and the `value` drawn when it was asked. */
  let asked: { value: number; over: number } | null = null;
  const from = () => asked?.value ?? props.now?.() ?? props.value;
  const to = (target: number) => {
    if (props.disabled) return;
    const value = Math.max(props.min, Math.min(props.max, target));
    const step = (asked = { value, over: props.value });
    const answer = props.onStep(value);
    if (answer instanceof Promise)
      void answer.finally(() => {
        if (asked === step) asked = null;
      });
  };
  const big = () => props.big ?? Math.max(props.step, (props.max - props.min) / 10);
  const KEYS: Record<string, () => number> = {
    ArrowRight: () => from() + props.step,
    ArrowUp: () => from() + props.step,
    ArrowLeft: () => from() - props.step,
    ArrowDown: () => from() - props.step,
    PageUp: () => from() + big(),
    PageDown: () => from() - big(),
    Home: () => props.min,
    End: () => props.max,
  };
  return (next) => {
    props = next;
    if (asked && next.value !== asked.over) asked = null;
    const shown = next.now?.() ?? next.value;
    return (
      <View
        ref={next.keys}
        id={next.id}
        role="slider"
        focusable={!next.disabled}
        disabled={next.disabled}
        aria-label={next.label}
        aria-valuenow={shown}
        aria-valuemin={next.min}
        aria-valuemax={next.max}
        aria-valuetext={next.valueText?.(shown)}
        aria={{ actions: ["increment", "decrement", "setValue"] }}
        onKeyDown={(key) => {
          const target = KEYS[key];
          if (target) to(target());
        }}
        onAccessibleAction={(e) => {
          if (e.action === "increment") to(from() + props.step);
          else if (e.action === "decrement") to(from() - props.step);
          else if (e.action === "setValue" && typeof e.value === "number") to(e.value);
        }}
        style={{ radius: next.radius, focusVisible: focusRing() }}
      >
        {next.children}
      </View>
    );
  };
});

/**
 * A tall pill slider filled in the accent from the left, its icon inside the fill (Quick Settings'
 * volume and brightness). The fill follows a drag on every pointer move without a render (a bound
 * style); a click or a key moves it with a short transition. `onChange` hears each value, stepped.
 * Nothing but the user's own input reaches its handlers (no size events): a memo around it holds.
 */
export const PanelSlider = component<{
  id?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** The glyph inside the fill, which may follow the value (a speaker's waves). */
  glyph: number | ((value: number) => number);
  label: string;
  valueText?: (value: number) => string;
  onChange: (value: number) => void;
  disabled?: boolean;
}>((first) => {
  const height = 40;
  const fraction = signal(0);
  /** A click's or a key's slide, at the panel's speed (read as it renders). */
  let slide: MotionTransitions = { transform: fade(160) };
  const fillMotion = signal<MotionTransitions>(slide);
  // The fill is as wide as the slider and slides out from the left: shown `height` px wide at 0,
  // whole at 1, with no width to measure.
  const shift = computed<Transform>(() => ({ xPercent: -(1 - fraction.value) * 100, x: (1 - fraction.value) * height }));
  const node = createRef();
  const keys = createRef();
  /** Its width, read once it is laid out: what a press turns into a value. */
  let width = 0;
  const measure = () => void node.current?.measureAsync().then((box) => box && (width = box.borderWidth));
  onMount(measure);
  let dragging = false;
  /** The last press was taken (pagePressTakes): its drag moves the value. */
  let held = false;
  let offset = 0;
  let props = first;
  const range = () => ({ min: props.min ?? 0, max: props.max ?? 100, step: props.step ?? 1 });
  const stepped = (f: number) => {
    const { min, max, step } = range();
    return Math.max(min, Math.min(max, min + Math.round((f * (max - min)) / step) * step));
  };
  const toFraction = (value: number) => {
    const { min, max } = range();
    return max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  };
  const at = (x: number) => (width > height ? Math.max(0, Math.min(1, (x - height / 2) / (width - height))) : 0);
  // A change refused at once (the service puts the value back in the same tick) changes no store and
  // renders nothing: rendered again, the slider takes `value` as it is now (one still being applied
  // stays in the store meanwhile), also inside a memo, which a component asking for it never skips.
  const reconcile = rerender();
  const change = (value: number) => {
    if (value === props.value) return;
    props.onChange(value);
    if (!dragging) reconcile();
  };
  const set = (f: number) => {
    fraction.value = f;
    change(stepped(f));
  };
  const stepTo = (value: number) => {
    fillMotion.value = slide;
    fraction.value = toFraction(value);
    change(value);
  };
  return (next) => {
    props = next;
    slide = { transform: fade(160) };
    const { min, max, step } = range();
    if (!dragging && Math.abs(fraction.peek() - toFraction(next.value)) > 1e-6) fraction.value = toFraction(next.value);
    const a = accent();
    const glyph = typeof next.glyph === "function" ? next.glyph(next.value) : next.glyph;
    const text = next.valueText?.(next.value);
    const round = corner(height / 2, height / 2);
    return (
      <SliderKeys id={next.id} keys={keys} label={next.label} value={next.value} min={min} max={max} step={step} valueText={next.valueText} disabled={next.disabled} onStep={stepTo} radius={round}>
        <Pressable
          ref={node}
          focusable={false}
          aria-hidden
          disabled={next.disabled}
          draggable={!next.disabled}
          onPointerDown={(e) => {
            held = !next.disabled && e.button === 0 && pagePressTakes(e);
            if (!held) return;
            keys.current?.focus();
            // Not laid out when it mounted: read now. Else the width known, and read again for the drag.
            if (!width) width = node.current?.measure()?.borderWidth ?? 0;
            else measure();
            offset = e.windowX - e.x;
            fillMotion.value = slide;
            set(at(e.x));
          }}
          onDragStart={() => {
            if (!held) return;
            dragging = true;
            fillMotion.value = HELD;
          }}
          onDragMove={(e) => dragging && set(at(e.x - offset))}
          onDragEnd={() => {
            if (!dragging) return;
            dragging = false;
            fillMotion.value = slide;
            fraction.value = toFraction(props.value);
            reconcile();
          }}
          style={{
            position: "relative",
            height,
            radius: round,
            overflow: "hidden",
            cursor: next.disabled ? "default" : "pointer",
            opacity: next.disabled ? 0.45 : 1,
            background: tone.control(),
            borderWidth: 1,
            borderColor: tone.controlEdge(),
            hover: next.disabled ? undefined : { borderColor: veil(onWhite() ? 0.22 : 0.16) },
            transition: { borderColor: fade(130) },
          }}
        >
          <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, right: 0, radius: round, background: a.fill, transform: shift, transition: fillMotion }} />
          <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: height, align: "center", justify: "center" }}>
            <Glyph code={glyph} size={16} color={a.ink} />
          </View>
          {text ? (
            <View style={{ position: "absolute", right: 14, top: 0, bottom: 0, justify: "center" }}>
              <Text size={textSize(12)} weight={600} color={ui.muted} style={numeric}>
                {text}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </SliderKeys>
    );
  };
});

/** A level bar (a disk's fullness): `value` 0–1, sliding to each new value. */
export function Meter(props: { value: number; color?: string; height?: number; label?: string }) {
  const h = props.height ?? 6;
  const v = Math.max(0, Math.min(1, props.value));
  return (
    <View
      role="meter"
      aria-label={props.label}
      aria-valuenow={Math.round(v * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ height: h, radius: h / 2, background: onWhite() ? ui.track : veil(0.12), overflow: "hidden" }}
    >
      <View style={{ width: `${Math.round(v * 1000) / 10}%`, height: h, radius: h / 2, background: props.color ?? accent().fill, transition: moves() ? { width: motion(300, 460, 0.2) } : undefined }} />
    </View>
  );
}

/** What a page shows when it has nothing: a glyph, a title, a line and an action. */
export function EmptyState(props: { glyph: number; title: string; text?: string; action?: Child }) {
  return (
    <View style={{ align: "center", gap: 6, padding: { top: 18, bottom: 18, left: 12, right: 12 } }}>
      <View style={{ width: 48, height: 48, radius: 24, background: veil(0.06), align: "center", justify: "center", margin: { bottom: 4 } }}>
        <Glyph code={props.glyph} size={22} color={ui.muted} />
      </View>
      <Text size={textSize(13)} weight={600} color={ui.text} style={{ textAlign: "center" }}>
        {props.title}
      </Text>
      {props.text ? (
        <Text size={textSize(12)} color={ui.muted} style={{ textAlign: "center" }}>
          {props.text}
        </Text>
      ) : null}
      {props.action ? <View style={{ margin: { top: 6 } }}>{props.action}</View> : null}
    </View>
  );
}

/** How long the chart takes to slide one sample over. */
const SHIFT_MS = 420;

/**
 * A history line over a gradient (Task Manager's graphs): the last `capacity` values, newest on the
 * right, between 0 and `max`. Each new sample slides the line one step to the left in a short
 * transition (then nothing moves until the next one); the sample that leaves goes out at the left edge.
 */
export const AreaChart = component<{ values: readonly number[]; capacity: number; width: number; height?: number; max?: number; color?: string; label: string }>(() => {
  let last: readonly number[] | null = null;
  let shown: { points: readonly number[]; key: number; slides: boolean } = { points: [], key: 0, slides: false };
  return (props) => {
    const values = props.values.slice(-props.capacity);
    if (props.values !== last) {
      // A new sample: the one that leaves a full window is drawn at the left edge and slides out.
      const before = last ? last.slice(-props.capacity) : null;
      last = props.values;
      const dropped = before && before.length >= props.capacity && values.length >= props.capacity ? before[0] : undefined;
      shown = { points: dropped !== undefined ? [dropped, ...values] : values, key: shown.key + 1, slides: !!before && before.length > 0 && moves() && lookNow().motion !== "none" };
    }
    const w = props.width;
    const h = props.height ?? 76;
    const max = props.max ?? 100;
    // The newest point sits this far in from the right edge, its dot whole.
    const inset = 4;
    const step = (w - inset) / Math.max(1, props.capacity - 1);
    const color = props.color ?? accent().fill;
    const pts = shown.points;
    // In the sliding box, which starts one step left of the chart: x of point i, the newest at the right.
    const x = (i: number) => step + w - inset - (pts.length - 1 - i) * step;
    const y = (v: number) => 2 + (1 - Math.max(0, Math.min(max, v)) / max) * (h - 4);
    const line = pts.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const area = pts.length > 1 ? `M ${x(0).toFixed(1)} ${h} L ${pts.map((v, i) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" L ")} L ${x(pts.length - 1).toFixed(1)} ${h} Z` : "";
    const lastValue = pts[pts.length - 1];
    return (
      <View role="img" aria-label={props.label} style={{ position: "relative", width: w, height: h, overflow: "hidden", radius: corner(10, h / 2), background: veil(onWhite() ? 0.035 : 0.03) }}>
        {[0.25, 0.5, 0.75].map((f) => (
          <View key={f} style={{ position: "absolute", left: 0, right: 0, top: Math.round(f * h), height: 1, background: veil(0.06) }} />
        ))}
        <View
          key={shown.key}
          style={{
            position: "absolute",
            left: -step,
            top: 0,
            width: w + step,
            height: h,
            transform: { x: 0 },
            animation: shown.slides ? { from: { transform: { x: step } }, duration: SHIFT_MS, easing: "easeOut" } : undefined,
          }}
        >
          {area ? (
            <View
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: w + step,
                height: h,
                background: `linear-gradient(180deg, ${withAlpha(color, 0.34)}, ${withAlpha(color, 0.02)})`,
                clipPath: `path("${area}")`,
              }}
            />
          ) : null}
          {pts.length > 1 ? (
            <Svg width={w + step} height={h} viewBox={[0, 0, w + step, h]} style={{ position: "absolute", left: 0, top: 0 }}>
              <Polyline points={line} fill="none" stroke={color} stroke-width={1.8} stroke-linejoin="round" stroke-linecap="round" />
              {lastValue !== undefined ? <Circle cx={x(pts.length - 1)} cy={y(lastValue)} r={2.6} fill={color} stroke="none" /> : null}
            </Svg>
          ) : null}
        </View>
      </View>
    );
  };
});
