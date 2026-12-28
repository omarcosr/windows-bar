import { Column, View } from "@tarve/core";
import { WAVE_HEIGHTS, WAVE_SPEED, WAVE_WIDTH, config, waveBar, waveLevel, waveMotion, waveSpeed, waveWidth, type WaveLevel, type WaveMotion } from "../config";
import { effectsCustomised, resetEffects } from "../effects";
import { t } from "../i18n";
import { stillMotion } from "../motion";
import { lookSpecs, setLook, sharedLook, surfaceLook, updateLook, type IntSpec, type LookKey } from "../panels/options";
import { Button, Card, Choice, RangeSetting, Setting, ToggleSetting } from "./kit";
import { waveLive } from "../dock/wave-window";
import { BarPicture, PICTURE_WIDTH } from "./pictures";
import { pictureIcons, set } from "./Settings";

/** The settings window's Effects page: the wave the pointer raises on the bar's edge, and the drop all the bar opens comes out of, each switched on and set. */

const LEVELS: { value: WaveLevel; label: string }[] = [
  { value: "low", label: t("effects.heightLow") },
  { value: "medium", label: t("effects.heightMedium") },
  { value: "high", label: t("effects.heightHigh") },
];
const MOTIONS: { value: WaveMotion; label: string }[] = [
  { value: "bar", label: t("effects.motionBar") },
  { value: "smooth", label: t("settings.motionSmooth") },
  { value: "elastic", label: t("settings.motionElastic") },
];

const changeLook = (key: LookKey, value: unknown) => updateLook((look) => setLook(look, key, value));

/** The bar on the wallpaper as the user has it, with the crest the pointer raises on its edge under its second icon while it raises one. */
function WavePicture() {
  const icons = pictureIcons();
  const full = config.mode === "full";
  return (
    <BarPicture id="effects" width={PICTURE_WIDTH} height={110} material={config.material} bar={{ width: icons.width, height: 26, bottom: full ? 0 : 9, radius: 9, full, wave: waveLive() }}>
      {icons.row}
    </BarPicture>
  );
}

/** The header's button: the wave and the drop back as they are by default. */
export function EffectsReset() {
  return effectsCustomised() ? <Button label={t("effects.reset")} onClick={resetEffects} /> : <View />;
}

export function EffectsPage() {
  // Neither moves with Windows' animations off, nor with the look's "none" (dock/wave-window.tsx settingsNow, menu/drop-shape.ts dropsNow).
  const windowsStill = stillMotion();
  const still = windowsStill || surfaceLook().motion === "none";
  const why = still ? t(windowsStill ? "settings.animationsOff" : "effects.panelsStill") : undefined;
  const wave = waveBar();
  const look = sharedLook();
  const drop = look.opening === "drop";
  const amount = lookSpecs().dropAmount as IntSpec;
  const pace = lookSpecs().dropSpeed as IntSpec;
  return (
    <Column style={{ gap: 16 }}>
      <WavePicture />
      <Card>
        <ToggleSetting
          label={t("effects.wave")}
          description={still ? t(windowsStill ? "effects.waveStillWindows" : "effects.waveStillPanels") : t("effects.waveDescription")}
          checked={wave}
          disabled={still}
          onChange={(on) => set("barEdge", on ? "wave" : "straight")}
        />
        <Setting label={t("effects.height")} description={why} when={wave}>
          <Choice value={waveLevel()} options={LEVELS} disabled={still} onChange={(level) => set("waveHeight", WAVE_HEIGHTS[level])} />
        </Setting>
        <RangeSetting label={t("effects.width")} description={why} when={wave} disabled={still} value={waveWidth()} min={WAVE_WIDTH.min} max={WAVE_WIDTH.max} step={5} unit="%" onChange={(v) => set("waveWidth", Math.round(v))} />
        <RangeSetting label={t("effects.speed")} description={why} when={wave} disabled={still} value={waveSpeed()} min={WAVE_SPEED.min} max={WAVE_SPEED.max} step={5} unit="%" onChange={(v) => set("waveSpeed", Math.round(v))} />
        <Setting label={t("effects.motion")} description={why} when={wave}>
          <Choice value={waveMotion()} options={MOTIONS} disabled={still} onChange={(motion) => set("waveMotion", motion)} />
        </Setting>
      </Card>
      <Card>
        <ToggleSetting
          label={t("effects.drop")}
          description={still ? t(windowsStill ? "effects.dropStillWindows" : "effects.dropStillPanels") : t("effects.dropDescription")}
          checked={drop}
          disabled={still}
          onChange={(on) => changeLook("opening", on ? "drop" : "rise")}
        />
        <RangeSetting label={t("effects.stretch")} description={why} when={drop} disabled={still} value={look.dropAmount} min={amount.min} max={amount.max} step={amount.step} unit="%" onChange={(v) => changeLook("dropAmount", Math.round(v))} />
        <RangeSetting label={t("effects.speed")} description={why} when={drop} disabled={still} value={look.dropSpeed} min={pace.min} max={pace.max} step={pace.step} unit="%" onChange={(v) => changeLook("dropSpeed", Math.round(v))} />
      </Card>
    </Column>
  );
}