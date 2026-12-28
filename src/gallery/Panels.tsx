import { Column, Input, Pressable, Row, Scroll, Switch, Text, View, component, createRef, memo, onMount, store, viewport, type VNode } from "@tarve/core";
import { config } from "../config";
import { openBarSettings } from "../dock/widget-menu";
import { t } from "../i18n";
import { FluentGlyph } from "../menu/dock-menu";
import { closePanel, panelPreview, type PanelSpec } from "../menu/panel";
import { barSurfaceAlpha, readableOpacity } from "../menu/popup";
import { disksPanel, driveName } from "../panels/disks";
import { homeHarness, homePanel } from "../panels/home";
import {
  PANEL_IDS,
  barLook,
  baseWidth,
  canHide,
  chooseLook,
  isCustomised,
  isLookCustomised,
  listSpecs,
  lookSpecs,
  moveItem,
  moveItemBy,
  panelLook,
  panelOptions,
  resetLook,
  resetPanel,
  resetPanels,
  setItemShown,
  setPanelSettingsOpener,
  setValue,
  sharedLook,
  updateLook,
  updatePanel,
  valueSpecs,
  type IntSpec,
  type LookKey,
  type LookValues,
  type PanelId,
  type ValueKey,
  type ValueSpec,
} from "../panels/options";
import { processorPanel } from "../panels/processor";
import { quickHardwarePoller, quickPanel, quickUnavailable } from "../panels/quick";
import { disks } from "../services/hardware-perf";
import { notifications } from "../services/notifications";
import { quiet } from "../services/quiet";
import { taskbarPrefs } from "../services/taskbar-prefs";
import { lightMaterial, setSeeThrough } from "../theme";
import { setDarkCards } from "../widgets/form";
import { pageHeight, releasePage, setGalleryPage } from "./Gallery";
import { Button, Card, Choice, ChoiceSetting, GlyphButton, lit, RangeSetting, Setting, SOFT, Swatches, ToggleSetting, unlit, WideSetting } from "./kit";

/**
 * The settings window's Panels page: first the look all four panels share (by default the bar's),
 * then, for the panel picked, its blocks and their items switched on and off and put in order
 * (dragged, or moved with the arrow keys or the buttons) and the values of each block, beside the
 * real panel drawn as it is set, on a surface of its own (panelPreview): what the dock's panel shows
 * and does never reaches it, nor it the dock's. Everything is written through panels/options.ts as
 * it changes.
 */

const view = store({
  panel: "quick" as PanelId,
  /** The block whose options show ("": the first one on). */
  block: "",
  /** The row being dragged: its list and item, and the row under it. */
  dragList: "",
  dragItem: "",
  over: "",
  /** The preview's height, unscaled. */
  height: 480,
  /** The preview's column's width, as last laid out; at first, about the default window's. */
  aside: 380,
  /** The accent typed while it is not a colour yet. */
  hex: undefined as string | undefined,
  /** showPanelOptions waits for the page: then the panel's section goes to the top (Land). */
  land: false,
});

/** What the preview draws for each panel: the real one; a harness puts demo panels in. */
export const panelPreviews: Record<PanelId, () => PanelSpec> = {
  quick: () => quickPanel,
  home: () => homePanel,
  processor: () => processorPanel,
  disks: () => disksPanel,
};

/** For a harness: the page's state. */
export const panelsPageState = view;

/** The preview's surface. */
const preview = panelPreview();

/** For a harness: the id of the panel the preview shows ("" when none). */
export const panelsPreviewId = preview.shownId;

/** Shows the Panels page at panel `id`, its section at the top (in the window already open). */
export function showPanelOptions(id: PanelId) {
  view.panel = id;
  view.block = "";
  view.land = true;
  setGalleryPage("panels", true);
}

/** The section of the panel picked: its chooser and cards. */
const section = createRef();

/** The page is laid out with the panel showPanelOptions asked for: its section goes to the top of the scroll area, and the page shows. */
function land() {
  // Until the scroll area has its height, the section has not the room to reach its top.
  if (!view.land || !section.current || !pageHeight()) return;
  section.current.scrollIntoView({ block: "start" });
  view.land = false;
  releasePage();
}

const Land = () => {
  if (view.land) setTimeout(land, 0);
  return null;
};

// The panels' Customise button: the panel gives way to the settings window, open at it.
setPanelSettingsOpener((id) => {
  void closePanel();
  openBarSettings();
  showPanelOptions(id);
});

// ---------- names ----------

const tr = t as unknown as (key: string, options?: Record<string, unknown>) => string;
const panelName = (id: PanelId) => tr(`panels.options.panel.${id}`);
const listName = (id: PanelId, list: string) => tr(`panels.options.list.${id}.${list}`);
function itemName(id: PanelId, list: string, item: string) {
  if (list !== "drives") return tr(`panels.options.item.${id}.${list}.${item}`);
  const drive = disks.list.find((d) => d.letter === item);
  return drive ? driveName(drive) : item;
}
const valueName = (id: PanelId, key: string) => tr(`panels.options.value.${id}.${key}`);
/** Items this PC has no hardware for (the panel leaves them out): said on their row, not offered as if they worked. */
const UNAVAILABLE: Partial<Record<PanelId, (list: string, item: string) => boolean>> = { quick: quickUnavailable };
/** Home's Do not disturb switch shows only where Windows lets it be set and read (home.tsx): read, and it cannot. */
const homeDndMissing = () => quiet.checked && (!quiet.canSetDnd || (quiet.ready && quiet.dnd === null));
/** The same for values. */
const VALUE_UNAVAILABLE: Partial<Record<PanelId, (key: string) => boolean>> = { home: (key) => key === "dndSwitch" && homeDndMissing() };
/** What tells a panel's UNAVAILABLE items and values, held while its options show. */
const HARDWARE: Partial<Record<PanelId, { acquire(): () => void }>> = { quick: quickHardwarePoller, home: { acquire: () => homeHarness.dndSource.hold() } };
const Hardware = component<{ id: PanelId }>((props) => {
  onMount(() => HARDWARE[props.id]?.acquire());
  return () => null;
});
const choiceName = (id: PanelId, key: string, option: string) => tr(`panels.options.choice.${id}.${key}.${option}`);
const lookName = (key: string) => tr(`panels.options.look.${key}`);
const lookChoiceName = (key: string, option: string) => tr(`panels.options.lookChoice.${key}.${option}`);

const UNITS: Record<string, string> = { widthScale: "%", radius: " px", maxHeight: " px", textScale: "%", opacity: "%", speed: "%", dropAmount: "%", dropSpeed: "%", warn: "%", danger: "%" };
/** Where a limit starts when it is switched on from "automatic". */
const LIMIT_FROM: Record<string, number> = { maxHeight: 640, maxItems: 6 };

/** Values that only apply with another one's choice. */
function applies(key: string, values: Record<string, unknown>) {
  if (key === "widthScale") return values.width === "custom";
  if (key === "radius") return values.corners === "custom";
  if (key === "opacity") return values.transparency === "custom";
  if (key === "accentColor") return values.accent === "custom";
  if (key === "speed") return values.animation !== "none";
  // How things open does something only where they move: not with no motion, here or in Windows.
  if (key === "opening") return values.animation !== "none" && !viewport().reducedMotion;
  if (key === "dropAmount" || key === "dropSpeed") return values.animation !== "none" && !viewport().reducedMotion && values.opening === "drop";
  if (key === "customName") return values.greetingName === "custom";
  return true;
}

/** The look's groups: all the bar opens shares the first three, the last is the panels' own. */
const LOOK_GROUPS: { title: "gallery.panels.textAndShape" | "gallery.panels.materialAndColor" | "gallery.panels.motion" | "gallery.panels.panelsOnly"; keys: LookKey[] }[] = [
  { title: "gallery.panels.textAndShape", keys: ["density", "textScale", "corners", "radius"] },
  { title: "gallery.panels.materialAndColor", keys: ["material", "transparency", "opacity", "accent", "accentColor"] },
  { title: "gallery.panels.motion", keys: ["animation", "speed", "opening", "dropAmount", "dropSpeed"] },
  { title: "gallery.panels.panelsOnly", keys: ["width", "widthScale", "maxHeight", "openOn"] },
];

const ACCENTS = [
  ["#0078d4", "gallery.panels.colorBlue"],
  ["#8764b8", "gallery.panels.colorPurple"],
  ["#e3008c", "gallery.panels.colorPink"],
  ["#da3b01", "gallery.panels.colorOrange"],
  ["#107c10", "gallery.panels.colorGreen"],
  ["#038387", "gallery.panels.colorTeal"],
] as const;

// ---------- changes ----------

const changeValue = (id: PanelId, key: string, value: unknown) => updatePanel(id, (o) => setValue(id, o, key as ValueKey<PanelId>, value));
/** What the panels show now: the bar's corners, the opacity a surface takes as the bar (popup.ts barSurfaceAlpha). */
const shownLook = () => ({
  radius: panelLook(view.panel).radius,
  opacity: Math.round(barSurfaceAlpha() * 100),
});
const changeLook = (key: string, value: unknown) => updateLook((l) => chooseLook(l, key as LookKey, value, shownLook()));

// ---------- rows that move ----------

const DRAG = "pn-row:";

/** The item a drag carries, when it is one of list `list`'s. */
function dragged(source: string, list: string) {
  const prefix = `${DRAG}${list}:`;
  return source.startsWith(prefix) ? source.slice(prefix.length) : null;
}

/**
 * One block or item: a grip, its name, its switch and the buttons that move it. The row takes a drag
 * onto another row of its list and, focused (by Tab, or a click on it), the arrow keys: up and down
 * move it, Enter or Space picks a block. Only a focusable View hears keys, and only a Pressable
 * drags: the one holds the other.
 */
function ItemRow(props: { id: PanelId; list: string; item: string; among: readonly string[]; reorder: boolean; selected?: boolean; onSelect?: () => void }) {
  const { id, list, item, among } = props;
  const options = panelOptions(id);
  const state = (options.lists as Record<string, { order: readonly string[]; hidden: readonly string[] }>)[list]!;
  const on = !state.hidden.includes(item);
  const name = itemName(id, list, item);
  const missing = UNAVAILABLE[id]?.(list, item) ?? false;
  const at = among.indexOf(item);
  const lastOn = on && !canHide(id, options, list as never, item);
  const move = (by: number) => updatePanel(id, (o) => moveItemBy(id, o, list as never, item, by, among));
  const over = view.dragList === list && view.over === item && view.dragItem !== "" && view.dragItem !== item;
  const above = over && among.indexOf(view.dragItem) > at;
  const drag = props.reorder
    ? {
        draggable: true,
        dropTarget: true,
        onDragStart: () => {
          view.dragList = list;
          view.dragItem = item;
        },
        onDragEnter: (source: string) => {
          if (dragged(source, list)) view.over = item;
        },
        onDragLeave: () => {
          if (view.over === item) view.over = "";
        },
        onDrop: (event: { source: string }) => {
          const from = dragged(event.source, list);
          if (from) updatePanel(id, (o) => moveItem(id, o, list as never, from, item));
        },
        onDragEnd: () => {
          view.dragList = view.dragItem = view.over = "";
        },
      }
    : {};
  const keys = createRef();
  return (
    <View
      ref={keys}
      id={`pn-key:${list}:${item}`}
      role="listitem"
      aria-label={(props.reorder ? t("gallery.panels.rowLabel", { name, position: at + 1, count: among.length }) : name) + (missing ? `, ${t("gallery.panels.notAvailable")}` : "")}
      aria-description={props.reorder ? t("gallery.panels.rowHint") : undefined}
      focusable
      onKeyDown={(key) => {
        if ((key === "Enter" || key === "Space" || key === " ") && props.onSelect) props.onSelect();
        if (!props.reorder) return;
        if (key === "ArrowUp") move(-1);
        else if (key === "ArrowDown") move(1);
      }}
      style={{ radius: 9 }}
    >
      <Pressable
        id={`${DRAG}${list}:${item}`}
        {...drag}
        focusable={false}
        onClick={() => {
          keys.current?.focus();
          props.onSelect?.();
        }}
        style={{
          position: "relative",
          direction: "row",
          align: "center",
          gap: 10,
          height: 42,
          padding: { left: 10, right: 8 },
          radius: 9,
          cursor: props.onSelect ? "pointer" : "default",
          opacity: view.dragList === list && view.dragItem === item ? 0.4 : 1,
          ...(props.selected ? lit : { ...unlit, hover: { background: "rgba(255,255,255,0.05)" } }),
        }}
      >
        {over ? <View style={{ position: "absolute", left: 6, right: 6, height: 3, radius: 2, background: taskbarPrefs.accent, [above ? "top" : "bottom"]: -3 }} /> : null}
        {props.reorder ? <FluentGlyph code={0xe76f /* GripperBarHorizontal */} size={14} color={SOFT} /> : null}
        <Column style={{ flex: 1, minWidth: 0 }}>
          <Text size={13} color={on && !missing ? "#fff" : SOFT} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
            {name}
          </Text>
          {missing ? (
            <Text size={11.5} color={SOFT} style={{ whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
              {t("gallery.panels.notAvailable")}
            </Text>
          ) : null}
        </Column>
        <Switch
          id={`pn-switch:${list}:${item}`}
          label=""
          aria-label={t("gallery.panels.show", { name })}
          aria-description={lastOn ? t("gallery.panels.lastBlock") : undefined}
          checked={on}
          disabled={lastOn}
          onCheckedChange={(v) => updatePanel(id, (o) => setItemShown(id, o, list as never, item, v))}
          style={{ gap: 0 }}
        />
        {props.reorder ? (
          <Row style={{ gap: 4 }}>
            <GlyphButton code={0xe70e /* ChevronUp */} label={t("gallery.panels.moveUp", { name })} disabled={at <= 0} onClick={() => move(-1)} />
            <GlyphButton code={0xe70d /* ChevronDown */} label={t("gallery.panels.moveDown", { name })} disabled={at >= among.length - 1} onClick={() => move(1)} />
          </Row>
        ) : null}
      </Pressable>
    </View>
  );
}

/** A list's rows, in the user's order; `among`: only those items (the drives present). */
function ListRows(props: { id: PanelId; list: string; among?: readonly string[]; select?: boolean }) {
  const { id, list } = props;
  const spec = listSpecs(id)[list]!;
  const state = (panelOptions(id).lists as Record<string, { order: readonly string[] }>)[list]!;
  const items = props.among ? state.order.filter((i) => props.among!.includes(i)) : state.order;
  const selected = selectedBlock(id);
  return (
    <Column style={{ gap: 2 }}>
      {items.map((item) => (
        <ItemRow
          key={item}
          id={id}
          list={list}
          item={item}
          among={items}
          reorder={spec.reorder}
          selected={props.select ? item === selected : undefined}
          onSelect={props.select ? () => (view.block = item) : undefined}
        />
      ))}
    </Column>
  );
}

/** The block whose options show: the one picked, else the first one on. */
function selectedBlock(id: PanelId) {
  const blocks = panelOptions(id).lists.blocks as { order: readonly string[]; hidden: readonly string[] };
  if (blocks.order.includes(view.block)) return view.block;
  return blocks.order.find((b) => !blocks.hidden.includes(b)) ?? blocks.order[0]!;
}

// ---------- values ----------

/** How often a slider's value reaches the panels while the thumb moves, ms: each one is saved and renders the window with the preview, and an open panel, anew. */
const SLIDE_EVERY = 100;
/** These lay all of the preview's text (and an open panel's) out at sizes not drawn before: a ~15 ms frame each. */
const RELAYOUT_EVERY: Record<string, number> = { textScale: 400, widthScale: 400 };

function ValueSetting(props: { id: string; name: string; label: string; spec: ValueSpec; value: unknown; optionLabel: (option: string) => string; description?: string; missing?: boolean; onChange: (value: unknown) => void }) {
  const { spec, label, value, onChange } = props;
  if (spec.kind === "bool" && props.missing)
    return (
      <Setting label={label} description={t("gallery.panels.notAvailable")}>
        <Switch id={`pn-value:${props.name}`} label="" aria-label={label} aria-description={t("gallery.panels.notAvailable")} checked={value === true} onCheckedChange={onChange} style={{ gap: 0 }} />
      </Setting>
    );
  if (spec.kind === "bool") return <ToggleSetting label={label} description={props.description} checked={value === true} onChange={onChange} />;
  if (spec.kind === "choice")
    return (
      <ChoiceSetting
        id={`pn-${props.id}-${props.name}`}
        label={label}
        description={props.description}
        value={String(value)}
        options={spec.options.map((o) => ({ value: o, label: props.optionLabel(o) }))}
        onChange={onChange}
      />
    );
  if (spec.kind === "int") {
    const unit = UNITS[props.name] ?? "";
    if (spec.off === undefined) return <RangeSetting id={`pn-range:${props.id}:${props.name}`} label={label} description={props.description} value={Number(value)} min={spec.min} max={spec.max} step={spec.step} unit={unit} every={RELAYOUT_EVERY[props.name] ?? SLIDE_EVERY} onChange={(v) => onChange(Math.round(v))} />;
    const auto = value === spec.off;
    return (
      <>
        <Setting label={label} description={auto ? t(props.name === "maxHeight" ? "gallery.panels.autoHeight" : "gallery.panels.autoItems") : props.description}>
          <Choice
            value={auto ? "auto" : "limit"}
            options={[
              { value: "auto", label: t("gallery.panels.auto") },
              { value: "limit", label: t("gallery.panels.limit") },
            ]}
            onChange={(c) => onChange(c === "auto" ? spec.off : (LIMIT_FROM[props.name] ?? spec.min))}
          />
        </Setting>
        <RangeSetting id={`pn-range:${props.id}:${props.name}`} label={label} when={!auto} value={auto ? spec.min : Number(value)} min={spec.min} max={spec.max} step={spec.step} unit={unit} every={RELAYOUT_EVERY[props.name] ?? SLIDE_EVERY} onChange={(v) => onChange(Math.round(v))} />
      </>
    );
  }
  if (spec.kind === "text")
    return (
      <WideSetting label={label} description={props.description}>
        <Input aria-label={label} value={String(value)} placeholder={t("gallery.panels.namePlaceholder")} maxLength={spec.max} onChange={onChange} style={{ width: "100%" }} />
      </WideSetting>
    );
  if (spec.kind === "color")
    return (
      <Setting label={label} description={props.description}>
        <Row style={{ gap: 10, align: "center" }}>
          <Swatches
            value={String(value)}
            colors={ACCENTS.map(([color, name]) => ({ value: color, label: t(name), color }))}
            onChange={(v) => {
              view.hex = undefined;
              onChange(v);
            }}
          />
          <Input
            aria-label={t("gallery.panels.hex")}
            value={view.hex ?? String(value)}
            placeholder="#rrggbb"
            maxLength={7}
            onChange={(v) => {
              view.hex = v;
              if (/^#[0-9a-f]{6}$/i.test(v)) onChange(v);
            }}
            onBlur={() => (view.hex = undefined)}
            style={{ width: 92 }}
          />
        </Row>
      </Setting>
    );
  return <MutedApps label={label} value={value as readonly string[]} onChange={onChange} />;
}

/** The senders of the notifications listed now, and those muted before: a switch each. */
function MutedApps(props: { label: string; value: readonly string[]; onChange: (value: string[]) => void }) {
  const rows: { id: string; name: string }[] = [];
  for (const item of notifications.items) if (item.aumid && !rows.some((r) => r.id === item.aumid)) rows.push({ id: item.aumid, name: item.app || item.aumid });
  for (const id of props.value) if (!rows.some((r) => r.id === id)) rows.push({ id, name: id.split(/[!\\]/).pop() || id });
  return (
    <WideSetting label={props.label} description={rows.length ? t("gallery.panels.mutedHint") : t("gallery.panels.noApps")}>
      {rows.map((r) => (
        <Row key={r.id} style={{ align: "center", gap: 10, minHeight: 32 }}>
          <Text size={13} color="#fff" style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
            {r.name}
          </Text>
          <Switch
            label=""
            aria-label={t("gallery.panels.mute", { name: r.name })}
            checked={props.value.includes(r.id)}
            onCheckedChange={(on) => props.onChange(on ? [...props.value, r.id] : props.value.filter((v) => v !== r.id))}
            style={{ gap: 0 }}
          />
        </Row>
      ))}
    </WideSetting>
  );
}

/** The panel's own values tied to `block` (undefined: those tied to none). */
function PanelValues(props: { id: PanelId; block?: string }) {
  const { id } = props;
  const values = panelOptions(id).values as Record<string, unknown>;
  return (
    <>
      {Object.entries(valueSpecs(id))
        .filter(([key, spec]) => spec.block === props.block && applies(key, values))
        .map(([key, spec]) => (
          <ValueSetting
            key={key}
            id={id}
            name={key}
            label={valueName(id, key)}
            spec={spec}
            value={values[key]}
            missing={VALUE_UNAVAILABLE[id]?.(key) ?? false}
            optionLabel={(o) => choiceName(id, key, o)}
            onChange={(v) => changeValue(id, key, v)}
          />
        ))}
    </>
  );
}

// ---------- cards ----------

function BlocksCard(props: { id: PanelId }) {
  return (
    <Card title={t("gallery.panels.blocks")}>
      <Text size={12} color={SOFT} style={{ padding: { top: 2, bottom: 10 } }}>
        {t("gallery.panels.blocksHint")}
      </Text>
      <View style={{ margin: { left: -8, right: -8 }, padding: { bottom: 8 } }}>
        <ListRows id={props.id} list="blocks" select />
      </View>
    </Card>
  );
}

function BlockCard(props: { id: PanelId }) {
  const { id } = props;
  const block = selectedBlock(id);
  const lists = Object.entries(listSpecs(id)).filter(([, spec]) => spec.block === block);
  const hasValues = Object.values(valueSpecs(id)).some((spec) => spec.block === block);
  return (
    <Card key={`${id}:${block}`} title={itemName(id, "blocks", block)}>
      {id === "home" && block === "calendar" ? (
        <Text size={12} color={SOFT} style={{ padding: { top: 2, bottom: 10 } }}>
          {t("gallery.panels.calendarHint")}
        </Text>
      ) : null}
      {lists.length === 1 ? (
        // The block's one list: the card's title names it.
        <View style={{ margin: { left: -8, right: -8 }, padding: { top: 2, bottom: 8 } }}>
          <ListRows id={id} list={lists[0]![0]} />
        </View>
      ) : (
        lists.map(([list]) => (
          <WideSetting key={list} label={listName(id, list)}>
            <View style={{ margin: { left: -8, right: -8 } }}>
              <ListRows id={id} list={list} />
            </View>
          </WideSetting>
        ))
      )}
      <PanelValues id={id} block={block} />
      {!lists.length && !hasValues ? (
        <Text size={12} color={SOFT} style={{ padding: { top: 6, bottom: 12 } }}>
          {t("gallery.panels.noOptions")}
        </Text>
      ) : null}
    </Card>
  );
}

/** The values tied to no block, and the drives. */
function GeneralCard(props: { id: PanelId }) {
  const { id } = props;
  const lists = Object.entries(listSpecs(id)).filter(([list, spec]) => list !== "blocks" && spec.block === undefined);
  const hasValues = Object.values(valueSpecs(id)).some((spec) => spec.block === undefined);
  if (!lists.length && !hasValues) return null;
  const present = disks.list.map((d) => d.letter);
  return (
    <Card title={t("gallery.panels.general")}>
      <PanelValues id={id} />
      {lists.map(([list]) => (
        <WideSetting key={list} label={listName(id, list)} description={list === "drives" && !present.length ? t("gallery.panels.noDrives") : undefined}>
          <View style={{ margin: { left: -8, right: -8 } }}>
            <ListRows id={id} list={list} among={list === "drives" ? present : undefined} />
          </View>
        </WideSetting>
      ))}
    </Card>
  );
}

/**
 * What a look value comes to where the page cannot show it: the bar's corners and opacity, a width's
 * share; under an opacity at which the text may not read over every desktop (`readable`, %), that.
 */
function lookHint(key: string, look: Record<string, unknown>, readable: number) {
  if (key === "corners" && look.corners === "bar") return t(config.mode === "full" ? "gallery.panels.cornersFull" : "gallery.panels.cornersBar", { px: barLook().radius });
  if (key === "transparency" && look.transparency === "bar") return t("gallery.panels.opacityBar", { pct: shownLook().opacity });
  if (key === "widthScale") return t("gallery.panels.widthScaleHint");
  if (key === "opacity" && Number(look.opacity) < readable) return t("gallery.panels.opacityLow", { pct: readable });
  return undefined;
}

/**
 * A card of the look all four panels share, kept from the last render while its props stay (see
 * `kept`): they are what it reads, the look and what its hints and accent field show (`readable`:
 * the opacity from which the text reads over any desktop, popup.ts readableOpacity; `barOpacity`:
 * the bar's; `reducedMotion`: Windows', which hides how things open).
 */
const LookCard = memo((props: { group: (typeof LOOK_GROUPS)[number]; look: LookValues; mode: string; barRadius: number; hex: string | undefined; readable: number; barOpacity: number; reducedMotion: boolean }) => {
  const look = props.look as Record<string, unknown>;
  const specs = lookSpecs();
  return (
    <Card title={t(props.group.title)}>
      {props.group.keys
        .filter((key) => applies(key, look))
        .map((key) => (
          <ValueSetting
            key={key}
            id="look"
            name={key}
            label={lookName(key)}
            spec={specs[key]!}
            value={look[key]}
            description={lookHint(key, look, props.readable)}
            optionLabel={(o) => lookChoiceName(key, o)}
            onChange={(v) => changeLook(key, v)}
          />
        ))}
    </Card>
  );
});

/** What this PC lacks of panel `id`'s items and values (UNAVAILABLE, VALUE_UNAVAILABLE), in a word. */
function missingOf(id: PanelId) {
  const item = UNAVAILABLE[id];
  const value = VALUE_UNAVAILABLE[id];
  const items = item ? Object.entries(listSpecs(id)).flatMap(([list, spec]) => spec.items.filter((i) => item(list, i)).map((i) => `${list}:${i}`)) : [];
  return [...items, ...(value ? Object.keys(valueSpecs(id)).filter(value) : [])].join();
}

/** All that the cards of the panel picked read: they render again only as one of these changes. */
type CardsRead = { id: PanelId; options: unknown; block: string; drag: string; accent: string; drives: unknown; apps: unknown; missing: string };

/**
 * A card of the panel picked, kept from the last render while what it reads stays the same: a
 * slider's every value renders the whole window again (Tarve renders after each change of a value
 * control), and the cards are most of the page. A new read inside one comes into CardsRead too, or
 * it shows stale.
 */
const kept = (Card: (props: { id: PanelId }) => VNode | null) => memo((props: CardsRead) => <Card id={props.id} />);
const KeptBlocksCard = kept(BlocksCard);
const KeptBlockCard = kept(BlockCard);
const KeptGeneralCard = kept(GeneralCard);

/** A section's name and what it is for, with its reset at the end. */
function SectionHead(props: { title: string; hint: string; reset?: false | { label: string; onClick: () => void } }) {
  return (
    <Row style={{ align: "center", gap: 12 }}>
      <Column style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={16} weight={600} color="#fff" role="heading" aria-level={2}>
          {props.title}
        </Text>
        <Text size={12} color={SOFT}>
          {props.hint}
        </Text>
      </Column>
      {props.reset ? <Button label={props.reset.label} onClick={props.reset.onClick} /> : null}
    </Row>
  );
}

// ---------- the preview ----------

const STAGE_PAD = 12;
const ASIDE_PAD = 20;
/** Wide enough for the widest panel at the widest look, unscaled. */
const ASIDE_MAX = Math.ceil((Math.max(...PANEL_IDS.map(baseWidth)) * (lookSpecs().widthScale as IntSpec).max) / 100) + 2 * STAGE_PAD + 2 + ASIDE_PAD;
/** Room the preview's pages grow into, without a height of their own. */
const PREVIEW_ROOM = 720;
const DESK = { dark: "linear-gradient(160deg, #23324a, #0e131b 70%)", white: "linear-gradient(160deg, #e6edf6, #c3d2e5 70%)" };

/** The window cannot be seen (Gallery's followGallerySight): the preview's panel rests as on another page. */
let unseen = false;
/** The preview is on its page (Lifetime). */
let previewUp = false;

/** The real panel in the preview's surface. */
function showPreview(id: PanelId) {
  if (view.panel === id && !unseen) preview.show(panelPreviews[id](), panelLook(id).maxHeight ?? PREVIEW_ROOM);
}

/** The page is gone, or out of sight: the preview lets its panel's pollers go. */
function endPreview() {
  preview.show(null);
}

/** Whether the window can be seen now: out of sight, the preview's panel rests; back in sight, it comes back at once. */
export function seePanelPreview(seen: boolean) {
  if (unseen === !seen) return;
  unseen = !seen;
  if (!previewUp) return;
  if (unseen) endPreview();
  else showPreview(view.panel);
}

/** The window draws on the central's dark cards; the panel in the bar's own colours, between these two. */
const BarColours = (props: { on: boolean }) => {
  setDarkCards(!props.on);
  setSeeThrough(null);
  return null;
};

const Lifetime = component(() => {
  onMount(() => {
    previewUp = true;
    return () => {
      previewUp = false;
      endPreview();
    };
  });
  return () => null;
});

/**
 * The page's aside (Gallery): the preview, outside the page's scroll area, so it stays in sight and
 * still as the settings scroll; a scroll area of its own when taller than the window. It shares the
 * width with the settings, which never go narrower than their content, and the panel scales to it.
 */
export function PanelsPreview() {
  const id = view.panel;
  const look = panelLook(id);
  if (preview.shownId() !== id) queueMicrotask(() => showPreview(id));
  // The panel shown keeps its pages: only the room they grow into follows a new maximum height.
  else queueMicrotask(() => preview.shownId() === id && preview.setRoom(look.maxHeight ?? PREVIEW_ROOM));
  const scale = Math.min(1, (view.aside - ASIDE_PAD - 2 * STAGE_PAD - 2) / look.width);
  const white = config.material === "pearl";
  return (
    <Column
      id="pn-aside"
      onSize={({ borderBox }) => {
        // A column with no room for the stage (a window laid out at no size) has no scale to give: the last one stays.
        if (borderBox.width > ASIDE_PAD + 2 * STAGE_PAD + 2 && Math.abs(borderBox.width - view.aside) > 0.5) view.aside = borderBox.width;
      }}
      style={{ flex: 1, minWidth: 0, maxWidth: ASIDE_MAX, alignSelf: "stretch", minHeight: 0, gap: 8, padding: { top: 8 } }}
    >
      <Lifetime />
      <Row style={{ align: "center", gap: 8, minHeight: 36, shrink: 0, padding: { right: ASIDE_PAD } }}>
        <Text size={14} weight={600} color="#fff">
          {t("gallery.panels.preview")}
        </Text>
        <Text size={13} color={SOFT} style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", textOverflow: "ellipsis", overflow: "hidden" }}>
          {panelName(id)}
        </Text>
      </Row>
      <Scroll id="pn-preview-scroll" style={{ flex: 1, minHeight: 0 }}>
        {/* Its padding inside: the scroll bar runs in it, clear of the panel. */}
        <Column style={{ gap: 8, padding: { right: ASIDE_PAD, bottom: 32 } }}>
          <View
            inert
            role="img"
            aria-label={t("gallery.panels.previewLabel", { name: panelName(id) })}
            // Not clipped: under a clipping box, a surface whose fill turned from the bar's gradient to a plain colour stopped drawing its content (Tarve 0.17).
            style={{ radius: 14, padding: STAGE_PAD, background: white ? DESK.white : DESK.dark, borderWidth: 1, borderColor: "rgba(255,255,255,0.1)", align: "center" }}
          >
            <View style={{ position: "relative", width: Math.ceil(look.width * scale), height: Math.ceil(view.height * scale) }}>
              <View
                onSize={({ borderBox }) => {
                  if (borderBox.height > 2 && Math.abs(borderBox.height - view.height) > 0.5) view.height = borderBox.height;
                }}
                style={{ position: "absolute", left: 0, top: 0, width: look.width, transform: { scale, originX: 0, originY: 0 } }}
              >
                <BarColours on />
                <preview.View />
                <BarColours on={false} />
              </View>
            </View>
          </View>
          <Text size={12} color={SOFT}>
            {t("gallery.panels.previewHint")}
          </Text>
        </Column>
      </Scroll>
    </Column>
  );
}

// ---------- the page ----------

/** The header's button: every panel's content and the look back as they are by default. */
export function PanelsReset() {
  return isLookCustomised() || PANEL_IDS.some(isCustomised) ? <Button label={t("gallery.panels.resetAll")} onClick={resetPanels} /> : <View />;
}

export function PanelsPage() {
  const id = view.panel;
  const look = sharedLook();
  const read: CardsRead = {
    id,
    options: panelOptions(id),
    block: view.block,
    drag: `${view.dragList}:${view.dragItem}:${view.over}`,
    accent: taskbarPrefs.accent,
    drives: disks.list,
    apps: notifications.items,
    missing: missingOf(id),
  };
  return (
    <Column style={{ gap: 16 }}>
      <Land />
      <Hardware key={id} id={id} />
      <SectionHead title={t("gallery.panels.look")} hint={t("gallery.panels.lookHint")} reset={isLookCustomised() && { label: t("gallery.panels.resetLook"), onClick: resetLook }} />
      {LOOK_GROUPS.map((group) => (
        <LookCard key={group.title} group={group} look={look} mode={config.mode} barRadius={barLook().radius} hex={view.hex} readable={readableOpacity(panelLook(id), lightMaterial())} barOpacity={shownLook().opacity} reducedMotion={viewport().reducedMotion} />
      ))}
      <View style={{ height: 8 }} />
      {/* As tall as the scroll area, less the page's bottom padding: a short panel's section can still reach its top (land). */}
      <Column ref={section} id="pn-content" style={{ gap: 16, minHeight: Math.max(0, pageHeight() - 32) }}>
        <SectionHead title={t("gallery.panels.content")} hint={t("gallery.panels.contentHint")} reset={isCustomised(id) && { label: t("gallery.panels.reset", { name: panelName(id) }), onClick: () => resetPanel(id) }} />
        {/* Wraps: the four names side by side are the settings' widest, and set how much room the preview has. */}
        <Row style={{ align: "center", gap: 12, rowGap: 8, wrap: true }}>
          <Text size={13} color={SOFT}>
            {t("gallery.panels.panel")}
          </Text>
          <Choice
            value={id}
            options={PANEL_IDS.map((p) => ({ value: p, label: panelName(p) }))}
            onChange={(p) => {
              view.panel = p;
              view.block = "";
            }}
          />
        </Row>
        <Column key={id} style={{ gap: 16 }}>
          <KeptBlocksCard {...read} />
          <KeptBlockCard {...read} />
          <KeptGeneralCard {...read} />
        </Column>
      </Column>
    </Column>
  );
}
