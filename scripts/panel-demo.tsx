/**
 * Demo data and a panel of the kit's controls, for the panel harnesses (panel-shots.tsx,
 * panel-dock.tsx). Import it after APPDATA points at a sandbox: the modules it loads read the config.
 */
import { Row, View, store } from "@tarve/core";
import * as panel from "../src/menu/panel";
import * as kit from "../src/menu/panel-kit";
import { disks, processDetail } from "../src/services/hardware-perf";
import { system } from "../src/services/system";

type PanelSpec = panel.PanelSpec;

const wave = (n: number, base: number, swing: number, seed: number) =>
  Array.from({ length: n }, (_, i) => Math.max(1, Math.min(99, Math.round(base + swing * Math.sin(i / 4 + seed) + swing * 0.5 * Math.sin(i / 1.7 + seed * 2)))));

export function demoSystem() {
  system.cpuHistory = wave(60, 24, 10, 1);
  system.ramHistory = wave(60, 58, 3, 2);
  system.cpu = system.cpuHistory[59]!;
  system.ram = system.ramHistory[59]!;
  system.ramTotalGb = 31.7;
  system.ramUsedGb = (31.7 * system.ram) / 100;
}

const WIN = "C:\\Windows";
const GB = 1024 ** 3;
const MB = 1024 ** 2;

export function demoProcesses() {
  processDetail.topCpu = [
    { name: "chrome", path: "", count: 18, value: 9.6 },
    { name: "Code", path: "", count: 11, value: 5.2 },
    { name: "explorer", path: `${WIN}\\explorer.exe`, count: 1, value: 2.1 },
    { name: "dwm", path: `${WIN}\\System32\\dwm.exe`, count: 1, value: 1.4 },
    { name: "Teams", path: "", count: 6, value: 0.8 },
    { name: "notepad", path: `${WIN}\\System32\\notepad.exe`, count: 1, value: 0.3 },
  ];
  processDetail.topRam = [
    { name: "chrome", path: "", count: 18, value: 2.4 * GB },
    { name: "Code", path: "", count: 11, value: 1.1 * GB },
    { name: "Teams", path: "", count: 6, value: 640 * MB },
    { name: "explorer", path: `${WIN}\\explorer.exe`, count: 1, value: 212 * MB },
    { name: "dwm", path: `${WIN}\\System32\\dwm.exe`, count: 1, value: 148 * MB },
    { name: "notepad", path: `${WIN}\\System32\\notepad.exe`, count: 1, value: 22 * MB },
  ];
}

export function demoDisks() {
  disks.list = [
    { root: "C:\\", letter: "C:", kind: "fixed", label: "Windows", free: 182 * GB, total: 476 * GB, system: true, state: "ready" },
    { root: "D:\\", letter: "D:", kind: "fixed", label: "Jogos", free: 96 * GB, total: 931 * GB, system: false, state: "ready" },
    { root: "F:\\", letter: "F:", kind: "fixed", label: "", free: 0, total: 0, system: false, state: "reading" },
    { root: "G:\\", letter: "G:", kind: "fixed", label: "", free: 0, total: 0, system: false, state: "stalled" },
    { root: "E:\\", letter: "E:", kind: "removable", label: "", free: 21 * GB, total: 58 * GB, system: false, state: "ready" },
    { root: "Z:\\", letter: "Z:", kind: "network", label: "nas", free: 0, total: 0, system: false, state: "unavailable" },
  ];
  disks.ready = true;
}

/** A panel without its pollers: the demo data stays. */
export const still = (spec: PanelSpec): PanelSpec => ({ ...spec, acquire: undefined });

/** The kit's controls on one panel, with a second page: what the next panels are built from, and the slider measured. */
export const kitState = store({ volume: 42, wifi: true, bluetooth: false, saver: false, night: true, focus: false, sync: true });
const volumeGlyph = (v: number) => (v === 0 ? 0xe992 : v <= 33 ? 0xe993 : v <= 66 ? 0xe994 : 0xe995);

export const kitPanel: PanelSpec = {
  id: "kit",
  width: 360,
  View() {
    if (panel.panelPage() === "wifi")
      return (
        <>
          <kit.PanelHeader title="Wi-Fi" trailing={<kit.Switch id="k-wifi-switch" label="Wi-Fi" checked={kitState.wifi} onChange={(v) => (kitState.wifi = v)} />} />
          <kit.Card padding={4} gap={0}>
            <kit.RowItem icon={0xe701} title="Casa 5G" subtitle="Conectado, protegido" trailing={<kit.Glyph code={0xe72e} size={14} color="#8e8e93" />} onClick={() => {}} />
            <kit.RowItem icon={0xe701} title="Escritório" subtitle="Protegido" onClick={() => {}} />
            <kit.RowItem icon={0xe701} title="Café" subtitle="Aberto" onClick={() => {}} />
          </kit.Card>
          <kit.EmptyState glyph={0xe774} title="Mais redes" text="Procure mais redes nas configurações." action={<kit.PanelButton label="Configurações de rede" onClick={() => {}} />} />
        </>
      );
    return (
      <>
        <kit.PanelHeader title="Kit" trailing={<kit.IconButton glyph={0xe713} label="Configurações" onClick={() => {}} />} />
        <Row style={{ gap: 8 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <kit.WideTile id="k-wifi" glyph={0xe701} title="Wi-Fi" subtitle="Casa 5G" on={kitState.wifi} onToggle={() => (kitState.wifi = !kitState.wifi)} onMore={() => panel.showPage("wifi")} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <kit.WideTile glyph={0xe702} title="Bluetooth" subtitle="Desligado" on={kitState.bluetooth} onToggle={() => (kitState.bluetooth = !kitState.bluetooth)} onMore={() => {}} />
          </View>
        </Row>
        <Row style={{ gap: 8 }}>
          <kit.SmallTile glyph={0xe708} label="Luz noturna" on={kitState.night} onToggle={() => (kitState.night = !kitState.night)} style={{ flex: 1 }} />
          <kit.SmallTile glyph={0xebaa} label="Economia" on={kitState.saver} onToggle={() => (kitState.saver = !kitState.saver)} style={{ flex: 1 }} />
          <kit.SmallTile glyph={0xe7e8} label="Foco" on={kitState.focus} onToggle={() => (kitState.focus = !kitState.focus)} style={{ flex: 1 }} />
        </Row>
        <kit.PanelSlider id="k-volume" label="Volume" value={kitState.volume} glyph={volumeGlyph} valueText={(v) => `${v}`} onChange={(v) => (kitState.volume = v)} />
        <kit.SectionTitle title="Seção" trailing={<kit.IconButton glyph={0xe72c} label="Atualizar" size={24} onClick={() => {}} />} />
        <kit.Card gap={10}>
          <Row style={{ align: "center", gap: 10 }}>
            <View style={{ flex: 1 }}>
              <kit.Meter value={0.72} label="Uso" />
            </View>
            <kit.Switch label="Sincronizar" checked={kitState.sync} onChange={(v) => (kitState.sync = v)} />
          </Row>
          <kit.AreaChart values={system.cpuHistory} capacity={60} width={360 - 2 - 32 - 24} height={56} label="Histórico" />
        </kit.Card>
        <Row style={{ gap: 8 }}>
          <kit.PanelButton label="Cancelar" grow onClick={() => {}} />
          <kit.PanelButton label="Aplicar" variant="accent" grow onClick={() => {}} />
        </Row>
      </>
    );
  },
};
