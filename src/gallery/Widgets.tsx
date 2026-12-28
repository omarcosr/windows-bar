import { Column, Input, Pressable, Row, Text, View, component, createRef, memo, onCleanup, onMount, rerender, store, type AppHandle, type SizeEvent } from "@tarve/core";
import { saveConfig, type WidgetInstance } from "../config";
import { widgetDrag } from "../dock/state";
import { t } from "../i18n";
import { FluentGlyph } from "../menu/dock-menu";
import { openPanelSettings, panelOfWidget } from "../panels/options";
import type { ClockGroup } from "../services/clock";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { mountWidget } from "../widgets/host";
import { allWidgets, getWidget } from "../widgets/registry";
import { activeSettings, confirmSetting, editWidgetSettings, setSetting, typeSetting, widgetSettings } from "../widgets/settings";
import { categoryLabels, type WidgetCategory, type WidgetContext, type WidgetDefinition, type WidgetSetting } from "../widgets/types";
import { addTo, chooseList, dropSideIn, listDragProps, moveIn, notOffered, otherBars, removeFrom, selectIn, settingsWindow, shownList, widgetsOf, type BarList } from "./bars";
import { Button, CARD, Card, Choice, ChoiceSetting, GlyphButton, lit, Setting, SOFT, ToggleSetting, unlit, WELL, WideSetting } from "./kit";

export const PREVIEW_PREFIX = "preview:";

type AnySetting = WidgetSetting<Record<string, unknown>>;

const GLYPHS: Record<WidgetCategory, number> = { clock: 0xe823, apps: 0xe71d, system: 0xe950, media: 0xe8d6, finance: 0xe9d2, productivity: 0xe73e };

// ---------- on the bar ----------

/** Which bar's widgets the widgets' pages show, while other displays have a bar. */
export function ListSwitch() {
  if (!otherBars()) return null;
  return (
    <Choice
      value={shownList()}
      options={[
        { value: "main", label: t("settings.mainDisplay") },
        { value: "others", label: t("gallery.otherDisplays") },
      ]}
      onChange={chooseList}
    />
  );
}

/** A widget's name, numbered when its bar has several of its type. */
function nameOf(list: BarList, instance: WidgetInstance) {
  const name = getWidget(instance.type)?.name ?? instance.type;
  const siblings = widgetsOf(list).filter((w) => w.type === instance.type);
  return siblings.length > 1 ? `${name} ${siblings.findIndex((w) => w.id === instance.id) + 1}` : name;
}

function PlacedRow(props: { list: BarList; instance: WidgetInstance; selected: boolean }) {
  const { list, instance, selected } = props;
  const side = dropSideIn(list, instance.id);
  return (
    <Pressable
      {...listDragProps(list, instance.id)}
      onClick={() => selectIn(list, instance.id)}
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
        {nameOf(list, instance)}
      </Text>
      <FluentGlyph code={0xe76f /* GripperBarHorizontal */} size={14} color={SOFT} />
    </Pressable>
  );
}

/**
 * What a placed widget's options read and write. The main bar's widget is set up by the bar in this
 * process; one of the other displays' bars, by theirs: here only its config, a key it lacks reading
 * as its default (setSetting and the others use only the config and save).
 */
function optionsOf(list: BarList, instance: WidgetInstance, definition: WidgetDefinition) {
  if (list === "main") {
    const widget = mountWidget(instance);
    return widget && { ctx: widget.ctx, values: widget.ctx.config, app: (): AppHandle | undefined => widget.ctx.app };
  }
  const ctx = { instanceId: instance.id, config: instance.config, save: saveConfig } as WidgetContext<Record<string, unknown>>;
  return { ctx, values: { ...definition.defaultConfig, ...instance.config }, app: () => settingsWindow };
}

/** The options of one placed widget, drawn from its `settings`. */
function WidgetPanel(props: { list: BarList; instance: WidgetInstance }) {
  const { list, instance } = props;
  const definition = getWidget(instance.type);
  const own = definition?.settings?.length ? optionsOf(list, instance, definition) : undefined;
  const settings = own ? activeSettings(definition!.settings as AnySetting[], own.values) : [];
  const widgets = widgetsOf(list);
  const index = widgets.findIndex((w) => w.id === instance.id);
  return (
    <Card title={nameOf(list, instance)}>
      {settings.map((s) => {
        const value = own!.values[s.key];
        const change = (v: unknown) => setSetting(own!.ctx, s.key, v);
        if (s.kind === "toggle") return <ToggleSetting key={s.key} label={s.label} description={s.description} checked={value === true} onChange={change} />;
        if (s.kind === "choice") {
          return <ChoiceSetting key={s.key} id={`${instance.id}-${s.key}`} label={s.label} description={s.description} value={String(value ?? "")} options={s.options} onChange={change} />;
        }
        if (s.kind === "text") {
          const confirm = () => confirmSetting(own!.ctx, s.key);
          return (
            <WideSetting key={s.key} label={s.label} description={s.description}>
              <Input
                type={s.secret ? "password" : "text"}
                aria-label={s.label}
                value={String(value ?? "")}
                placeholder={s.placeholder}
                onChange={(v) => typeSetting(own!.ctx, s.key, v)}
                onBlur={confirm}
                onSubmit={confirm}
                style={{ width: "100%" }}
              />
            </WideSetting>
          );
        }
        const path = String(value ?? "");
        const pick = () => own!.app()?.openFileDialog({ title: s.label, filters: s.filters?.map((f) => ({ name: f.name, extensions: [...f.extensions] })) });
        return (
          <Setting key={s.key} label={s.label} description={path ? path.split(/[\\/]/).pop() : s.description}>
            <Row style={{ gap: 6 }}>
              {path ? <Button label={t("widgetSettings.remove")} onClick={() => change("")} /> : null}
              <Button label={t("widgetSettings.choose")} onClick={() => void pick()?.then((picked) => picked && change(picked))} />
            </Row>
          </Setting>
        );
      })}
      {panelOfWidget(instance.type) ? (
        <Setting label={t("gallery.panels.widgetPanel")} description={t("gallery.panels.widgetPanelDescription")}>
          <Button label={t("gallery.panels.customise")} onClick={() => openPanelSettings(panelOfWidget(instance.type)!)} />
        </Setting>
      ) : null}
      <Setting label={t("widgetSettings.order")}>
        <Row style={{ gap: 6 }}>
          <GlyphButton code={0xe70e} label={t("widgetSettings.moveBefore")} disabled={index <= 0} onClick={() => moveIn(list, instance.id, -1)} />
          <GlyphButton code={0xe70d} label={t("widgetSettings.moveAfter")} disabled={index >= widgets.length - 1} onClick={() => moveIn(list, instance.id, 1)} />
        </Row>
      </Setting>
      <Setting label={t("widgetSettings.takeOff")}>
        <Button label={t("widgetSettings.remove")} danger onClick={() => removeFrom(list, instance.id)} />
      </Setting>
    </Card>
  );
}

export function PlacedPage() {
  const list = shownList();
  const widgets = widgetsOf(list);
  const selected = widgets.find((w) => w.id === widgetSettings.editing) ?? widgets[0];
  if (!selected) {
    return (
      <Text size={13} color={SOFT} style={{ padding: 48, textAlign: "center" }}>
        {list === "main" ? t("gallery.barIsEmpty") : t("gallery.otherDisplaysEmpty")}
      </Text>
    );
  }
  return (
    <Row style={{ gap: 16, align: "start" }}>
      <Column style={{ ...CARD, width: 290, shrink: 0, padding: 6 }}>
        {widgets.map((instance) => (
          <PlacedRow key={instance.id} list={list} instance={instance} selected={instance.id === selected.id} />
        ))}
      </Column>
      <View key={selected.id} style={{ flex: 1, minWidth: 0 }}>
        <WidgetPanel list={list} instance={selected} />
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
const ROW_GAP = 14;
/**
 * A card's place in its row: width 0 (the scrolled page would be as wide as the longest description
 * asks for), then an equal share of the row past its border and padding, which an empty place at the
 * end of the last row takes too: without them it came out narrower and the cards 6-12 px wider.
 */
const PLACE = { width: 0, grow: 1, borderWidth: 1, padding: { left: 8, right: 8 } } as const;

/**
 * Only the cards in the rows in view, and one more row on each side, draw their previews; the others
 * are the same each render and are skipped (memo). Each preview costs ~0.6 ms every time the window
 * renders (any store it reads, an icon landing), and the window renders all that it shows: the ~90
 * previews made each render of the page take ~65 ms. Every card stays in the window, so Tab and a
 * screen reader reach them all.
 */
const OVERSCAN = 1;
/**
 * In px of the page: the scroll offset, the viewport's height, where the rows start, a row's height
 * (all rows are alike), what follows the rows, and how many rows the page has. Measured once laid out;
 * until then as the window first opens (1040×770), so the first opening draws no rows it then drops.
 */
const geometry = { offset: 0, viewport: 724, rowsTop: 108, rowHeight: 153, below: 32, rows: 0 };
/** Bumped when other rows come into view. */
const viewMoved = store({ n: 0 });
let shownSpan = "";
const pageScroll = createRef();
const rowsMarker = createRef();

/**
 * The rows in view out of `rows`, and `overscan` more on each side. A shorter list (a search, a
 * category) makes the scroll area pull its offset back without an `onScroll`: the offset is clamped
 * here as it does.
 */
function span(rows: number, overscan = OVERSCAN) {
  const step = geometry.rowHeight + ROW_GAP;
  const end = geometry.rowsTop + rows * step - ROW_GAP + geometry.below;
  geometry.offset = Math.max(0, Math.min(geometry.offset, end - geometry.viewport));
  const top = geometry.offset - geometry.rowsTop;
  const first = Math.min(rows - 1, Math.max(0, Math.floor(top / step) - overscan));
  const last = Math.min(rows - 1, Math.max(first, Math.floor((top + geometry.viewport) / step) + overscan));
  return { first, last, step };
}

function followView() {
  const { first, last } = span(geometry.rows);
  if (`${first}-${last}` !== shownSpan) viewMoved.n++;
  syncClocks();
}

/** Each type's preview clocks (host.ts), once its preview is set up. */
const previewClocks = new Map<string, ClockGroup>();
/** The types in each row the page shows; none while it is not shown. */
let shelfRows: string[][] = [];
/** Whether the window can be seen (followGallerySight in Gallery.tsx). */
let gallerySeen = () => true;
const askGallery = () => gallerySeen();

/**
 * A preview's clocks move it (the time it shows) while its card is in view and, asked as each wake
 * comes due, the window can be seen: one wake a minute, or a second where it shows seconds.
 */
function syncClocks() {
  const { first, last } = span(geometry.rows, 0);
  const inView = new Set(shelfRows.slice(first, last + 1).flat());
  for (const [type, clocks] of previewClocks) clocks.rest(!inView.has(type));
}

/** How the previews' clocks ask whether the window can be seen. */
export function seeGalleryBy(seen: () => boolean) {
  gallerySeen = seen;
}

/** The window may be seen again: previews in view that missed a wake meanwhile catch up now. */
export function catchUpPreviews() {
  if (!previewClocks.size || !gallerySeen()) return;
  for (const clocks of previewClocks.values()) clocks.catchUp();
}

/** Where the rows start in the page and what follows them: laid-out boxes, not moved by the scroll. */
function measureRows() {
  const marker = rowsMarker.current;
  const scroll = pageScroll.current;
  if (!marker || !scroll) return;
  void Promise.all([marker.measureAsync(), scroll.measureAsync()]).then(([rows, page]) => {
    if (!rows || !page) return;
    geometry.rowsTop = rows.y - page.y;
    geometry.below = (page.scrollMaxY ?? 0) + geometry.viewport - geometry.rowsTop - rows.borderHeight;
    followView();
  });
}

/** The page's scroll area (Gallery.tsx), followed to draw the rows in view. */
export const shelfScroll = {
  ref: pageScroll,
  onScroll(offset: number) {
    geometry.offset = offset;
    followView();
  },
  onSize({ borderBox }: SizeEvent) {
    geometry.viewport = borderBox.height;
    followView();
    measureRows();
  },
};

function onRowSize({ borderBox }: SizeEvent) {
  if (Math.abs(borderBox.height - geometry.rowHeight) < 0.5) return;
  geometry.rowHeight = borderBox.height;
  followView();
}

/** Focus scrolls what it lands on into view and reports no onScroll (docs/tarve-gaps.md): the offset is read back. */
function followFocus() {
  void pageScroll.current?.measureAsync().then((box) => {
    if (box?.scrollY === undefined) return;
    geometry.offset = box.scrollY;
    followView();
  });
}

/**
 * The previews come one at a time, in the page's order, each once the one before is on screen: the
 * ~90 at once (their setups and first renders) held the JS thread for a third of a second and more,
 * and the bar's frames and input with it. A card's well keeps its size, so nothing moves as its
 * preview comes. A type drawn since the page showed comes back at once (a search narrowing the
 * list), up to AT_ONCE in one render; the rest come in turn. The page's rows still to mount wait in
 * the same line: two lines going at once ran in the same turn.
 */
const drawn = new Set<string>();
const waiting: (() => void)[] = [];
/** A preview or rows are on their way to the screen: the next one waits for them. */
let drawing = false;
const AT_ONCE = 10;
let atOnce = 0;

function drawNext() {
  const draw = waiting.shift();
  drawing = !!draw;
  draw?.();
}

function queue(draw: () => void) {
  waiting.push(draw);
  if (!drawing) {
    drawing = true;
    setTimeout(drawNext, 0);
  }
}

function unqueue(draw: () => void) {
  const at = waiting.indexOf(draw);
  if (at >= 0) waiting.splice(at, 1);
}

function drawAtOnce(type: string) {
  if (!drawn.has(type)) return false;
  if (atOnce === 0) queueMicrotask(() => (atOnce = 0));
  return ++atOnce <= AT_ONCE;
}

/** The page shows again: every preview comes in turn. */
function redraw() {
  drawn.clear();
  waiting.length = 0;
  drawing = false;
}

/** A type's preview widget, set up on first use. */
function previewOf(definition: WidgetDefinition) {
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
  if (widget?.clocks && previewClocks.get(definition.type) !== widget.clocks) {
    previewClocks.set(definition.type, widget.clocks);
    widget.clocks.sight(askGallery);
    // Out of a render: a clock woken late catches up, which renders.
    queueMicrotask(syncClocks);
  }
  return widget;
}

const Preview = component((props: { definition: WidgetDefinition }) => {
  let shown = drawAtOnce(props.definition.type);
  // Drawn in turn, not on screen yet.
  let pending = false;
  let render: ReturnType<typeof setTimeout> | undefined;
  const onScreen = () => {
    if (!pending) return;
    pending = false;
    setTimeout(drawNext, 0);
  };
  if (!shown) {
    const again = rerender();
    // Its setup in its turn and its first render in the next: a setup's first reading (a poller's,
    // up to ~17 ms) and the render together ran past a frame.
    const draw = () => {
      pending = true;
      try {
        previewOf(props.definition);
      } catch (error) {
        // Its render sets it up again, and reports what fails there.
        console.error(`[gallery] ${props.definition.type}`, error);
      }
      render = setTimeout(() => {
        render = undefined;
        shown = true;
        again();
      }, 0);
    };
    queue(draw);
    onCleanup(() => {
      unqueue(draw);
      clearTimeout(render);
      onScreen();
    });
  }
  return ({ definition }) => (shown ? <PreviewView definition={definition} onScreen={onScreen} /> : null);
});

const PreviewView = component((props: { definition: WidgetDefinition; onScreen: () => void }) => {
  drawn.add(props.definition.type);
  onMount(() => props.onScreen());
  return ({ definition }) => {
    const widget = previewOf(definition);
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
  };
});

/** On the bar whose widgets the page shows, and the one whose options "Na barra" shows. */
function add(type: string) {
  const list = shownList();
  addTo(list, type);
  editWidgetSettings(widgetsOf(list).at(-1)?.id ?? null);
}

/** `live`: in the rows in view, with its preview; a card out of them renders again only when what it shows changes. `off`: why it cannot go on the bar shown. */
const WidgetCard = memo(
  (props: { definition: WidgetDefinition; placed: number; off?: string; live: boolean }) => {
    const { definition, placed, off } = props;
    return (
      <Column style={{ ...CARD, ...PLACE, padding: { ...PLACE.padding, top: 8, bottom: 10 }, gap: 10 }}>
        <View style={{ position: "relative", height: 84, radius: 9, background: WELL, overflow: "hidden" }}>
          {/* Out of the layout: a wide widget would widen its card. */}
          <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, align: "center", justify: "center" }}>
            {props.live ? <Preview definition={definition} /> : null}
          </View>
        </View>
        <Row style={{ align: "center", gap: 8, padding: { left: 6, right: 2 } }}>
          <Column style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text size={13} weight={600} color="#fff" style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
              {definition.name}
            </Text>
            {off ? (
              <Text size={12} color={SOFT}>
                {off}
              </Text>
            ) : (
              <Text size={12} color={placed ? "#fff" : SOFT} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
                {placed ? t("gallery.onTheBarCount", { placed }) : definition.description}
              </Text>
            )}
          </Column>
          <GlyphButton code={0xe710} label={`${t("gallery.add")} ${definition.name}`} disabled={!!off} onClick={() => add(definition.type)} onFocus={followFocus} />
        </Row>
      </Column>
    );
  },
  (before, now) => !before.live && !now.live && before.definition === now.definition && before.placed === now.placed && before.off === now.off,
);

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
        onFocus={followFocus}
        style={{ flex: 1, minWidth: 0, height: 32, padding: 0, borderWidth: 0, background: "rgba(0,0,0,0)" }}
      />
    </Row>
  );
}

export function AddPage() {
  return <Shelf />;
}

/**
 * Rows mounted per turn past those in view as the page opens: all ~33 at once held the thread ~12 ms
 * more on a first opening. The rows still to come are a spacer of their height.
 */
const ROWS_AT_ONCE = 6;

const Shelf = component(() => {
  redraw();
  // A new scroll area, at the top.
  geometry.offset = 0;
  onMount(measureRows);
  let mounted = 0;
  let queued = false;
  let handOn = false;
  const again = rerender();
  const mountMore = () => {
    queued = false;
    handOn = true;
    mounted += ROWS_AT_ONCE;
    again();
  };
  onCleanup(() => {
    unqueue(mountMore);
    shelfRows = [];
    syncClocks();
  });
  return () => {
    const widgets = allWidgets();
    const categories = (Object.keys(categoryLabels) as WidgetCategory[]).filter((c) => widgets.some((w) => w.category === c));
    const search = plain(shelf.search.trim());
    const list = widgets
      .filter((w) => (shelf.category === "all" || w.category === shelf.category) && (!search || plain(`${w.name} ${w.description}`).includes(search)))
      .sort((a, b) => categories.indexOf(a.category) - categories.indexOf(b.category));
    const rows: (WidgetDefinition | null)[][] = [];
    for (let i = 0; i < list.length; i += COLUMNS) rows.push(Array.from({ length: COLUMNS }, (_, k) => list[i + k] ?? null));
    void viewMoved.n;
    geometry.rows = rows.length;
    shelfRows = rows.map((row) => row.flatMap((definition) => (definition ? [definition.type] : [])));
    queueMicrotask(syncClocks);
    const { first, last, step } = span(rows.length);
    shownSpan = `${first}-${last}`;
    mounted = Math.min(rows.length, Math.max(mounted, last + 1));
    if (mounted < rows.length && !queued) {
      queued = true;
      queue(mountMore);
    }
    // The next in line once this render is out, as a preview's once it is on screen.
    if (handOn) {
      handOn = false;
      queueMicrotask(() => setTimeout(drawNext, 0));
    }
    const placed = new Map<string, number>();
    const bar = shownList();
    for (const w of widgetsOf(bar)) placed.set(w.type, (placed.get(w.type) ?? 0) + 1);
    return (
      <Column style={{ gap: ROW_GAP }}>
        <Row style={{ gap: 4, margin: { bottom: 2 } }}>
          {(["all", ...categories] as const).map((c) => {
            const on = shelf.category === c;
            return (
              <Pressable
                key={c}
                onClick={() => (shelf.category = c)}
                onFocus={followFocus}
                style={{ height: 32, padding: { left: 11, right: 11 }, radius: 9, align: "center", justify: "center", cursor: "pointer", ...(on ? lit : { ...unlit, hover: { background: "rgba(255,255,255,0.05)" } }) }}
              >
                <Text size={13} weight={on ? 600 : 400} color={on ? "#fff" : SOFT} style={{ whiteSpace: "nowrap" }}>
                  {c === "all" ? t("gallery.all") : categoryLabels[c]}
                </Text>
              </Pressable>
            );
          })}
        </Row>
        {rows.length ? (
          <Column ref={rowsMarker} style={{ gap: ROW_GAP }}>
            {rows.slice(0, mounted).map((row, at) => (
              <Row key={row[0]!.type} onSize={at === 0 ? onRowSize : undefined} style={{ gap: ROW_GAP }}>
                {row.map((definition, i) =>
                  definition ? (
                    <WidgetCard key={definition.type} definition={definition} placed={placed.get(definition.type) ?? 0} off={notOffered(bar, definition.type)} live={at >= first && at <= last} />
                  ) : (
                    <View key={i} style={{ ...PLACE, borderColor: "rgba(0,0,0,0)" }} />
                  ),
                )}
              </Row>
            ))}
            {mounted < rows.length ? <View key="to come" style={{ height: (rows.length - mounted) * step - ROW_GAP }} /> : null}
          </Column>
        ) : (
          <Text size={13} color={SOFT} style={{ padding: 48, textAlign: "center" }}>
            {t("gallery.nothingFound")}
          </Text>
        )}
      </Column>
    );
  };
});
