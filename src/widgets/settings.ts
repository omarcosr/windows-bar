import { store, toRaw } from "@tarve/core";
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

/**
 * The config key listing the text settings typed but not yet confirmed. Each keystroke is saved, so
 * closing the gallery or quitting loses nothing, but a half-typed host or key must not receive a
 * credential, even after a restart: what reads a listed setting to reach a server waits.
 */
export const TYPING = "$typing";

const typingKeys = (config: object): string[] => {
  const keys = (toRaw(config) as Record<string, unknown>)[TYPING];
  return Array.isArray(keys) ? keys : [];
};

/** A keystroke in a text setting: saved, and listed as typing until confirmSetting. */
export function typeSetting(ctx: WidgetContext<Record<string, unknown>>, key: string, value: string) {
  const typing = typingKeys(ctx.config);
  ctx.config[key] = value;
  if (!typing.includes(key)) ctx.config[TYPING] = [...typing, key];
  ctx.save();
}

/** The text setting's field was left or Enter pressed: its value counts from now. */
export function confirmSetting(ctx: WidgetContext<Record<string, unknown>>, key: string) {
  const typing = typingKeys(ctx.config);
  if (!typing.includes(key)) return;
  const rest = typing.filter((k) => k !== key);
  if (rest.length) ctx.config[TYPING] = rest;
  else delete ctx.config[TYPING];
  ctx.save();
}

/** The gallery closed: what was typed in `configs` counts, also in a field that never lost the focus. True when any did. */
export function confirmTyped(configs: Iterable<object>) {
  let any = false;
  for (const config of configs) {
    if (typingKeys(config).length === 0) continue;
    delete (config as Record<string, unknown>)[TYPING];
    any = true;
  }
  return any;
}

/** Whether `read` reads a setting still being typed from `config`. */
export function readsTyping<C extends object>(config: C, read: (config: C) => unknown) {
  const typing = typingKeys(config);
  if (typing.length === 0) return false;
  let reads = false;
  read(
    new Proxy(toRaw(config), {
      get(target, key, receiver) {
        if (typeof key === "string" && typing.includes(key)) reads = true;
        return Reflect.get(target, key, receiver);
      },
    }),
  );
  return reads;
}

