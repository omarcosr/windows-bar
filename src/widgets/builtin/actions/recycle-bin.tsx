import { Column, Image, Text, View, type ImageRgbaSource } from "@tarve/core";
import type { Pixels } from "../../../native/shell-core";
import { shellIconPixels, systemScale } from "../../../native/shell-icon";
import { actions, emptyRecycle, formatBytes, recyclePoller } from "../../../services/actions-state";
import { Answers } from "../../../services/shell-worker";
import { launch } from "../../../services/windows";
import { devicePx, numeric, ui } from "../../../theme";
import { HoverTip } from "../../../menu/hover-tip";
import { Tile } from "../../ui";
import { defineWidget } from "../../types";
import { fluent, G, Glyph } from "./shared";

import { t, language } from "../../../i18n";
const FOLDER = "shell:RecycleBinFolder";

/** The Recycle Bin's own shell icon (empty or full, as the desktop shows it) by `${px}|${full}`, read on the shell worker. */
const binIcons = new Answers<Pixels | null>((key) => ({ op: "icon", px: Number(key.slice(0, key.indexOf("|"))), path: FOLDER }));
const images = new Map<string, ImageRgbaSource | null>();

/**
 * The bin's icon at `px` for its state: undefined while the worker reads it, unless `here` reads it
 * on this thread. The shell's icon reflects the bin's state itself; the key only reads it again when
 * the state flips.
 */
function binIcon(px: number, full: boolean, here: boolean): ImageRgbaSource | null | undefined {
  const key = `${px}|${full}`;
  if (images.has(key)) return images.get(key)!;
  let pixels: Pixels | null | undefined;
  if (!here) pixels = binIcons.get(key);
  else {
    try {
      pixels = shellIconPixels(FOLDER, px);
    } catch {
      pixels = null;
    }
  }
  if (pixels === undefined) return undefined;
  const image = pixels ? { ...pixels, cacheKey: `actions-recycle:${key}` } : null;
  images.set(key, image);
  return image;
}

type Shown = { items: number; bytes: number; icon: ImageRgbaSource | null };
/** What each tile shows: a new count and size wait for the icon of their state, so the three change together. */
const shown = new Map<string, Shown>();

const count = (n: number) => t("widgets.actions.recycleBin.items", { count: n });

export default defineWidget({
  type: "actions-recycle-bin",
  name: t("widgets.actions.recycleBin.recycleBin"),
  description: t("widgets.actions.recycleBin.itemsAndSpaceUsed"),
  category: "apps",
  defaultConfig: { showDetails: true },
  settings: [{ kind: "toggle", key: "showDetails", label: t("widgets.actions.recycleBin.showCountAndSize") }],
  setup(ctx) {
    const preview = ctx.instanceId.startsWith("preview:");
    shown.delete(ctx.instanceId);
    // The bar's tile reads the bin at once when it was never read: its first frame shows the bin as it is.
    ctx.onDispose(recyclePoller.acquire(!preview));
    ctx.onDispose(() => shown.delete(ctx.instanceId));
    return {};
  },
  menu() {
    return [
      [{ label: t("widgets.actions.recycleBin.openRecycleBin"), icon: fluent(G.recycle), onSelect: () => launch(FOLDER) }],
      actions.recycleItems > 0 ? [{ label: t("widgets.actions.recycleBin.emptyRecycleBin"), icon: fluent(G.recycle), danger: true, onSelect: emptyRecycle }] : [],
    ].filter((section) => section.length > 0);
  },
  View({ ctx, preview }) {
    const demo = preview && actions.recycleItems === 0;
    const size = devicePx(Math.min(28, ui.tile.height - 14), true);
    const want = { items: demo ? 12 : actions.recycleItems, bytes: demo ? 48_300_000 : actions.recycleBytes };
    const last = shown.get(ctx.instanceId);
    // A preview waits for the bin's read (its sample stands in for an empty bin only); the bar's tile at
    // start reads its icon here, as it read the bin.
    const icon = preview && !actions.recycleRead ? undefined : binIcon(Math.round(size * systemScale()), want.items > 0, !preview && !last);
    const state = icon === undefined ? last : { ...want, icon };
    if (!state) return <View />;
    if (state !== last) shown.set(ctx.instanceId, state);
    const { items, bytes } = state;
    const lines = ui.tile.lines;
    return (
      <HoverTip id={`tip:${ctx.instanceId}:bin`} tip={() => [t("widgets.actions.recycleBin.recycleBin"), actions.recycleItems ? `${count(actions.recycleItems)} · ${formatBytes(actions.recycleBytes)}` : t("widgets.actions.recycleBin.empty")]} disabled={preview}>
        <Tile
          icon={state.icon ? <Image src={state.icon} width={size} height={size} fit="contain" style={{ radius: 0 }} /> : <Glyph code={G.recycle} />}
          value={ctx.config.showDetails ? String(items) : undefined}
          padding={{ left: 8, right: ctx.config.showDetails ? 12 : 8 }}
          onClick={preview ? undefined : () => launch(FOLDER)}
        >
          {state.icon ? <Image src={state.icon} width={size} height={size} fit="contain" style={{ radius: 0 }} /> : <Glyph code={G.recycle} />}
          {ctx.config.showDetails ? (
            <Column style={{ gap: lines.gap }}>
              <Text size={lines.primary} weight={600} color={ui.text} style={{ ...numeric, lineHeight: lines.lineHeight }}>
                {items ? count(items) : t("widgets.actions.recycleBin.empty")}
              </Text>
              {items ? (
                <Text size={lines.secondary} color={ui.muted} style={{ ...numeric, lineHeight: lines.lineHeight }}>
                  {formatBytes(bytes)}
                </Text>
              ) : null}
            </Column>
          ) : null}
        </Tile>
      </HoverTip>
    );
  },
});
