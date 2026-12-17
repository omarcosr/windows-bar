import { store } from "@tarve/core";
import type { WidgetContext, WidgetSetting } from "./types";

type AnySetting = WidgetSetting<Record<string, unknown>>;

/** Which placed widget has its options open in the gallery. */
export const widgetSettings = store({ editing: null as string | null });

export function editWidgetSettings(id: string | null) {
  widgetSettings.editing = id;
}

/** The settings that apply to this config right now. */
export function activeSettings(settings: readonly AnySetting[] | undefined, config: Record<string, unknown>) {
  return (settings ?? []).filter((s) => !s.when || s.when(config));
}

export function setSetting(ctx: WidgetContext<Record<string, unknown>>, key: string, value: unknown) {
  ctx.config[key] = value;
  ctx.save();
}

