import { store } from "@tarve/core";
import { join } from "node:path";
import { configDir } from "../config";
import { answer, type Job, type Pixels, type Reply, type Request, type ShellLookups } from "../native/shell-core";
import * as coreSource from "../native/shell-core.ts" with { type: "text" };
import { iconsHere, identityHere, jumpListsHere } from "../native/shell-here";

/**
 * Shell icons, the lookups behind each window's app identity and apps' jump lists, read off the
 * dock's thread: a cold icon takes 7–100 ms, the app resolver's first answer ~30 ms and a first jump
 * list up to ~130 ms, which stalled input and frames at start-up, whenever an app appeared and on a
 * right-click. They run in one Worker with its own COM apartment (the shell's objects belong to the
 * thread that made them, so a jump list's items are opened and pinned there too), on bun:ffi.
 *
 * A trimmed Bun executable cannot start a Worker from a module file of the app, so the worker is
 * made of source text: shell-core.ts as the build embeds it (a text import), loaded from a blob
 * URL that Bun transpiles as TypeScript.
 */

const blobUrl = (text: string, type: string) => URL.createObjectURL(new Blob([text], { type }));
const moduleUrl = (source: unknown) => blobUrl((source as { default: string }).default, "application/typescript");

const lookupsHere = (): ShellLookups => ({ ...iconsHere(), ...identityHere(), ...jumpListsHere() });

/** The job read on the dock's thread: where no worker runs, or once it failed. Icons that fail read as none, as before. */
function readHere(job: Job): unknown {
  if (job.op !== "icon") return answer(lookupsHere(), job);
  try {
    return iconsHere().shellIconPixels(job.path, job.px);
  } catch {
    return null;
  }
}

const waiting = new Map<number, { job: Job; resolve: (value: unknown) => void }>();
let nextSeq = 1;
let worker = start();

function start(): Worker | null {
  try {
    const source = [
      `import * as bunFfi from "bun:ffi";`,
      `import * as fs from "node:fs";`,
      `import * as core from ${JSON.stringify(moduleUrl(coreSource))};`,
      `const ffi = { ...bunFfi, FfiUnsupported: class FfiUnsupported extends Error {} };`,
      `core.serve(core.shellLookups(ffi, core.comHelpers(ffi)), fs, ${JSON.stringify(join(configDir, "icon-cache"))});`,
    ].join("\n");
    const started = new Worker(blobUrl(source, "text/javascript"));
    // The dock's exit does not wait for it: the worker ends with the process.
    started.unref();
    started.onmessage = (event: MessageEvent<Reply[]>) => {
      for (const reply of event.data) {
        const asked = waiting.get(reply.seq);
        if (!asked) continue;
        waiting.delete(reply.seq);
        if (reply.error !== undefined) console.error("[shell-worker]", asked.job.op, reply.error);
        asked.resolve(reply.error === undefined ? reply.value : asked.job.op === "icon" ? null : "");
      }
    };
    started.onerror = (event) => failed(event.message);
    return started;
  } catch (error) {
    console.error("[shell-worker] not started; reading on the dock's thread", error);
    return null;
  }
}

/** The worker died: what it still owed, and everything after, is read on the dock's thread. */
function failed(error: unknown) {
  console.error("[shell-worker] stopped; reading on the dock's thread", error);
  worker?.terminate();
  worker = null;
  const owed = [...waiting.values()];
  waiting.clear();
  for (const { job, resolve } of owed) {
    try {
      resolve(readHere(job));
    } catch (error) {
      // One lookup that fails here reads as none, as in the worker, and the rest are still answered.
      console.error("[shell-worker]", job.op, error);
      resolve("");
    }
  }
}

function lookUp(job: Job): Promise<unknown> {
  if (!worker) return Promise.resolve(readHere(job));
  const seq = nextSeq++;
  return new Promise((resolve) => {
    waiting.set(seq, { job, resolve });
    worker!.postMessage({ seq, job } satisfies Request);
  });
}

/**
 * Answers by key, kept for the dock's lifetime. get() never waits: it gives undefined while the
 * worker reads the answer, and a render that got undefined renders again once the answer lands.
 * Where no worker runs, get() reads it at once.
 */
export class Answers<T> {
  private readonly known = new Map<string, T>();
  private readonly pending = new Map<string, Promise<T>>();
  /** Bumped per key as answers land: what a render reads to hear of it. */
  private readonly landed = store<Record<string, number>>({});

  constructor(private readonly jobFor: (key: string) => Job) {}

  get(key: string): T | undefined {
    if (this.known.has(key)) return this.known.get(key);
    if (!worker) {
      const value = readHere(this.jobFor(key)) as T;
      this.known.set(key, value);
      return value;
    }
    void this.landed[key];
    void this.wait(key);
    return undefined;
  }

  wait(key: string): Promise<T> {
    if (this.known.has(key)) return Promise.resolve(this.known.get(key)!);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = lookUp(this.jobFor(key)).then((value) => {
        this.pending.delete(key);
        this.known.set(key, value as T);
        this.landed[key] = (this.landed[key] ?? 0) + 1;
        return value as T;
      });
      this.pending.set(key, pending);
    }
    return pending;
  }

  /** Reads the key again next time it is asked for. */
  forget(key: string) {
    this.known.delete(key);
  }

  /** Keeps only the answers whose key passes. */
  retain(keep: (key: string) => boolean) {
    for (const key of this.known.keys()) if (!keep(key)) this.known.delete(key);
    for (const key of Object.keys(this.landed)) if (!keep(key)) delete this.landed[key];
  }
}

export type JumpJob = Extract<Job, { op: "jumpList" | "jumpOpen" | "jumpPin" | "jumpRelease" }>;

/**
 * A jump-list job (shell-core's jumpLists), run where the lists live: the worker, else this thread.
 * The worker takes them before the icons it has queued. A job that fails answers "".
 */
export function jumpJob(job: JumpJob): Promise<unknown> {
  try {
    return lookUp(job);
  } catch (error) {
    console.error("[shell-worker]", job.op, error);
    return Promise.resolve("");
  }
}

/** `${px}|${path}`: the shell's icon for the path at px physical pixels, null when it has none. */
export const iconPixels = new Answers<Pixels | null>((key) => {
  const bar = key.indexOf("|");
  return { op: "icon", px: Number(key.slice(0, bar)), path: key.slice(bar + 1) };
});

/** The program behind an AppUserModelID (shell-core's programOfAppId), lower-cased; "" when the shell knows none. */
export const programs = new Answers<string>((id) => ({ op: "program", id }));

/** A program's FileDescription by its lower-cased path, "" without one. */
export const descriptions = new Answers<string>((exe) => ({ op: "description", exe }));
