import { toRaw, type AppHandle } from "@tarve/core";
import { config, onConfigSaved, saveConfig, type WidgetInstance } from "../config";
import { mainBar } from "../runtime/bar";
import { getWidget } from "./registry";
import { clockGroup, onClock, type ClockGroup } from "../services/clock";
import type { WidgetContext, WidgetDefinition } from "./types";

export interface MountedWidget {
  instance: WidgetInstance;
  definition: WidgetDefinition;
  ctx: WidgetContext<Record<string, unknown>>;
  state: object;
  /** A gallery preview's clocks (the time it shows), resting until it is seen. */
  clocks?: ClockGroup;
  dispose(): void;
}

const mounted = new Map<string, MountedWidget>();
let appHandle: AppHandle | undefined;

export function setWidgetApp(app: AppHandle) {
  appHandle = app;
}

/** Whether a widget of `type` has a place on this process's bar: one only the main bar has is not drawn on the others. */
export const onThisBar = (type: string) => mainBar || !getWidget(type)?.mainBarOnly;

/** The instance placed under `id`, on this bar or the others' (config.secondaryWidgets). */
function placed(id: string): WidgetInstance | undefined {
  return config.widgets.find((w) => w.id === id) ?? config.secondaryWidgets?.find((w) => w.id === id);
}

/** Fills in config keys added since the instance was saved. */
function completed(instance: WidgetInstance, definition: WidgetDefinition) {
  for (const [key, value] of Object.entries(definition.defaultConfig)) {
    if (!(key in instance.config)) instance.config[key] = structuredClone(value);
  }
  return instance;
}

/**
 * A mounted widget follows its instance when the config brings it anew (another bar's change comes
 * from the main one whole: runtime/bar.ts), before the widgets' own listeners hear of the change.
 */
function follow(widget: MountedWidget, instance: WidgetInstance | undefined) {
  if (instance && toRaw(instance) !== toRaw(widget.instance)) widget.instance = completed(instance, widget.definition);
}
onConfigSaved(() => {
  for (const widget of mounted.values()) follow(widget, placed(widget.instance.id));
});

export function mountWidget(instance: WidgetInstance): MountedWidget | undefined {
  const existing = mounted.get(instance.id);
  if (existing) {
    follow(existing, instance);
    return existing;
  }
  const definition = getWidget(instance.type);
  if (!definition) return undefined;
  completed(instance, definition);
  // A gallery preview is a picture with sample data: it reads once, and only the clocks it
  // subscribes to on the shared clock move it, while it is seen (clocks). Ninety live previews
  // (clocks, pollers, network refreshes) each re-rendering the gallery made it crawl.
  const preview = instance.id.startsWith("preview:");
  const disposers: (() => void)[] = [];
  let disposed = false;
  const label = `[widget ${instance.id}]`;
  const run = (fn: () => unknown) => {
    try {
      const result = fn();
      if (result instanceof Promise) result.catch((error) => console.error(label, error));
    } catch (error) {
      console.error(label, error);
    }
  };
  /** The instance as the config holds it now (follow). */
  let live = instance;
  const ctx: WidgetContext<Record<string, unknown>> = {
    instanceId: instance.id,
    get config() {
      return live.config;
    },
    get app() {
      if (!appHandle) throw new Error("widget used the app before it started");
      return appHandle;
    },
    save: saveConfig,
    every(ms, fn) {
      run(fn);
      if (preview) return;
      // On the shared clock (services/clock.ts): one timer for every widget. Behind a full-screen
      // app nothing shows, so the tick rests and runs once when the dock is back.
      let due = Date.now() + ms;
      const sub = onClock(
        (_now, covered) => (covered ? null : due),
        (now) => {
          due = Math.max(due + ms, now + 1);
          run(fn);
        },
      );
      disposers.push(sub.cancel);
    },
    ticker(ms, fn) {
      let sub: ReturnType<typeof onClock> | undefined;
      let due = 0;
      const ticker = {
        start() {
          if (sub || disposed || preview) return;
          due = Date.now() + ms;
          sub = onClock(
            () => due,
            (now) => {
              due = Math.max(due + ms, now + 1);
              run(fn);
            },
          );
        },
        stop() {
          sub?.cancel();
          sub = undefined;
        },
        get running() {
          return !!sub;
        },
      };
      disposers.push(() => ticker.stop());
      return ticker;
    },
    onDispose(fn) {
      disposers.push(fn);
    },
  };
  const [state, clocks] = preview ? clockGroup(() => definition.setup(ctx)) : [definition.setup(ctx), undefined];
  const widget: MountedWidget = {
    get instance() {
      return live;
    },
    set instance(next) {
      live = next;
    },
    definition,
    ctx,
    state,
    clocks,
    dispose() {
      disposed = true;
      disposers.forEach((fn) => run(fn));
      mounted.delete(instance.id);
    },
  };
  // Whatever else the preview acquired in setup (shared pollers, hosts) is let go at once: its
  // first reading is already in the state.
  if (clocks) for (const fn of disposers.splice(0)) clocks.owns(fn) ? disposers.push(fn) : run(fn);
  mounted.set(instance.id, widget);
  return widget;
}

export function disposeWidget(id: string) {
  mounted.get(id)?.dispose();
}

/** Drops mounted widgets whose instance is no longer in `keep`. */
export function pruneWidgets(keep: Iterable<string>) {
  const ids = new Set(keep);
  for (const [id, widget] of mounted) if (!ids.has(id)) widget.dispose();
}
