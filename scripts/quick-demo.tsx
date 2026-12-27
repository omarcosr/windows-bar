/**
 * Demo data in every store the quick settings panel reads (src/panels/quick.tsx), for the harnesses
 * that draw it with its pollers off (quickRuntime.live): quick-shots.tsx and the settings page's
 * preview (panels-page-shots.tsx). Import it after APPDATA points at a sandbox.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { quick } from "../src/panels/quick-pages";
import { actions } from "../src/services/actions-state";
import { mixer } from "../src/services/audio-mixer";
import { power } from "../src/services/power-mode";
import { privacy } from "../src/services/privacy";
import { quiet } from "../src/services/quiet";
import { radios } from "../src/services/radios";
import { status } from "../src/services/status";
import { tray, type TrayIcon } from "../src/services/taskbar-host";
import { encodePng } from "../src/native/tray-host";
import { hiddenTray } from "../src/widgets/builtin/tray";

/** A 32 px tray icon in `dir`: a filled shape in `rgb`, white ones as apps give a dark taskbar. */
function demoIcon(dir: string, name: string, rgb: [number, number, number], shape: "circle" | "square" | "ring" | "diamond") {
  const n = 32;
  const px = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const dx = x - 15.5;
      const dy = y - 15.5;
      const r = Math.hypot(dx, dy);
      const inside = shape === "circle" ? r < 13 : shape === "ring" ? r < 13 && r > 8 : shape === "square" ? Math.abs(dx) < 11 && Math.abs(dy) < 11 : Math.abs(dx) + Math.abs(dy) < 14;
      if (!inside) continue;
      px.set([...rgb, 255], (y * n + x) * 4);
    }
  const path = join(dir, `${name}.png`);
  writeFileSync(path, encodePng(n, n, px));
  return path;
}

let icons: TrayIcon[] | undefined;
const demoIcons = (dir: string): TrayIcon[] =>
  (icons ??= (
    [
      ["onedrive", [255, 255, 255], "circle", "OneDrive\nUp to date"],
      ["defender", [64, 160, 255], "diamond", "Windows Security"],
      ["discord", [114, 137, 218], "circle", "Discord"],
      ["steam", [200, 200, 210], "ring", "Steam"],
      ["nvidia", [118, 185, 0], "square", "NVIDIA Settings"],
      ["spotify", [30, 215, 96], "circle", "Spotify Premium"],
      ["teams", [98, 100, 167], "square", "Microsoft Teams"],
    ] as const
  ).map(([name, rgb, shape, tip], i) => ({
    key: `demo-${name}`,
    hwnd: 0,
    uid: i,
    guid: "",
    callback: 0,
    version: 4,
    versionKnown: true,
    tip,
    image: demoIcon(dir, name, [...rgb], shape),
    hidden: false,
    exe: "",
    promoted: false,
    showTip: true,
  })));

const WIN = "C:\\Windows";

export interface QuickDemo {
  /** A Wi-Fi radio (else a cable). */
  wifi?: boolean;
  /** A display whose brightness can be set. */
  brightness?: boolean;
  /** Long names everywhere. */
  long?: boolean;
  /** A microphone, and a do not disturb profile the bell sets. */
  tiles?: boolean;
  /** An app using the microphone (the privacy line). */
  inUse?: boolean;
}

/** Fills the panel's stores; `dir` holds the tray icons' pictures. */
export function demoQuick(dir: string, variant: QuickDemo = {}) {
  const { wifi = true, brightness = true, long = false, tiles = true, inUse = wifi && brightness } = variant;
  Object.assign(status, {
    network: wifi ? "wifi" : "ethernet",
    internet: true,
    signal: 82,
    ssid: wifi ? (long ? "Rede do Escritório Central — 5 GHz Andar 3 Sala de Reuniões" : "Casa 5G") : "",
    hasAudio: true,
    audioDevice: long ? "Fone de ouvido (CORSAIR VOID RGB ELITE Wireless Gaming Headset)" : "Alto-falantes (Realtek(R) Audio)",
    volume: 42,
    muted: false,
    hasBattery: true,
    battery: 76,
    plugged: false,
    charging: false,
    batterySeconds: 2 * 3600 + 20 * 60,
  });
  const teams = "Microsoft Teams (trabalho ou escola) — Reunião semanal";
  Object.assign(privacy, {
    microphone: long ? [{ name: teams }, { name: "OBS Studio", path: "C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe" }] : inUse ? [{ name: "Discord", path: "C:\\Users\\u\\AppData\\Local\\Discord\\app-1.0.9262\\Discord.exe" }] : [],
    camera: long ? [{ name: teams }] : [],
    ready: true,
  });
  // Drawn past its entrance: the mixer's icons show.
  quick.entered = true;
  Object.assign(radios, {
    wifi: wifi ? true : null,
    bluetooth: true,
    scanning: false,
    joining: "",
    error: "",
    ready: true,
    networks: wifi
      ? [
          { ssid: long ? "Rede do Escritório Central — 5 GHz Andar 3 Sala de Reuniões" : "Casa 5G", signal: 82, secured: true, known: true, connected: true },
          { ssid: "Casa 2.4G", signal: 64, secured: true, known: true, connected: false },
          { ssid: long ? "VIVOFIBRA-WIFI6-A1B2-ExtensorDoQuartoDosFundos" : "Vizinho_502", signal: 58, secured: true, known: false, connected: false },
          { ssid: "Café da Esquina", signal: 31, secured: false, known: false, connected: false },
          { ssid: "NET_2G7F3A", signal: 18, secured: true, known: false, connected: false },
        ]
      : [],
    devices: [
      { id: "d1", name: long ? "Fones de ouvido Sony WH-1000XM5 do Marcos (escritório)" : "WH-1000XM5", connected: true, kind: "audio", battery: 70 },
      { id: "d2", name: "MX Master 3S", connected: true, kind: "mouse", battery: 15 },
      { id: "d3", name: "Keychron K2", connected: false, kind: "keyboard" },
      { id: "d4", name: "Xbox Wireless Controller", connected: false, kind: "gamepad" },
    ],
  });
  Object.assign(actions, { brightnessSource: brightness ? "panel" : "none", brightness: 64, lightTheme: false, hasMic: tiles, micMuted: true });
  // Without a microphone, on a do not disturb profile the bell does not set: those tiles left out, the rest fill their row.
  Object.assign(quiet, { dnd: false, canSetDnd: tiles, checked: true, ready: true });
  Object.assign(power, {
    mode: "balanced",
    saver: false,
    ready: true,
    plans: [
      { id: "381b4222-f694-41f0-9685-ff5bb260df2e", name: "Equilibrado", active: true },
      { id: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c", name: long ? "Alto desempenho personalizado para jogos e renderização" : "Alto desempenho", active: false },
    ],
  });
  Object.assign(mixer, {
    ready: true,
    outputs: [
      { id: "o1", name: long ? "Fone de ouvido (CORSAIR VOID RGB ELITE Wireless Gaming Headset)" : "Alto-falantes (Realtek(R) Audio)", headphones: long, active: true },
      { id: "o2", name: long ? "Alto-falantes (Realtek(R) Audio)" : "Fone de ouvido (CORSAIR VOID)", headphones: !long, active: false },
      { id: "o3", name: "DELL U2720Q (NVIDIA High Definition Audio)", headphones: false, active: false },
    ],
    sessions: [
      { id: "system", name: "Sons do sistema", path: "", volume: 100, muted: false, playing: false },
      { id: "explorer", name: long ? "Explorador de Arquivos do Windows com um nome bem comprido" : "Explorador de Arquivos", path: `${WIN}\\explorer.exe`, volume: 80, muted: false, playing: true },
      { id: "notepad", name: "Bloco de Notas", path: `${WIN}\\System32\\notepad.exe`, volume: 35, muted: true, playing: true },
    ],
  });
  tray.icons = demoIcons(dir);
  hiddenTray.icons = demoIcons(dir);
  Object.assign(quick, { picked: "", asking: false, passwordOk: false, showPassword: false, forgetting: "", busyDevice: null, deviceFailure: null, modeAsked: null, notice: "" });
}
