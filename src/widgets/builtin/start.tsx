import { glassBar } from "../../config";
import { elastic } from "../../motion";
import { Image, Pressable, View, store, type ImageRgbaSource, type Style } from "@tarve/core";
import { systemScale } from "../../native/shell-icon";
import { showDockMenu, updateDockMenu, type DockMenuItem, type DockMenuSpec } from "../../menu/dock-menu";
import { openStartMenu, openUri, signOut, sleep } from "../../native/desktop";
import { readWinX, type WinXEntry } from "../../native/winx";
import { iconFor, withIcons } from "../../services/icons";
import { exePathOf, foregroundWindow, windowPid } from "../../native/win32";
import { launch } from "../../services/windows";
import { accentMark, darken, devicePx, litPlate, ui, veil, onWhite } from "../../theme";
import { dockVertical, taskbarPrefs } from "../../services/taskbar-prefs";
import { WindowsLogo, axisBox, iconLook, pressLook, windowsHighlight } from "../ui";
import { defineWidget } from "../types";
import { MAGNIFIED, dockIndex, dockMetrics, magnifyBitmap, magnifying, magnifyStyles, spreading, waving } from "../magnify";
import { run as runProcess } from "../../runtime/proc";
import { followForeground } from "../../native/shell-events";
import { dlopen } from "../../native/ffi";

import { t } from "../../i18n";
/** Segoe Fluent Icons characters, as Windows draws these entries' icons. */
const glyphs = {
  apps: { fluent: 0xe74c },
  power: { fluent: 0xe7e8 },
  restart: { fluent: 0xe777 },
  moon: { fluent: 0xe708 },
  logout: { fluent: 0xf3b1 },
};

/** The processes that draw the Start menu (and its search) on Windows 11. */
const START_HOSTS = /\\(SearchHost|StartMenuExperienceHost|SearchApp)\.exe$/i;

const isStartHost = (hwnd: ReturnType<typeof foregroundWindow>) => !!hwnd && START_HOSTS.test(exePathOf(windowPid(hwnd)));

/** Whether Start is open now: it re-renders the button's highlight. */
const startUi = store({ open: isStartHost(foregroundWindow()) });

/** Whether the Start menu is, or just was, in front (from foreground events). */
const start = followForeground(
  (hwnd) => isStartHost(hwnd as unknown as ReturnType<typeof foregroundWindow>),
  foregroundWindow() as number | null,
  (open) => (startUi.open = open),
);

/** "#rrggbb" from what the user typed (with or without the #), or `fallback` when it is not one. */
function hexColor(value: unknown, fallback: string) {
  const v = String(value ?? "").trim().replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(v) ? `#${v}` : fallback;
}

/** The Windows 11 Start logo's blue, light at the top-left to deep at the bottom-right. */
const WIN11_GRADIENT = ["#5ccdf9", "#0a6cd4"] as const;

/**
 * The Start button toggles the Start menu, as on the taskbar. Clicking the dock takes the focus,
 * which closes an open Start menu before this runs, so a plain Win tap would open it again:
 * when Start was in front just before the click, the click only closes it.
 */
function toggleStart() {
  // Pressing the dock closed it a moment ago (or it is still closing).
  if (isStartHost(foregroundWindow()) || start.recently(500)) {
    // Still open: the same SC_TASKLIST command closes it, as a second press of the Start button.
    if (isStartHost(foregroundWindow())) openStartMenu();
    start.reset();
    return;
  }
  openStartMenu();
}

/** Runs shutdown.exe hidden (restart and shut down need its shutdown privilege handling). */
function run(...args: string[]) {
    runProcess(args);
}

const advapi32 = dlopen("advapi32.dll", {
  RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
});

/** A DWORD under HKEY_LOCAL_MACHINE, or null when it is missing. */
function machineDword(sub: string, name: string): number | null {
  const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");
  const value = new Uint32Array(1);
  const size = new Uint32Array([4]);
  const status = advapi32.symbols.RegGetValueW(0xffffffff80000002n /* HKEY_LOCAL_MACHINE */, wide(sub), wide(name), 0x10 /* RRF_RT_REG_DWORD */, null, new Uint8Array(value.buffer), new Uint8Array(size.buffer));
  return status === 0 ? value[0]! : null;
}

const powrprof = dlopen("powrprof.dll", {
  GetPwrCapabilities: { args: ["ptr"], returns: "u8" },
});

/** A hibernation file exists (SYSTEM_POWER_CAPABILITIES.HiberFilePresent): `powercfg /h off` leaves HiberbootEnabled as it was. */
function hiberFilePresent(): boolean {
  const caps = new Uint8Array(76); // sizeof(SYSTEM_POWER_CAPABILITIES)
  return powrprof.symbols.GetPwrCapabilities(caps) !== 0 && caps[8] !== 0;
}

/**
 * Fast Startup, which Start's Shut down keeps with a hybrid shutdown: Power Options' "Turn on fast
 * startup", or the "Require use of fast startup" policy, which can only force it on; either way
 * only while hibernation is on, as Power Options offers it.
 */
function fastStartup(): boolean {
  return (
    (machineDword("SOFTWARE\\Policies\\Microsoft\\Windows\\System", "HiberbootEnabled") === 1 ||
      machineDword("SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power", "HiberbootEnabled") === 1) &&
    hiberFilePresent()
  );
}

/** A Win+X entry's icon: the shell item a shell: argument opens (Run, Search…), else the shortcut's own. */
function winxIcon(entry: WinXEntry): DockMenuItem["icon"] {
  const image = iconFor(/^shell:/i.test(entry.args) ? entry.args : entry.path, 16);
  return image ? { image } : glyphs.apps;
}

const WINX_MENU = "winx";

/** The Windows "power user" menu (Win+X), as right-clicking the Start button shows it, read from the WinX folders. */
export function showStartMenu() {
  const winx = readWinX();
  const spec = (): DockMenuSpec =>
    withIcons(() => {
      const groups = winx.map((group) =>
        group.map((entry): DockMenuItem => ({
          label: entry.label,
          icon: winxIcon(entry),
          onSelect: () => (entry.terminal ? openUri("wt.exe", undefined, entry.terminal) : launch(entry.path)),
        })),
      );
      // "Desligar ou sair" is a submenu on Windows, above the last group; the dock menu lists its entries.
      const power: DockMenuItem[] = [
        { label: t("widgets.start.signOut"), icon: glyphs.logout, onSelect: signOut },
        { label: t("widgets.start.sleep"), icon: glyphs.moon, onSelect: sleep },
        { label: t("widgets.start.restart"), icon: glyphs.restart, onSelect: () => run("shutdown.exe", "/r", "/t", "0") },
        // Start's "Desligar" keeps Fast Startup (a hybrid shutdown) when it is on.
        { label: t("widgets.start.shutDown"), icon: glyphs.power, danger: true, onSelect: () => run("shutdown.exe", "/s", ...(fastStartup() ? ["/hybrid"] : []), "/t", "0") },
      ];
      const last = groups.length ? [groups[groups.length - 1]!] : [];
      return { id: WINX_MENU, title: t("widgets.start.start"), subtitle: t("widgets.start.quickLinkMenu"), sections: [...groups.slice(0, -1), power, ...last] };
    }, () => updateDockMenu(WINX_MENU, spec));
  showDockMenu(spec());
}

const logos = new Map<string, ImageRgbaSource>();

/**
 * The Windows logo as a bitmap of `box` device px, filling `share` of it: four panes on whole pixels.
 * A wave draws the logo larger than it is laid out, which softens the edges of anything but a bitmap
 * made for that size.
 */
function logoPicture(box: number, share: number, from: string, to: string): ImageRgbaSource {
  const key = `winlogo:${box}:${share}:${from}:${to}`;
  let made = logos.get(key);
  if (made) return made;
  const size = Math.round((box * share) / 2) * 2;
  const gap = Math.max(1, Math.round(size * 0.05)) * 2;
  const pane = (size - gap) / 2;
  const at = (box - size) / 2;
  const radius = size * 0.05;
  const [a, b] = [channels(from), channels(to)];
  const rgba = new Uint8Array(box * box * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [px, py] = [x, y].map((v) => (v < pane ? v : v - pane - gap)) as [number, number];
      if (px < 0 || py < 0) continue;
      // How far into a rounded corner the pixel's middle lies.
      const [cx, cy] = [px, py].map((v) => Math.max(0, radius - Math.min(v + 0.5, pane - v - 0.5))) as [number, number];
      const cover = Math.max(0, Math.min(1, radius - Math.hypot(cx, cy) + 0.5));
      const i = ((y + at) * box + x + at) * 4;
      const along = (x + y) / (2 * size - 2);
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(a[c]! + (b[c]! - a[c]!) * along);
      rgba[i + 3] = Math.round(cover * 255);
    }
  made = { rgba, width: box, height: box, cacheKey: key };
  logos.set(key, made);
  return made;
}

/** #rrggbb or rgb(r,g,b) as numbers. */
const channels = (colour: string) => (colour.startsWith("#") ? colour.slice(1).match(/../g)!.map((h) => parseInt(h, 16)) : colour.match(/\d+/g)!.map(Number));

export default defineWidget({
  type: "start",
  name: t("widgets.start.start"),
  description: t("widgets.start.opensWindowsStartMenu"),
  category: "system",
  defaultConfig: {
    look: "tile",
    logo: "windows",
    image: "",
    logoSize: "medium",
    logoColor: "white",
    logoHex: "",
    cardColor: "graphite",
    cardHex: "",
    cardShape: "rounded",
    animation: "windows",
    openHighlight: true,
  },
  settings: [
    {
      kind: "choice",
      key: "look",
      label: t("widgets.start.style"),
      description: t("widgets.start.windowsJustLogoLike"),
      options: [
        { value: "tile", label: t("widgets.start.tile") },
        { value: "windows", label: "Windows" },
      ],
    },
    {
      kind: "choice",
      key: "logo",
      label: t("widgets.start.icon"),
      options: [
        { value: "windows", label: t("widgets.start.windowsLogo") },
        { value: "image", label: t("widgets.start.customImage") },
      ],
    },
    {
      kind: "file",
      key: "image",
      label: t("widgets.start.image"),
      description: t("widgets.start.pngIcoSvgJpeg"),
      filters: [{ name: t("widgets.start.images"), extensions: ["png", "ico", "svg", "jpg", "jpeg", "webp"] }],
      when: (c) => c.logo === "image",
    },
    {
      kind: "choice",
      key: "logoSize",
      label: t("widgets.start.size"),
      options: [
        { value: "small", label: t("widgets.start.small") },
        { value: "medium", label: t("widgets.start.medium") },
        { value: "large", label: t("widgets.start.large") },
        { value: "max", label: t("widgets.start.maximum") },
      ],
    },
    {
      kind: "choice",
      key: "logoColor",
      label: t("widgets.start.logoColor"),
      options: [
        { value: "white", label: t("widgets.start.white") },
        { value: "gradient", label: t("widgets.start.windows11Gradient") },
        { value: "blue", label: t("widgets.start.windowsBlue") },
        { value: "accent", label: t("widgets.start.accentColor") },
        { value: "custom", label: t("widgets.start.custom") },
      ],
      when: (c) => c.logo !== "image",
    },
    {
      kind: "text",
      key: "logoHex",
      label: t("widgets.start.customLogoColor"),
      description: t("widgets.start.hexadecimalLike", { example: "#ff8800" }),
      placeholder: "#ff8800",
      when: (c) => c.logo !== "image" && c.logoColor === "custom",
    },
    {
      kind: "choice",
      key: "cardColor",
      label: t("widgets.start.tileBackground"),
      options: [
        { value: "graphite", label: t("widgets.start.graphite") },
        { value: "accent", label: t("widgets.start.accentColor") },
        { value: "blue", label: t("widgets.start.blue") },
        { value: "glass", label: t("widgets.start.glass") },
        { value: "custom", label: t("widgets.start.custom2") },
      ],
      when: (c) => c.look !== "windows",
    },
    {
      kind: "text",
      key: "cardHex",
      label: t("widgets.start.customTileColor"),
      description: t("widgets.start.hexadecimalLike", { example: "#202020" }),
      placeholder: "#202020",
      when: (c) => c.look !== "windows" && c.cardColor === "custom",
    },
    {
      kind: "choice",
      key: "cardShape",
      label: t("widgets.start.tileShape"),
      options: [
        { value: "rounded", label: t("widgets.start.rounded") },
        { value: "square", label: t("widgets.start.square") },
        { value: "circle", label: t("widgets.start.circle") },
      ],
      when: (c) => c.look !== "windows",
    },
    {
      kind: "choice",
      key: "animation",
      label: t("widgets.start.animation"),
      description: t("widgets.start.windows11LightBackground"),
      options: [
        { value: "windows", label: "Windows 11" },
        { value: "dock", label: t("widgets.start.apps") },
        { value: "none", label: t("widgets.start.none") },
      ],
    },
    { kind: "toggle", key: "openHighlight", label: t("widgets.start.highlightWhileStartIs"), description: t("widgets.start.lightBackgroundBehindButton") },
  ],
  setup() {
    return {};
  },
  View({ ctx }) {
    // Same slot and icon size as the app icons, so it lines up with them.
    const magnify = magnifyStyles("dock", dockIndex(ctx.instanceId, 0), dockMetrics());
    const c = ctx.config;
    const tile = c.look !== "windows";
    // Share of the icon box the logo fills; on the card it keeps a margin to the card's edge.
    const sizes = tile ? { small: 0.47, medium: 0.6, large: 0.72, max: 0.82 } : { small: 0.6, medium: 0.75, large: 0.88, max: 1 };
    const share = sizes[c.logoSize as keyof typeof sizes] ?? sizes.medium;
    const px = devicePx(ui.app.icon * share, true);
    const accent = taskbarPrefs.accent;
    const color =
      c.logoColor === "blue" ? "#4cc2ff" : c.logoColor === "accent" ? (tile ? accent : accentMark()) : c.logoColor === "custom" ? hexColor(c.logoHex, "#e9e9ee") : tile || !onWhite() ? "#e9e9ee" : ui.text;
    const card = !tile
      ? undefined
      : c.cardColor === "accent"
        ? `linear-gradient(160deg, ${accent}, ${darken(accent, 0.3)})`
        : c.cardColor === "blue"
          ? "linear-gradient(160deg, #2b88e0, #0d4a99)"
          : c.cardColor === "glass"
            ? veil(0.1)
            : c.cardColor === "custom"
              ? hexColor(c.cardHex, "#2a2a2f")
              : "linear-gradient(160deg, #3a3a40, #1b1b1f)";
    const radius = !tile ? 8 : c.cardShape === "circle" ? magnify.size / 2 : c.cardShape === "square" ? devicePx(3) : 8;
    const image = c.logo === "image" && typeof c.image === "string" && c.image ? c.image : "";
    // Windows 11's Start button neither grows nor lifts: hovered it shows the plate, pressed the logo
    // shrinks and springs back. "dock" takes the app icons' hover and press effect instead.
    const effect = c.animation === "dock" || c.animation === "none" ? c.animation : "windows";
    const id = `start:${ctx.instanceId}`;
    const hover: Style = effect === "dock" ? iconLook({ magnified: true, plate: true }) : { pointerEvents: "none" };
    // The plate answers the hover with Windows 11's own animation, or with the apps' "Realce do Windows".
    const plateHover = effect === "windows" || (effect === "dock" && windowsHighlight());
    // The plate behind the logo, where the taskbar draws an app's plate: on hover and while Start is open.
    // The macOS effect draws none, as for the apps: the plate keeps the slot's resting size and place
    // while the logo grows and its slot widens, so the logo would spill off it to one side.
    const inset = (ui.app.slot - ui.app.plate) / 2;
    const plate = dockVertical()
      ? { left: 0, top: inset, width: ui.tile.height, height: ui.app.plate }
      : { top: -ui.app.plateOut, left: inset, width: ui.app.plate, height: ui.tile.height + 2 * ui.app.plateOut };
    const open = c.openHighlight !== false && startUi.open;
    const reach = Math.max(0, (ui.dock.height - ui.tile.height) / 2);
    const mark = image ? (
      <Image src={image} width={px} height={px} fit="contain" style={magnifying() ? MAGNIFIED : { radius: 0 }} />
    ) : (
      <WindowsLogo size={px} color={color} gradient={c.logoColor === "gradient" ? WIN11_GRADIENT : undefined} fills={magnifying()} />
    );
    const part = `${(px / ui.app.icon) * 100}%` as const;
    const [from, to] = c.logoColor === "gradient" ? WIN11_GRADIENT : [color, color];
    const bitmap = magnifyBitmap("dock", dockIndex(ctx.instanceId, 0), dockMetrics());
    const glyph = waving() && !image ? (
      <Image src={logoPicture(Math.round(bitmap * systemScale()), px / ui.app.icon, from, to)} width={ui.app.icon} height={ui.app.icon} fit="fill" style={MAGNIFIED} />
    ) : magnifying() ? <View style={{ width: part, height: part }}>{mark}</View> : mark;
    // Inside the box that takes the pointer and outside the plate: a press shrinks the logo, never
    // that box, and leaves the plate in place.
    const press: Style =
      effect === "windows" && !elastic()
        ? { transition: { transform: { duration: 280, easing: "spring" } }, groupActive: { transform: "scale(0.85)" } }
        : effect !== "none"
          ? pressLook()
          : {};
    const fill = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;
    return (
      <View style={{ position: "relative", ...axisBox(ui.app.slot, ui.tile.height), shrink: 0, group: true, ...magnify.slot }}>
        {spreading() ? null : (
          <View
            style={{
              position: "absolute",
              ...plate,
              radius: devicePx(8),
              ...(glassBar()
                ? {
                    ...litPlate(open ? 0.85 : 0.6),
                    opacity: open ? 1 : 0,
                    transition: { opacity: { duration: 120, easing: "easeOut" } },
                    ...(plateHover && !open ? { groupHover: { opacity: 1 } } : {}),
                  }
                : {
                    background: open ? veil(0.08) : veil(0),
                    borderWidth: 1,
                    borderColor: open ? veil(0.06) : veil(0),
                    transition: { background: { duration: 120, easing: "easeOut" }, borderColor: { duration: 120, easing: "easeOut" } },
                    ...(plateHover && !open ? { groupHover: { background: veil(0.06), borderColor: veil(0.04) } } : {}),
                  }),
            }}
          />
        )}
        <Pressable
          id={id}
          focusable={false}
          onClick={toggleStart}
          onContextMenu={showStartMenu}
          // Over the bar's whole height (Fitts's law, as HitReach does for the apps). Square: a
          // Pressable's radius also rounds the area it takes the pointer in.
          style={{
            position: "absolute",
            ...(dockVertical() ? { left: -reach, right: -reach, top: 0, bottom: 0 } : { top: -reach, bottom: -reach, left: 0, right: 0 }),
            radius: 0,
            cursor: "pointer",
          }}
        >
          {/* The hover effect's box, which the pointer passes through, and the press's, centred on the slot. */}
          <View style={{ ...fill, radius: 10, ...hover }}>
            <View style={{ ...fill, ...press }}>
              {/* The slot's own box inside the taller press box; the logo grows up from its bottom edge with the macOS effect. */}
              <View style={{ position: "absolute", ...(dockVertical() ? { top: 0, bottom: 0, left: reach, width: ui.tile.height } : { left: 0, right: 0, top: reach, height: ui.tile.height }) }}>
                <View style={magnify.box}>
                  <View style={{ radius, align: "center", justify: "center", background: card, ...magnify.icon }}>
                    {glyph}
                  </View>
                </View>
              </View>
            </View>
          </View>
        </Pressable>
      </View>
    );
  },
});
