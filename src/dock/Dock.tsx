import { Image, Pressable, Row, Text, View, store, type Child, type ImageRgbaSource } from "@tarve/core";
import { Window } from "../window";
import { barWidgets, config, followsAppColor, glassBar, lightBar, pearlBar, reservesSpace, waveBar, type WidgetInstance } from "../config";
import { refreshGlass } from "../glass/glass-window";
import { RIM_REACH, STRIP_BOX, STRIP_FULL, barComesOrGoes, crestCut, crestRimPicture, crestRims, refreshWave, rimCovered, waveColour } from "./wave-window";
import { PearlLayer } from "../glass/pearl";
import { GLASS_BAR, glassOverApps, glassRims, pearlOverApps, glassUi } from "../glass/state";
import { DockWindow } from "../native/dock-window";
import { acrylicTint, dockBackground, barOverlapPx, devicePx, takesInk, ui, veil, windowOverlapPx } from "../theme";
import { mountWidget, onThisBar } from "../widgets/host";
import { COMPACT_PAD, dockButton } from "../widgets/ui";
import { setFullForm } from "../widgets/form";
import { POPUP_FONT, barBlurs, barOpacity, dockTheme, glassPictureOpacity } from "../menu/popup";
import { hidePeek, peekWidget } from "../menu/widget-peek";
import { dockAlign, dockEdge, dockVertical, taskbarPrefs } from "../services/taskbar-prefs";
import { appColor } from "../services/app-color";
import { DOCK_GROUP, ENTRANCE_MS, acrossShift, alongShift, dockUi, dropSide, removeWidget, widgetDrag, widgetDragProps, sideDropProps } from "./state";
import { autoHideMs, dockHovered } from "./auto-hide";
import { openWidgetMenu, openWidgetSettings } from "./widget-menu";
import { DismissShield, FluentGlyph } from "../menu/dock-menu";
import { toggleDesktop } from "../native/desktop";
import { currentExtra, dockCount, dockMetrics, dockRoom, fixedGroupSlots, inDockGroup, magnifying, magnifyRowProps, maxExtra, noteSlotWidth, spreading } from "../widgets/magnify";
import { PointerLight, pointerLightProps } from "../widgets/lights";
import { t } from "../i18n";
import { motionMs, springOf, stillMotion } from "../motion";
export const DOCK_TITLE = "WindowsBar Dock";
/** The full bar's padding at its two ends, past the show-desktop button at one of them. */
const BAR_END = 10;

/**
 * The strip's colour change: the new colour wipes in from the strip's inner edge (the top of a bottom
 * strip) over the old one, towards the screen edge.
 * `base` is what the strip shows; `next` is drawn on top, growing from nothing, and becomes
 * the base when it has covered the strip. `n` keys the wipe so each change starts from that edge.
 */
const sweep = store({ base: null as string | null, next: null as string | null, n: 0 });
const SWEEP_MS = 380;

/** `inked`: the bar is written on in what reads on its colour, which cannot be half one and half the other; `height`: the band's (Sweep), which the wave's crest wipes too. */
function followColor(color: string | null, inked: boolean, height: number) {
  if (color === sweep.next) return;
  if (!color || !sweep.next || !config.colorTransition || stillMotion() || (inked && takesInk(color) !== takesInk(sweep.next))) {
    // From or to no colour: nothing to wipe over, switch at once.
    Object.assign(sweep, { base: color, next: color, n: sweep.n + 1 });
  } else {
    // A wipe still running settles first, so the new one starts over the colour now on screen.
    Object.assign(sweep, { base: sweep.next, next: color, n: sweep.n + 1 });
  }
  waveColour(sweep.base, sweep.next, SWEEP_MS, SWEEP_FEATHER, height);
}

/** Depth of the soft edge at the front of the wipe, in logical px. */
const SWEEP_FEATHER = 48;

/** The same colour fully transparent, so the gradient fades out without darkening. */
function clear(color: string) {
  const m = /^rgba?\(([^,]+),([^,]+),([^,)]+)/i.exec(color);
  return m ? `rgba(${m[1]},${m[2]},${m[3]},0)` : "rgba(0,0,0,0)";
}

/** By the screen edge the dock is on: the strip's inner side the wipe starts from, and the way it runs. */
const SWEEP_FROM = { bottom: ["top", "to bottom"], top: ["bottom", "to top"], left: ["right", "to left"], right: ["left", "to right"] } as const;

/**
 * The new colour as a gradient: solid on the inner side, fading out over SWEEP_FEATHER at its front.
 * The whole band slides in from past the strip's inner edge, so its soft edge leads the change.
 * `height`: the strip's thickness across its edge.
 */
function Sweep(props: { height: number }) {
  if (!sweep.next || sweep.next === sweep.base) return null;
  const total = props.height + SWEEP_FEATHER;
  const solid = Math.round((props.height / total) * 100);
  const [from, way] = SWEEP_FROM[dockEdge()];
  const vertical = from === "left" || from === "right";
  return (
    <View
      key={`sweep-${sweep.n}`}
      motionFrom={{ [from]: -total }}
      onTransitionEnd={({ property }) => {
        if (property === from) sweep.base = sweep.next;
      }}
      style={{
        position: "absolute",
        [from]: 0,
        ...(vertical ? { top: 0, bottom: 0, width: total } : { left: 0, right: 0, height: total }),
        background: `linear-gradient(${way}, ${sweep.next} 0%, ${sweep.next} ${solid}%, ${clear(sweep.next)} 100%)`,
        transition: { [from]: { duration: SWEEP_MS, easing: "easeInOut" } },
      }}
    />
  );
}

/** The glass picture the dock draws over its background (glassUi.rims). */
function rimsImage(src: ImageRgbaSource, at: { x: number; y: number; width: number; height: number }, opacity: number) {
  return <Image src={src} width={at.width} height={at.height} fit="fill" style={{ position: "absolute", left: at.x, top: at.y, radius: 0, pointerEvents: "none", opacity }} />;
}

/**
 * That picture while the wave's crest stands: a full bar's hairline covered where the crest has raised it
 * (crestCut.rim); else without its rim along the bar's inner edge (glassRims.bare), which goes in a
 * picture of its own (crestRims), each px of it going into the bar's row inside it as the crest over it rises.
 */
function RimsAroundCrest(props: { src: ImageRgbaSource; at: { x: number; y: number; width: number; height: number }; opacity: number }) {
  // The bar's inner side, which the strip's wipe starts from.
  const side = SWEEP_FROM[dockEdge()][0];
  const across = side === "left" || side === "right";
  if (rimCovered(props.opacity)) {
    return (
      <>
        {rimsImage(props.src, props.at, props.opacity)}
        <View style={{ position: "absolute", [side]: 0, [across ? "top" : "left"]: -RIM_REACH, [across ? "height" : "width"]: 2 * RIM_REACH, [across ? "width" : "height"]: devicePx(1), radius: 0, pointerEvents: "none", opacity: props.opacity, background: crestCut.rim.background, transform: crestCut.rim.at }} />
      </>
    );
  }
  void crestRims.n;
  const rim = crestRimPicture();
  const bare = glassRims.bare;
  if (!rim || !bare) return rimsImage(props.src, props.at, props.opacity);
  const scale = DockWindow.scale();
  return (
    <>
      {rimsImage(bare, props.at, props.opacity)}
      <canvas
        id="wave-rim"
        width={rim.width}
        height={rim.height}
        onDraw={(ctx) => ctx.putImageData(rim, 0, 0)}
        style={{ position: "absolute", [side]: 0, [across ? "top" : "left"]: 0, width: rim.width / scale, height: rim.height / scale, pointerEvents: "none", opacity: props.opacity }}
      />
    </>
  );
}

// Edit-mode controls: one small bar centred on the widget's edge facing away from the screen
// edge (above the tiles of a bottom dock). Centred, the controls of two neighbours are a whole
// widget apart instead of meeting in the gap between them, as corner badges did.
// How far the controls may stick out of the widget without leaving the window, set by DockView:
// the dock's own padding plus whatever room the window leaves on that side. A docked or full bar
// has only the padding, so the controls overlap the widget's edge instead of being cut off.
let badgeOut = 9;

function EditBadges(props: { onRemove: () => void; onSettings?: () => void }) {
  const edge = dockEdge();
  const vertical = dockVertical();
  const out = -badgeOut;
  const place =
    edge === "bottom" ? { top: out, left: 0, right: 0 }
    : edge === "top" ? { bottom: out, left: 0, right: 0 }
    : edge === "left" ? { right: out, top: 0, bottom: 0 }
    : { left: out, top: 0, bottom: 0 };
  return (
    <View
      style={{
        position: "absolute",
        ...place,
        direction: vertical ? "column" : "row",
        align: "center",
        justify: "center",
        gap: 6,
        zIndex: 10,
        // The strip spans the widget; only the buttons take the pointer, the rest drags as before.
        pointerEvents: "none",
      }}
    >
      <EditBadge label="remove" background={ui.danger} hoverBackground={ui.danger} onClick={props.onRemove}>
        <View style={{ width: 8, height: 2, radius: 1, background: "#fff" }} />
      </EditBadge>
      {props.onSettings ? (
        <EditBadge label="settings" background="rgba(58,58,64,0.92)" hoverBackground={ui.blue} onClick={props.onSettings}>
          {/* Settings gear, the glyph Windows uses for settings. */}
          <FluentGlyph code={0xe713} size={11} color="#ffffff" />
        </EditBadge>
      ) : null}
    </View>
  );
}

function EditBadge(props: { label: string; background: string; hoverBackground: string; onClick: () => void; children: Child }) {
  return (
    <Pressable
      onClick={props.onClick}
      style={{
        pointerEvents: "auto",
        width: 18,
        height: 18,
        radius: 9,
        background: props.background,
        borderWidth: 1,
        borderColor: veil(0.18),
        align: "center",
        justify: "center",
        cursor: "pointer",
        boxShadow: { y: 1, blur: 3, color: "#0008" },
        hover: { transform: "scale(1.12)", background: props.hoverBackground },
      }}
    >
      {props.children}
    </Pressable>
  );
}

function WidgetSlot(props: { instance: WidgetInstance; editing: boolean }) {
  const { instance } = props;
  const widget = mountWidget(instance);
  if (!widget) {
    return (
      <View style={{ height: ui.tile.height, padding: 8, justify: "center", radius: ui.tile.radius, background: ui.tile.background }}>
        <Text size={11} color={ui.muted}>{`? ${instance.type}`}</Text>
      </View>
    );
  }
  const { View: WidgetView } = widget.definition;
  // Drag a widget onto another to move it there; a blue bar marks where it will land. Widgets
  // with buttons of their own take the press, so while the widgets window is open (edit mode) a
  // cover over each widget makes the whole of it draggable. Not over Start and the app buttons:
  // they stay the taskbar's, so switching to another app still works with the window open.
  const side = dropSide(instance.id);
  const drag = widgetDragProps(instance.id);
  const covered = props.editing && !inDockGroup(instance.id);
  // On a side edge a minimal widget shows in full beside the dock while the pointer rests on it.
  // Not where the widget opens its own flyout on hover (now playing).
  const peeks =
    dockVertical() && !props.editing && !inDockGroup(instance.id) && widget.definition.sideForm !== "full" && instance.config.hoverFlyout !== true;
  const peekProps = peeks
    ? { onPointerMove: () => peekWidget(instance.id, true), onPointerLeave: () => peekWidget(instance.id, false) }
    : {};
  return (
    <Pressable
      {...(covered ? {} : drag)}
      {...peekProps}
      onContextMenu={() => {
        hidePeek();
        openWidgetMenu(widget);
      }}
      // Not the group's: its icons grow at every frame of the macOS effect, and only the others' room is asked for.
      onSize={inDockGroup(instance.id) ? undefined : ({ borderBox }) => noteSlotWidth(instance.id, dockVertical() ? borderBox.height : borderBox.width)}
      style={{
        position: "relative",
        shrink: 0,
        // The light of the app in front falls behind what is beside the apps.
        zIndex: lightBar() && instance.type !== "apps" ? 1 : undefined,
        // The widget's own buttons show the hand; the rest of it is only draggable.
        cursor: "default",
        opacity: widgetDrag.source === instance.id ? 0.4 : 1,
        transition: { opacity: { duration: 120, easing: "easeOut" } },
      }}
    >
      <WidgetView state={widget.state} ctx={widget.ctx} preview={false} />
      {covered ? (
        <Pressable
          {...drag}
          onContextMenu={() => openWidgetMenu(widget)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            radius: ui.tile.radius,
            cursor: "grab",
            zIndex: 5,
            hover: { background: veil(0.06) },
          }}
        />
      ) : null}
      {side ? (
        dockVertical() ? (
            <View style={{ position: "absolute", left: 6, right: 6, height: 3, radius: 2, background: ui.blue, [side === "left" ? "top" : "bottom"]: -5, zIndex: 20 }} />
        ) : (
          <View style={{ position: "absolute", top: 6, bottom: 6, width: 3, radius: 2, background: ui.blue, [side]: -5, zIndex: 20 }} />
        )
      ) : null}
      {props.editing ? (
        <EditBadges
          onRemove={() => removeWidget(instance.id)}
          onSettings={widget.definition.settings?.length ? () => openWidgetSettings(instance.id) : undefined}
        />
      ) : null}
    </Pressable>
  );
}

/**
 * The dock's size for its window. With the macOS effect a free-floating dock's window keeps the
 * room the magnified icons can take, all the time: resizing the window on every frame of the
 * animation (async, a frame behind the content) made the dock jump and clip. The content is
 * centred in that room, so it grows on both sides like the Dock.
 */
const measured = { width: 0, height: 0 };
let reserving = false;
let report: ((width: number, height: number) => void) | null = null;

/** The group's slots, for a bar of glass (see `still`). */
const groupSlots = store({ count: 0 });

function reportSize() {
  // Counted here, not at render: the apps widget reports its icon count when it renders.
  const count = dockCount();
  if (groupSlots.count !== count) groupSlots.count = count;
  if (!report || !measured.width) return;
  const m = dockMetrics();
  const reserve = reserving ? maxExtra(count, m) : 0;
  // Along the dock: its width in a row, its height down a side-edge column.
  if (dockVertical()) {
    const base = measured.height - (reserving ? currentExtra("dock", count, m.slot) : 0);
    report(measured.width, base + reserve);
    return;
  }
  const base = measured.width - (reserving ? currentExtra("dock", count, m.slot) : 0);
  report(base + reserve, measured.height);
}

export function DockView(props: { onSize: (width: number, height: number) => void; onContextMenu: () => void }) {
  // The dock draws its widgets in their dock form (see widgets/form.ts).
  setFullForm(false);
  const editing = dockUi.editing;
  const full = config.mode === "full";
  // The edge Windows' taskbar is set to: a row at the top or bottom, a column on the left or right.
  const edge = dockEdge();
  const vertical = edge === "left" || edge === "right";
  const dir = vertical ? ("column" as const) : ("row" as const);
  // With reserveSpace the window is an AppBar spanning the whole strip. A floating dock then
  // sits inside it with its margins, over a strip painted in the colour of the app in front
  // (stripFollowsApp), so the app seems to continue under the dock.
  const docked = reservesSpace();
  const inStrip = docked && !full;
  const strip = inStrip && config.stripFollowsApp;
  // The full bar itself takes the app's colour (followsAppColor); its tiles stay dark.
  const tintedBar = full && docked && followsAppColor();
  const glass = glassBar();
  const stripMargin = config.bottomMargin;
  // Read during render, so a new colour renders the dock again.
  const seen = strip || tintedBar ? appColor.color : null;
  // Glass is a picture made for the colour around it: that one changes when its picture is there.
  const stripColor = glass ? glassUi.strip : seen;
  // The full bar painted in the app's colour is written on in what reads on it, whatever the mode: ink
  // on a light one, white on a dark one. Glass makes such a colour its own, of the mode's tone.
  const theme = dockTheme(tintedBar && !glass && stripColor ? (takesInk(stripColor) ? "light" : "dark") : null);
  const acrylic = barBlurs();
  const stripHeight = stripMargin * 2 + barOverlapPx() + ui.dock.height + 4;
  const tintedHeight = ui.dock.height + barOverlapPx() + 4;
  if (strip || tintedBar) queueMicrotask(() => followColor(stripColor, tintedBar && !glass, strip ? stripHeight : tintedHeight));
  // The wipe's colour goes a render later: with the picture made for it gone, it would cover the glass for a frame.
  const painted = glass && !stripColor ? null : sweep.base;
  const toEdge = (px: number) =>
    ({ bottom: `translateY(${px}px)`, top: `translateY(${-px}px)`, left: `translateX(${-px}px)`, right: `translateX(${px}px)` })[edge];
  const slides = config.autoHideAnimation === "slide" || config.autoHideAnimation === "spring";
  // Past the window's far side: the bar, its margins and the edit room.
  const slideBy = ui.dock.height + 2 * (Number(config.bottomMargin) || 0) + 24;
  const hideMs = autoHideMs();
  // The strip around a floating bar keeps clear of the wave's crest, which its own window draws behind it there.
  const stripCut = strip && waveBar();
  // Widgets with nothing to show step aside; edit mode shows them all so they can be reached. One only
  // the main bar has (the tray) is not drawn on the others, nor set up there.
  const shown = (w: WidgetInstance) => {
    if (!onThisBar(w.type)) return false;
    if (editing) return true;
    const m = mountWidget(w);
    return !m?.definition.hidden?.({ state: m.state, ctx: m.ctx });
  };
  const widgets = barWidgets().filter(shown);
  // Start and Apps form one group, placed like the Windows taskbar's icons: centred or on the
  // left, following Windows' own taskbar alignment. Other widgets keep their side of the group.
  const slot = (instance: WidgetInstance) => <WidgetSlot key={instance.id} instance={instance} editing={editing} />;
  const inGroup = (w: WidgetInstance) => inDockGroup(w.id);
  const firstGroup = widgets.findIndex(inGroup);
  const group = widgets.filter(inGroup);
  const before = widgets.filter((w, i) => !inGroup(w) && (firstGroup < 0 || i < firstGroup));
  const after = widgets.filter((w, i) => !inGroup(w) && firstGroup >= 0 && i > firstGroup);
  const left = dockAlign() === "left";
  // "Juntar widgets": the widgets on each side of the group share one card, with thin dividers.
  const run = (list: WidgetInstance[]) => {
    if (!config.joinWidgets || list.length === 0) return list.map(slot);
    return [
      <View
        key={`join-${list[0]!.id}`}
        style={{ direction: dir, align: "center", gap: 0, shrink: 0, radius: ui.tile.radius, background: glass ? undefined : ui.tile.joined }}
      >
        {list.flatMap((w, i) =>
          i === 0
            ? [slot(w)]
            : [
                <View
                    key={`div-${w.id}`}
                    style={{
                      width: vertical ? Math.round(ui.tile.height * 0.5) : 1,
                      height: vertical ? 1 : Math.round(ui.tile.height * 0.5),
                    shrink: 0,
                    // One slab of glass needs no card nor lines between its widgets.
                    background: glass ? veil(0) : veil(0.08),
                  }}
                />,
                slot(w),
              ],
        )}
      </View>,
    ];
  };
  // The free part of each side of the full bar takes a dragged widget too, beside the group: with no
  // widget on a side there was nothing there to drop it on. A blue bar at the group's edge marks it.
  const side = (list: WidgetInstance[], justify: "start" | "end") => {
    const where = justify === "start" ? "before" : "after";
    const marked = !!widgetDrag.source && widgetDrag.over === `side:${where}`;
    const edgeKey = vertical ? (where === "before" ? "bottom" : "top") : where === "before" ? "right" : "left";
    return (
      <View key={`side-${where}`} {...sideDropProps(where)} style={{ position: "relative", direction: dir, flex: 1, basis: 0, alignSelf: "stretch", gap: ui.dock.gap, align: "center", justify }}>
        {run(list)}
        {marked ? (
          <View
            style={{
              position: "absolute",
              ...(vertical ? { left: 6, right: 6, height: 3 } : { top: 6, bottom: 6, width: 3 }),
              radius: 2,
              background: ui.blue,
              [edgeKey]: 0,
              zIndex: 20,
            }}
          />
        ) : null}
      </View>
    );
  };
  // Start and the app icons share one row with no gap, so their 44 px slots space evenly.
  // macOS magnification follows the pointer over the whole group. A centred group grows on both
  // sides, a left-aligned one to the right only.
  const magnify =
    magnifying() && !editing
      ? magnifyRowProps("dock", () => ({ count: dockCount(), slot: ui.app.slot, inset: 0, anchor: left && !glass ? 0 : 0.5 }), reportSize)
      : {};
  // Glass keeps its size and its picture while the icons grow: their group always has the room they can take.
  const still = glass && spreading();
  const stillRoom = still ? maxExtra(groupSlots.count, dockMetrics()) : 0;
  // Only a window that hugs the dock needs the room; the strip and the full bar already span the screen.
  // Read at render (effect, intensity, bar height), so changing them sizes the window again.
  reserving = spreading() && !editing && !docked && !full && !still;
  if (reserving) maxExtra(1, dockMetrics());
  // Room past the widgets' edge facing away from the screen edge, for the edit controls.
  // The full bar's window is exactly the bar's thickness (DockWindow.layout): no room past it, as when docked.
  const windowRoom = editing && !docked && !full ? ({ bottom: 9, top: 0, left: full ? 0 : 2, right: full ? 0 : 9 })[edge] : 0;
  const barRoom = vertical ? COMPACT_PAD : ui.dock.padding;
  badgeOut = Math.max(0, Math.min(14, barRoom + (inStrip ? stripMargin : windowRoom) - 1));
  report = props.onSize;
  queueMicrotask(reportSize);
  // Room left for the group's app icons; the rest go behind the apps widget's "•••" button.
  if (dockRoom.screen && group.length) {
    const others = widgets.filter((w) => !inGroup(w));
    const used = others.reduce((sum, w) => sum + (dockRoom.widths[w.id] ?? 0) + ui.dock.gap, 0);
    const m = dockMetrics();
    const chrome =
      (full ? 2 * BAR_END : ui.dock.padding * 2) +
      (config.showDesktop && !editing && !full ? 8 : 0) +
      (full ? 0 : 2 * (Number(config.bottomMargin) || 0)) +
      (editing ? 11 : 0) +
      (full ? 0 : (before.length ? 1 + ui.dock.gap : 0) + (after.length ? 1 + ui.dock.gap : 0)) +
      (reserving || still ? maxExtra(7, m) : 0);
    const slots = Math.max(1, Math.floor((dockRoom.screen - chrome - used) / m.slot) - fixedGroupSlots());
    if (slots !== dockRoom.appSlots) queueMicrotask(() => (dockRoom.appSlots = slots));
  }
  const icons = group.length ? (
    <View key="group" id={DOCK_GROUP} {...magnify} style={{ direction: dir, align: "center", gap: 0, shrink: 0, ...alongShift() }}>
      {group.map(slot)}
    </View>
  ) : null;
  const groupRow =
    icons && still ? (
      <View key="still" style={{ direction: dir, align: "center", justify: "center", shrink: 0, [vertical ? "height" : "width"]: groupSlots.count * ui.app.slot + stillRoom }}>
        {icons}
      </View>
    ) : (
      icons
    );
  // A floating bar of glass is one piece: a thin line tells the apps from what is beside them. The
  // others keep its room, so a bar is as long in any material.
  const line = (key: string) =>
    !full && groupRow ? (
      <View key={key} style={{ width: vertical ? ui.tile.height * 0.5 : 1, height: vertical ? 1 : ui.tile.height * 0.5, shrink: 0, background: !glass ? undefined : `linear-gradient(${vertical ? 90 : 180}deg, ${veil(0)}, ${veil(0.25)}, ${veil(0)})` }} />
    ) : null;
  // The bar may have changed with this render.
  queueMicrotask(() => refreshGlass());
  barComesOrGoes();
  const showDesktop = config.showDesktop && !editing;
  const desktopButton = (place: Record<string, unknown>) => (
    <Pressable
      aria-label={t("dock.showDesktop")}
      {...dockButton}
      onClick={() => { toggleDesktop(); }}
      onContextMenu={props.onContextMenu}
      // Square, as on the taskbar: a Pressable's default radius also rounds the area it takes the
      // pointer in, and its corner is the screen's, where a pushed pointer rests.
      style={{ ...place, radius: 0, justify: "center", align: "center", cursor: "default", group: true }}
    >
      {/* The line Windows 11 shows there while the pointer is on it. */}
      <View style={{ width: vertical ? 16 : 1, height: vertical ? 1 : 16, background: ui.text, opacity: 0, groupHover: { opacity: 0.45 }, transition: { opacity: { duration: 120, easing: "easeOut" } } }} />
    </Pressable>
  );
  const content = !full
    ? [
        ...(left ? [groupRow, before.length ? line("line-before") : null] : []),
        ...run(before),
        ...(left ? [] : [before.length ? line("line-before") : null, groupRow]),
        after.length ? line("line-after") : null,
        ...run(after),
      ]
    : left
      ? [groupRow, ...run(before), side(after, "end")]
      : [side(before, "start"), groupRow, side(after, "end")];
  return (
    <Window
      title={DOCK_TITLE}
      width={1600}
      height={90}
      frameless
      chrome="none"
      resizable={false}
      skipTaskbar
      // A click on the dock leaves the foreground with the app in use, as the taskbar's buttons do:
      // the app in front stays known (a click on its icon minimizes it), and the dock keeps the
      // pointer's hover (a deactivated window lost it and dropped the next click until the pointer
      // moved). A text field in a widget still takes the keyboard while it is edited.
      activation="normal"
      level="alwaysOnTop"
      backdrop="transparent"
      position={edge}
      theme={theme}
    >
      {/* The whole window answers a right-click with the bar menu: the strip around a floating
          dock and any empty space, not only the dock itself. */}
      <Pressable
        onContextMenu={props.onContextMenu}
        onHover={config.autoHide ? dockHovered : undefined}
        style={{
          fontFamily: POPUP_FONT,
          // Invisible while the dock starts (sizes, place and icons still settling), then one
          // native fade and rise, run by the renderer: no intermediate frame is seen.
          // Auto-hide (dock/auto-hide.ts) slides it out past the screen edge or fades it.
          opacity: dockUi.shown && !(dockUi.autoHidden && !slides) ? 1 : 0,
          // Rises in from the screen edge it sits on.
          transform: !dockUi.shown ? toEdge(12) : dockUi.autoHidden && slides ? toEdge(slideBy) : toEdge(0),
          transition: config.autoHide && dockUi.shown
            ? { opacity: { duration: hideMs, easing: "easeOut" }, transform: { duration: hideMs, easing: hideMs && config.autoHideAnimation === "spring" ? springOf(hideMs) : "easeOut" } }
            : { opacity: { duration: motionMs(180), easing: "easeOut" }, transform: { duration: motionMs(ENTRANCE_MS), easing: "easeOut" } },
          ...(inStrip
            ? {
                // Only right-click does something here: no hand cursor.
                cursor: "default",
                flex: 1,
                direction: dir,
                align: "center",
                justify: left ? "start" : "center",
                // At the bottom the window reaches 2 px over the app above (stripOverlap); the dock stays put.
                padding: {
                  left: stripMargin,
                  right: stripMargin,
                  bottom: stripMargin,
                  top: stripMargin + (strip && edge === "bottom" ? barOverlapPx() : 0),
                },
                background: strip && !stripCut ? (painted ?? "rgba(0,0,0,0)") : undefined,
                overflow: "hidden",
                // Square: a Pressable gets a default radius, which rounded the strip's corners at the screen edges.
                radius: 0,
              }
            : {
                flex: 1,
                align: "start",
                justify: reserving && !left ? "center" : "start",
                direction: dir,
                cursor: "default",
                // The window reaches over the app above (stripOverlap) to hide its frame line; the bar stays below.
                ...(full ? { padding: { top: windowOverlapPx() } } : {}),
                ...(tintedBar ? { overflow: "hidden", radius: 0 } : {}),
              }),
        }}
      >
        {stripCut ? (
          // While the wave's crest stands its window paints the strip from the bar's edge to the window's inner side (crestCut).
          <View id={STRIP_BOX} style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, [SWEEP_FROM[edge][0]]: crestCut.shown.hole, overflow: "hidden", radius: 0, pointerEvents: "none" }}>
            <View id={STRIP_FULL} style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, [SWEEP_FROM[edge][0]]: -crestCut.shown.hole, background: painted ?? "rgba(0,0,0,0)", pointerEvents: "none" }}>
              <Sweep height={stripHeight} />
            </View>
          </View>
        ) : strip ? (
          <Sweep height={stripHeight} />
        ) : null}
        {tintedBar ? (
          <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, top: windowOverlapPx() - (edge === "bottom" ? barOverlapPx() : 0), overflow: "hidden", radius: 0, background: painted ?? "rgba(0,0,0,0)", pointerEvents: "none" }}>
            <Sweep height={tintedHeight} />
          </View>
        ) : null}
        {/* A free dock's window hugs this box; the edit-mode room for the remove badges is its padding. */}
        <View
          onSize={({ borderBox }) => {
            measured.width = borderBox.width;
            measured.height = borderBox.height;
            reportSize();
          }}
          style={{
            ...(full ? { flex: 1, ...(vertical ? { width: "100%" } : {}) } : { shrink: 0 }),
            ...(full ? {} : acrossShift()),
            padding: {
              top: editing && !docked && !full ? 9 : 0,
              left: editing && !full && !docked ? 9 : 0,
              right: editing && !full && !docked ? 2 : 0,
            },
          }}
        >
          <Pressable
            id={GLASS_BAR}
            // A widget that grows resizes the bar without the dock rendering.
            onSize={() => {
              refreshGlass();
              refreshWave();
            }}
            onContextMenu={props.onContextMenu}
            {...pointerLightProps()}
            style={{
              position: "relative",
              cursor: "default",
              // The lights end at the bar's rounded corners; the edit controls and the macOS effect's icons reach past it.
              overflow: lightBar() && !editing && !spreading() ? "hidden" : undefined,
              direction: dir,
              align: "center",
              // The bar's thickness across its edge: its height, or its width on a side edge.
              ...(vertical ? { width: ui.dock.height, height: full ? "100%" : undefined } : { height: ui.dock.height, width: full ? "100%" : undefined }),
              ...(full && vertical ? { flex: 1 } : {}),
              gap: 0,
              padding: 0,
              radius: full ? 0 : ui.dock.radius,
              // Glass: its own window behind this one draws the bar, or the picture below does.
              ...((tintedBar && painted) || (glass && (glassUi.refracting || glassUi.strip))
                ? { background: "rgba(0,0,0,0)" }
                : glass
                  ? { background: pearlBar() ? pearlOverApps(acrylic, barOpacity(acrylic)) : glassOverApps(barOpacity(acrylic)), ...(acrylic ? { windowBackdrop: "blur" as const } : {}) }
                  : acrylic
                  ? { background: acrylicTint(config.opacity), windowBackdrop: "blur" as const }
                  : { background: dockBackground(config.opacity) }),
              boxSizing: "border-box",
              shrink: 0,
            }}
          >
            {glass && glassUi.rims && glassRims.image ? (
              waveBar() && crestCut.shown.up ? (
                <RimsAroundCrest src={glassRims.image} at={glassUi.rims} opacity={glassPictureOpacity(acrylic)} />
              ) : (
                rimsImage(glassRims.image, glassUi.rims, glassPictureOpacity(acrylic))
              )
            ) : null}
            {glassUi.rims ? <PearlLayer /> : null}
            <PointerLight />
            <View style={{
              // The full bar stays on its edge: what it holds moves alone.
              ...(full ? { flex: 1, basis: 0, ...acrossShift() } : { shrink: 0 }),
              direction: dir,
              align: "center",
              gap: ui.dock.gap,
              // A side-edge column keeps 3 px across (COMPACT_PAD) so its compact tiles get the room.
              padding: vertical
                ? { top: full ? BAR_END : ui.dock.padding, bottom: full ? BAR_END : ui.dock.padding, left: COMPACT_PAD, right: COMPACT_PAD }
                : full
                  ? { left: BAR_END, right: BAR_END, top: ui.dock.padding, bottom: ui.dock.padding }
                  : ui.dock.padding,
            }}>
              {content}
            </View>
            {/* The full bar's lies over its end, so the group stays at the middle of the screen. */}
            {showDesktop && !inStrip
              ? desktopButton(
                  full
                    ? vertical
                      ? { position: "absolute", left: 0, right: 0, bottom: 0, height: 8 }
                      : { position: "absolute", top: 0, bottom: 0, right: 0, width: 8 }
                    : { width: vertical ? ui.dock.height : 8, height: vertical ? 8 : ui.dock.height, shrink: 0 },
                )
              : null}
          </Pressable>
        </View>
        {/* A floating dock in its strip keeps the button at the screen's corner, where the full bar
            and the Windows taskbar have it, not at the end of the pill. */}
        {showDesktop && inStrip
          ? desktopButton(vertical ? { position: "absolute", left: 0, right: 0, bottom: 0, height: 8 } : { position: "absolute", top: 0, bottom: 0, right: 0, width: 8 })
          : null}
        {/* Every press on the dock passes here first while the bar's own menu is up. */}
        <DismissShield />
      </Pressable>
    </Window>
  );
}
