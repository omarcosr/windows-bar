import { Column, Pressable, Row, Select, Slider, Switch, Text, View, component, computed, signal, type Child, type Style } from "@tarve/core";
import { FluentGlyph } from "../menu/dock-menu";
import { latinLength } from "../i18n";
import { numeric } from "../theme";

/** What the pages of the settings and widgets window are made of. */

export const SOFT = "rgba(255,255,255,0.64)";
const LINE = "rgba(255,255,255,0.075)";
const DANGER = "#ff9a92";

/** What is selected; `unlit` takes the same room. The central's own: it stays dark whatever the bar is made of. */
export const lit = {
  background: "linear-gradient(180deg, rgba(255,255,255,0.084), rgba(255,255,255,0.035))",
  borderWidth: 1,
  borderColor: "linear-gradient(180deg, rgba(255,255,255,0.126), rgba(255,255,255,0.035))",
} as const;
export const unlit = { background: "rgba(255,255,255,0)", borderWidth: 1, borderColor: "rgba(255,255,255,0)" } as const;

export const CARD: Style = {
  radius: 14,
  background: "linear-gradient(180deg, rgba(255,255,255,0.075), rgba(255,255,255,0.035))",
  borderWidth: 1,
  borderColor: "linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.04))",
};

/** A sunken well: segmented choices, the search field, a widget's preview. */
export const WELL = "rgba(0,0,0,0.26)";

const INSET = 16;

/** Where a choice brings or takes settings, what is around them glides to its place and the new ones come up. */
const GLIDE = { layout: { duration: 220, easing: "easeOut" }, opacity: { duration: 220, easing: "easeOut" } } as const;
const COMING = { opacity: 0 };

/** A group of settings; each row draws a line over itself, and the first one's is cut off. */
export function Card(props: { title?: string; style?: Style; children: Child }) {
  return (
    <Column layout motionFrom={COMING} style={{ ...CARD, opacity: 1, transition: GLIDE, padding: { left: INSET, right: INSET, top: props.title ? 6 : 4, bottom: 4 }, ...props.style }}>
      {props.title ? (
        <Text size={14} weight={600} color="#fff" style={{ padding: { top: 8, bottom: 2 } }}>
          {props.title}
        </Text>
      ) : null}
      {/* As wide as the card: a slider's thumb reaches past the text. */}
      <View style={{ overflow: "hidden", radius: 0, shrink: 0, margin: { left: -INSET, right: -INSET } }}>
        <Column style={{ margin: { top: -1 }, padding: { left: INSET, right: INSET }, shrink: 0 }}>{props.children}</Column>
      </View>
    </Column>
  );
}

/** Two cards side by side. */
export function Pair(props: { children: [Child, Child] }) {
  return (
    <Row style={{ gap: 16, align: "start" }}>
      {props.children.map((child, i) => (
        <View key={i} style={{ flex: 1, basis: 0, minWidth: 0 }}>
          {child}
        </View>
      ))}
    </Row>
  );
}

function Label(props: { label: string; description?: string }) {
  return (
    <Column style={{ gap: 1, minWidth: 0 }}>
      <Text size={13} color="#fff">
        {props.label}
      </Text>
      {props.description ? (
        <Text size={12} color={SOFT}>
          {props.description}
        </Text>
      ) : null}
    </Column>
  );
}

const ROW: Style = { opacity: 1, transition: GLIDE, shrink: 0, borderWidth: { top: 1 }, borderColor: LINE };

/** One setting, its name on the left and its control on the right; `when={false}` leaves it out (it does not apply to the current choices). */
export function Setting(props: { label: string; description?: string; when?: boolean; children: Child }) {
  if (props.when === false) return null;
  return (
    <Row layout motionFrom={COMING} style={{ ...ROW, align: "center", gap: 14, minHeight: 48, padding: { top: 7, bottom: 7 } }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Label label={props.label} description={props.description} />
      </View>
      <View style={{ shrink: 0, align: "end" }}>{props.children}</View>
    </Row>
  );
}

/** A setting whose control takes the whole width under its name. */
export function WideSetting(props: { label: string; description?: string; children: Child }) {
  return (
    <Column layout motionFrom={COMING} style={{ ...ROW, gap: 8, padding: { top: 10, bottom: 12 } }}>
      <Label label={props.label} description={props.description} />
      {props.children}
    </Column>
  );
}

type RangeProps = {
  id?: string;
  label: string;
  description?: string;
  when?: boolean;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
  /** While it moves, `onChange` at most once per `every` ms, and the last value as it is let go: what it changes costs more than a frame. */
  every?: number;
  /** It cannot change anything now: shown still, its description says why. */
  disabled?: boolean;
};

/** A slider and the value it shows, both bound to a signal: they move with the thumb at once, whatever `onChange` sets off; it gets each value, or (`every`) fewer. */
export const RangeSetting = component((first: RangeProps) => {
  let props = first;
  const shown = signal(first.value);
  const text = computed(() => `${shown.value}${props.unit}`);
  /** The value not passed on yet, while `every` holds it back. */
  let pending: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let passed = 0;
  const pass = () => {
    clearTimeout(timer);
    timer = undefined;
    if (pending === undefined) return;
    const value = pending;
    pending = undefined;
    passed = performance.now();
    props.onChange(value);
  };
  const change = (value: number) => {
    shown.value = value;
    if (!props.every) return props.onChange(value);
    pending = value;
    timer ??= setTimeout(pass, Math.max(0, passed + props.every - performance.now()));
  };
  return (next) => {
    props = next;
    // The value as set elsewhere (a reset), or as stored after the last one passed on.
    if (pending === undefined && shown.peek() !== next.value) shown.value = next.value;
    if (next.when === false) return null;
    return (
      <Column layout motionFrom={COMING} style={{ ...ROW, padding: { top: 9, bottom: 5 } }}>
        <Row style={{ align: "start", gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Label label={next.label} description={next.description} />
          </View>
          <Text size={12} color={SOFT} style={numeric}>
            {text}
          </Text>
        </Row>
        {/* The track ends half a thumb inside the slider: it lines up with the text above it. */}
        <View onPointerUp={pass} onPointerCancel={pass} style={{ margin: { left: -8, right: -8 } }}>
          <Slider id={next.id} label={next.label} value={shown} min={next.min} max={next.max} step={next.step} disabled={next.disabled} onValueChange={change} style={{ width: "100%" }} />
        </View>
      </Column>
    );
  };
});

export function ToggleSetting(props: { label: string; description?: string; when?: boolean; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <Setting label={props.label} description={props.description} when={props.when}>
      <Switch label="" aria-label={props.label} checked={props.checked} disabled={props.disabled} onCheckedChange={props.onChange} style={{ gap: 0 }} />
    </Setting>
  );
}

/** `disabled`: it cannot change anything now, shown still; the setting's description says why. */
export function Choice<T extends string>(props: { value: T; options: readonly { value: T; label: string }[]; disabled?: boolean; onChange: (value: T) => void }) {
  return (
    <Row style={{ padding: 3, radius: 10, background: WELL, opacity: props.disabled ? 0.5 : 1 }}>
      {props.options.map((o) => {
        const on = o.value === props.value;
        return (
          <Pressable
            key={o.value}
            disabled={props.disabled}
            onClick={() => props.onChange(o.value)}
            style={{ height: 28, padding: { left: 10, right: 10 }, radius: 7, align: "center", justify: "center", cursor: props.disabled ? "default" : "pointer", ...(on ? lit : { ...unlit, hover: props.disabled ? undefined : { background: "rgba(255,255,255,0.06)" } }) }}
          >
            <Text size={12} weight={on ? 600 : 400} color={on ? "#fff" : SOFT} style={{ whiteSpace: "nowrap" }}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </Row>
  );
}

/** A widget's panel less a 160 px label column. */
const CHOICE_MAX_WIDTH = 270;
const SELECT_WIDTH = 260;
/** The characters that width shows on one line, at the Select's 14 px. */
const SELECT_CHARS = 30;

/**
 * Segmented buttons while they fit beside the label, a drop-down otherwise, as Windows Settings
 * switches to a ComboBox for long lists: a row of nine currencies squeezed the label to one letter
 * per line, spilling over the rows around it. One with long names goes under the label, at full width.
 */
export function ChoiceSetting(props: { id: string; label: string; description?: string; value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void }) {
  // Segment: 12 px semibold text (~6.6 px a character) + 22 px padding and border, in a 6 px frame.
  const width = props.options.reduce((sum, o) => sum + latinLength(o.label) * 6.6 + 22, 6);
  const fits = width <= CHOICE_MAX_WIDTH;
  const Place = !fits && props.options.some((o) => latinLength(o.label) > SELECT_CHARS) ? WideSetting : Setting;
  return (
    <Place label={props.label} description={props.description}>
      {fits ? (
        <Choice value={props.value} options={props.options} onChange={props.onChange} />
      ) : (
        <Select id={props.id} value={props.value} options={props.options} onValueChange={props.onChange} style={{ width: Place === WideSetting ? "100%" : SELECT_WIDTH }} />
      )}
    </Place>
  );
}

export function Button(props: { label: string; danger?: boolean; primary?: string; onClick: () => void }) {
  return (
    <Pressable
      onClick={props.onClick}
      style={{
        height: 32,
        padding: { left: 14, right: 14 },
        radius: 9,
        align: "center",
        justify: "center",
        cursor: "pointer",
        ...(props.primary ? { ...unlit, background: props.primary, borderColor: "linear-gradient(180deg, rgba(255,255,255,0.4), rgba(255,255,255,0.08))" } : lit),
        hover: { opacity: 0.85 },
        active: { opacity: 0.7 },
      }}
    >
      <Text size={12} weight={600} color={props.danger ? DANGER : "#fff"} style={{ whiteSpace: "nowrap" }}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** A square button with one of Windows' own glyphs. */
export function GlyphButton(props: { code: number; label: string; disabled?: boolean; onClick: () => void; onFocus?: () => void }) {
  return (
    <Pressable
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      onFocus={props.onFocus}
      style={{ width: 32, height: 32, shrink: 0, radius: 9, align: "center", justify: "center", cursor: props.disabled ? "default" : "pointer", opacity: props.disabled ? 0.35 : 1, ...lit, hover: props.disabled ? undefined : { opacity: 0.8 }, active: props.disabled ? undefined : { opacity: 0.65 } }}
    >
      <FluentGlyph code={props.code} size={14} color="#fff" />
    </Pressable>
  );
}

/** Round colours to pick from. */
export function Swatches<T extends string>(props: { value: T | string; colors: readonly { value: T; label: string; color: string }[]; onChange: (value: T) => void }) {
  return (
    <Row style={{ gap: 4 }}>
      {props.colors.map((c) => (
        <Pressable
          key={c.value}
          aria-label={c.label}
          onClick={() => props.onChange(c.value)}
          style={{ width: 28, height: 28, radius: 14, align: "center", justify: "center", cursor: "pointer", borderWidth: 2, borderColor: props.value === c.value ? "#ffffff" : "rgba(255,255,255,0)", hover: { opacity: 0.8 } }}
        >
          <View style={{ width: 18, height: 18, radius: 9, background: c.color }} />
        </Pressable>
      ))}
    </Row>
  );
}
