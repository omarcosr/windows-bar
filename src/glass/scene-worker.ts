import { runtime } from "../native/ffi";
import { buildScene, type Raster, type SceneJob, type SceneReply, type SceneRequest, type SceneResult } from "./crystal";
import * as crystalSource from "./crystal.ts" with { type: "text" };

/**
 * Builds the glass behind the bar off the dock's thread (tens of ms per build). The Worker runs
 * crystal.ts from its source text, as services/shell-worker.ts does and for the same reason; under
 * txiki and Node, or once the worker failed, it is built here.
 */
const blobUrl = (text: string, type: string) => URL.createObjectURL(new Blob([text], { type }));

let worker: Worker | null | undefined;
let nextSeq = 1;
const waiting = new Map<number, { wall: Raster; job: SceneJob; resolve: (result: SceneResult | null) => void }>();
/** The wallpaper the worker holds. */
let given: Raster | undefined;

function start(): Worker | null {
  if (runtime !== "bun") return null;
  try {
    const module = blobUrl((crystalSource as unknown as { default: string }).default, "application/typescript");
    const started = new Worker(blobUrl(`import { serve } from ${JSON.stringify(module)};\nserve();`, "text/javascript"));
    started.unref();
    started.onmessage = (event: MessageEvent<SceneReply>) => {
      const { seq, result, error } = event.data;
      const asked = waiting.get(seq);
      if (!asked) return;
      waiting.delete(seq);
      if (error !== undefined) console.error("[glass]", error);
      asked.resolve(result ?? null);
    };
    started.onerror = (event) => failed(event.message);
    return started;
  } catch (error) {
    console.error("[glass] worker not started; building on the dock's thread", error);
    return null;
  }
}

function failed(error: unknown) {
  console.error("[glass] worker stopped; building on the dock's thread", error);
  worker?.terminate();
  worker = null;
  const owed = [...waiting.values()];
  waiting.clear();
  for (const { wall, job, resolve } of owed) resolve(buildScene(wall, job));
}

/** Null when it could not be built. */
export function sceneOf(wall: Raster, job: SceneJob): Promise<SceneResult | null> {
  if (worker === undefined) worker = start();
  if (!worker) return Promise.resolve(buildScene(wall, job));
  const seq = nextSeq++;
  return new Promise((resolve) => {
    waiting.set(seq, { wall, job, resolve });
    worker!.postMessage({ seq, job, ...(wall === given ? {} : { wall }) } satisfies SceneRequest);
    given = wall;
  });
}
