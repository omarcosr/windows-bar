import { Column, Input, Pressable, Row, Text, View, store } from "@tarve/core";
import { config, type WidgetInstance } from "../config";
import { addWidget, dropSide, moveWidget, removeWidget, widgetDrag, widgetDragProps } from "../dock/state";
import { t } from "../i18n";
import { FluentGlyph } from "../menu/dock-menu";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { mountWidget } from "../widgets/host";
import { allWidgets, getWidget } from "../widgets/registry";
import { activeSettings, confirmSetting, editWidgetSettings, setSetting, typeSetting, widgetSettings } from "../widgets/settings";
import { categoryLabels, type WidgetCategory, type WidgetDefinition, type WidgetSetting } from "../widgets/types";
import { Button, CARD, Card, ChoiceSetting, GlyphButton, lit, Setting, SOFT, ToggleSetting, unlit, WELL, WideSetting } from "./kit";

export const PREVIEW_PREFIX = "preview:";

type AnySetting = WidgetSetting<Record<string, unknown>>;

const GLYPHS: Record<WidgetCategory, number> = { clock: 0xe823, apps: 0xe71d, system: 0xe950, media: 0xe8d6, finance: 0xe9d2, productivity: 0xe73e };

// ---------- on the bar ----------

/** A widget's name, numbered when the bar has several of its type. */
function nameOf(instance: WidgetInstance) {
  const name = getWidget(instance.type)?.name ?? instance.type;
  const siblings = config.widgets.filter((w) => w.type === instance.type);
  return siblings.length > 1 ? `${name} ${siblings.findIndex((w) => w.id === instance.id) + 1}` : name;
}

function PlacedRow(props: { instance: WidgetInstance; selected: boolean }) {
  const { instance, selected } = props;
  const side = dropSide(instance.id);
  return (
    <Pressable
      {...widgetDragProps(instance.id, "gallery-widget:")}
      onClick={() => editWidgetSettings(instance.id)}
      style={{
        position: "relative",
        direction: "row",
        align: "center",
        gap: 11,
        height: 42,
        padding: { left: 10, right: 10 },
        radius: 9,
        cursor: "pointer",
        opacity: widgetDrag.source === instance.id ? 0.4 : 1,
        ...(selected ? lit : { ...unlit, hover: { background: "rgba(255,255,255,0.05)" } }),
      }}
    >
      {side ? <View style={{ position: "absolute", left: 6, right: 6, height: 3, radius: 2, background: taskbarPrefs.accent, [side === "left" ? "top" : "bottom"]: -3 }} /> : null}
      <FluentGlyph code={GLYPHS[getWidget(instance.type)?.category ?? "apps"]} size={16} color="rgba(255,255,255,0.85)" />
      <Text size={13} color="#fff" style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
        {nameOf(instance)}
      </Text>
      <FluentGlyph code={0xe76f /* GripperBarHorizontal */} size={14} color={SOFT} />
    </Pressable>
  );
}

/** The options of one placed widget, drawn from its `settings`. */
function WidgetPanel(props: { instance: WidgetInstance }) {
  const { instance } = props;
  const definition = getWidget(instance.type);
  const widget = definition?.settings?.length ? mountWidget(instance) : undefined;
  const settings = widget ? activeSettings(definition!.settings as AnySetting[], widget.ctx.config) : [];
  const index = config.widgets.findIndex((w) => w.id === instance.id);
  return (
    <Card title={nameOf(instance)}>
      {settings.map((s) => {
        const value = widget!.ctx.config[s.key];
        const change = (v: unknown) => setSetting(widget!.ctx, s.key, v);
        if (s.kind === "toggle") return <ToggleSetting key={s.key} label={s.label} description={s.description} checked={value === true} onChange={change} />;
        if (s.kind === "choice") {
          return <ChoiceSetting key={s.key} id={`${instance.id}-${s.key}`} label={s.label} description={s.description} value={String(value ?? "")} options={s.options} onChange={change} />;
        }
        if (s.kind === "text") {
          const confirm = () => confirmSetting(widget!.ctx, s.key);
          return (
            <WideSetting key={s.key} label={s.label} description={s.description}>
              <Input
                type={s.secret ? "password" : "text"}
                aria-label={s.label}
                value={String(value ?? "")}
                placeholder={s.placeholder}
                onChange={(v) => typeSetting(widget!.ctx, s.key, v)}
                onBlur={confirm}
                onSubmit={confirm}
                style={{ width: "100%" }}
              />
            </WideSetting>
          );
        }
        const path = String(value ?? "");
        const pick = () => widget!.ctx.app.openFileDialog({ title: s.label, filters: s.filters?.map((f) => ({ name: f.name, extensions: [...f.extensions] })) });
        return (
          <Setting key={s.key} label={s.label} description={path ? path.split(/[\\/]/).pop() : s.description}>
            <Row style={{ gap: 6 }}>
              {path ? <Button label={t("widgetSettings.remove")} onClick={() => change("")} /> : null}
              <Button label={t("widgetSettings.choose")} onClick={() => void pick().then((picked) => picked && change(picked))} />
            </Row>
          </Setting>
        );
      })}
      <Setting label={t("widgetSettings.order")}>
        <Row style={{ gap: 6 }}>
          <GlyphButton code={0xe70e} label={t("widgetSettings.moveBefore")} disabled={index <= 0} onClick={() => moveWidget(instance.id, -1)} />
          <GlyphButton code={0xe70d} label={t("widgetSettings.moveAfter")} disabled={index >= config.widgets.length - 1} onClick={() => moveWidget(instance.id, 1)} />
        </Row>
      </Setting>
      <Setting label={t("widgetSettings.takeOff")}>
        <Button label={t("widgetSettings.remove")} danger onClick={() => removeWidget(instance.id)} />
      </Setting>
    </Card>
  );
}

export function PlacedPage() {
  const selected = config.widgets.find((w) => w.id === widgetSettings.editing) ?? config.widgets[0];
  if (!selected) {
    return (
      <Text size={13} color={SOFT} style={{ padding: 48, textAlign: "center" }}>
        {t("gallery.barIsEmpty")}
      </Text>
    );
  }
  return (
    <Row style={{ gap: 16, align: "start" }}>
      <Column style={{ ...CARD, width: 290, shrink: 0, padding: 6 }}>
        {config.widgets.map((instance) => (
          <PlacedRow key={instance.id} instance={instance} selected={instance.id === selected.id} />
        ))}
      </Column>
      <View key={selected.id} style={{ flex: 1, minWidth: 0 }}>
        <WidgetPanel instance={selected} />
      </View>
    </Row>
  );
}

// ---------- add ----------

/** Each type's preview instance, made once: cloning ~90 default configs on every gallery render was wasted. */
const previewInstances = new Map<string, WidgetInstance>();

/** Each preview's own width, to shrink the ones wider than their card. */
const previewWidths = store<Record<string, number>>({});

const COLUMNS = 3;
const SHOT_WIDTH = 226;

function Preview(props: { definition: WidgetDefinition }) {
  const { definition } = props;
  let instance = previewInstances.get(definition.type);
  if (!instance) {
    instance = {
      id: PREVIEW_PREFIX + definition.type,
      type: definition.type,
      config: structuredClone(definition.defaultConfig) as Record<string, unknown>,
    };
    previewInstances.set(definition.type, instance);
  }
  const widget = mountWidget(instance);
  if (!widget) return null;
  const WidgetView = definition.View;
  const scale = Math.min(1, SHOT_WIDTH / (previewWidths[definition.type] ?? 1));
  return (
    <View
      // A picture: nothing in it takes the pointer, so a preview never reaches an app, a tray icon or the system.
      inert
      onSize={({ borderBox }) => {
        if (Math.abs((previewWidths[definition.type] ?? 0) - borderBox.width) > 0.5) previewWidths[definition.type] = borderBox.width;
      }}
      style={{ shrink: 0, transform: scale < 1 ? `scale(${scale.toFixed(3)})` : undefined }}
    >
      <WidgetView state={widget.state} ctx={widget.ctx} preview />
    </View>
  );
}

/** On the bar, and the one whose options "Na barra" shows. */
function add(type: string) {
  addWidget(type);
  editWidgetSettings(config.widgets.at(-1)?.id ?? null);
}

function WidgetCard(props: { definition: WidgetDefinition }) {
  const { definition } = props;
  const placed = config.widgets.filter((w) => w.type === definition.type).length;
  return (
    // width 0: the scrolled page would be as wide as the longest description asks for.
    <Column style={{ ...CARD, width: 0, grow: 1, padding: { left: 8, right: 8, top: 8, bottom: 10 }, gap: 10 }}>
      <View style={{ position: "relative", height: 84, radius: 9, background: WELL, overflow: "hidden" }}>
        {/* Out of the layout: a wide widget would widen its card. */}
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, align: "center", justify: "center" }}>
          <Preview definition={definition} />
        </View>
      </View>
      <Row style={{ align: "center", gap: 8, padding: { left: 6, right: 2 } }}>
        <Column style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={13} weight={600} color="#fff" style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
            {definition.name}
          </Text>
          <Text size={12} color={placed ? "#fff" : SOFT} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
            {placed ? t("gallery.onTheBarCount", { placed }) : definition.description}
          </Text>
        </Column>
        <GlyphButton code={0xe710} label={`${t("gallery.add")} ${definition.name}`} onClick={() => add(definition.type)} />
      </Row>
    </Column>
  );
}

const shelf = store({ category: "all" as WidgetCategory | "all", search: "" });

/** Every widget again: the window is about to open. */
export function clearShelf() {
  Object.assign(shelf, { category: "all", search: "" });
}

/** Without case or accents, so "relogio" finds "Relógio". */
const plain = (text: string) => text.toLocaleLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

export function WidgetSearch() {
  return (
    <Row style={{ align: "center", gap: 10, width: 250, height: 34, padding: { left: 12 }, radius: 9, background: WELL, borderWidth: 1, borderColor: "rgba(255,255,255,0.08)" }}>
      <FluentGlyph code={0xe721} size={14} color={SOFT} />
      <Input
        aria-label={t("gallery.search")}
        value={shelf.search}
        placeholder={t("gallery.search")}
        onChange={(v) => (shelf.search = v)}
        style={{ flex: 1, minWidth: 0, height: 32, padding: 0, borderWidth: 0, background: "rgba(0,0,0,0)" }}
      />
    </Row>
  );
}

export function AddPage() {
  const widgets = allWidgets();
  const categories = (Object.keys(categoryLabels) as WidgetCategory[]).filter((c) => widgets.some((w) => w.category === c));
  const search = plain(shelf.search.trim());
  const list = widgets
    .filter((w) => (shelf.category === "all" || w.category === shelf.category) && (!search || plain(`${w.name} ${w.description}`).includes(search)))
    .sort((a, b) => categories.indexOf(a.category) - categories.indexOf(b.category));
  const rows: (WidgetDefinition | null)[][] = [];
  for (let i = 0; i < list.length; i += COLUMNS) rows.push(Array.from({ length: COLUMNS }, (_, k) => list[i + k] ?? null));
  return (
    <Column style={{ gap: 14 }}>
      <Row style={{ gap: 4, margin: { bottom: 2 } }}>
        {(["all", ...categories] as const).map((c) => {
          const on = shelf.category === c;
          return (
            <Pressable
              key={c}
              onClick={() => (shelf.category = c)}
              style={{ height: 32, padding: { left: 11, right: 11 }, radius: 9, align: "center", justify: "center", cursor: "pointer", ...(on ? lit : { ...unlit, hover: { background: "rgba(255,255,255,0.05)" } }) }}
            >
              <Text size={13} weight={on ? 600 : 400} color={on ? "#fff" : SOFT} style={{ whiteSpace: "nowrap" }}>
                {c === "all" ? t("gallery.all") : categoryLabels[c]}
              </Text>
            </Pressable>
          );
        })}
      </Row>
      {rows.map((row) => (
        <Row key={row[0]!.type} style={{ gap: 14 }}>
          {row.map((definition, i) => (definition ? <WidgetCard key={definition.type} definition={definition} /> : <View key={i} style={{ flex: 1, basis: 0 }} />))}
        </Row>
      ))}
      {list.length ? null : (
        <Text size={13} color={SOFT} style={{ padding: 48, textAlign: "center" }}>
          {t("gallery.nothingFound")}
        </Text>
      )}
    </Column>
  );
}
