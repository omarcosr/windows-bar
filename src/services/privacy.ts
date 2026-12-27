import { store } from "@tarve/core";
import { knownUses, matchUses, processAlive, readConsentStore, walkProcesses, type Device, type DeviceUse, type Match } from "../native/privacy";
import { acquireWatch, onWatchChange } from "../native/shell-events";
import { itemStrings, PKEY } from "../native/shell-item";
import { descriptions } from "./shell-worker";

export interface PrivacyUser {
  /** The program's description ("Google Chrome") or the app's name, else its file or package name. */
  name: string;
  /** The program's path; absent for a packaged app. */
  path?: string;
}

/** The apps using the microphone or the camera now, as Windows' privacy indicator knows them; Windows' own processes left out. */
export const privacy = store({
  microphone: [] as PrivacyUser[],
  camera: [] as PrivacyUser[],
  /** The consent store was read at least once. */
  ready: false,
});

const WINDOWS_DIR = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";

const appNames = new Map<string, string>();
/** A packaged app's name as Start lists it, else its package name ("Microsoft.WindowsCamera"). */
function appName(use: DeviceUse): string {
  const id = use.appId ?? "";
  let name = appNames.get(id);
  if (name === undefined) {
    try {
      name = id ? (itemStrings(`shell:AppsFolder\\${id}`, [PKEY.displayName])[0] ?? "") : "";
    } catch {
      name = "";
    }
    appNames.set(id, name);
  }
  return name || use.family!.split("_")[0]!;
}

/** What each use in the store was found to be (see knownUses): the process list is walked only for a use not seen before. */
const known = new Map<string, Match>();
/** What a walk of the process list waits for: the latest hold's `after`. */
let walkAfter: Promise<unknown> = Promise.resolve();

const fileStem = (path: string) => path.slice(path.lastIndexOf("\\") + 1).replace(/\.exe$/i, "");

/** The use's name, undefined while the worker still reads the program's description. */
function knownName(use: DeviceUse): string | undefined {
  if (!use.path) return appName(use);
  const description = descriptions.get(use.path.toLowerCase());
  return description === undefined ? undefined : description || fileStem(use.path);
}

let generation = 0;

/** Shows `uses` once their names are known, unless a later read began. */
async function publish(uses: DeviceUse[], run: number) {
  let names = uses.map(knownName);
  if (names.includes(undefined)) {
    await Promise.all(uses.filter((use) => use.path).map((use) => descriptions.wait(use.path!.toLowerCase())));
    if (run !== generation) return;
    names = uses.map(knownName);
  }
  const of = (device: Device) =>
    uses.flatMap((use, i) => (use.device !== device ? [] : [use.path ? { name: names[i] ?? fileStem(use.path), path: use.path } : { name: names[i]! }]));
  const microphone = of("microphone");
  const camera = of("camera");
  if (JSON.stringify(microphone) !== JSON.stringify(privacy.microphone)) privacy.microphone = microphone;
  if (JSON.stringify(camera) !== JSON.stringify(privacy.camera)) privacy.camera = camera;
  privacy.ready = true;
}

/** The store's uses known at once; those never seen (or whose process ended) after a walk of the process list. */
async function refresh() {
  const run = ++generation;
  const entries = readConsentStore();
  const { uses, unknown } = knownUses(entries, WINDOWS_DIR, known, processAlive);
  const shown = publish(uses, run);
  if (!unknown.length) return shown;
  await walkAfter;
  if (run !== generation) return;
  const processes = await walkProcesses(unknown.some((entry) => entry.packaged), () => run !== generation);
  if (!processes) return;
  matchUses(unknown, processes, known);
  await shown;
  if (run !== generation) return;
  await publish(knownUses(entries, WINDOWS_DIR, known, processAlive).uses, run);
}

function watchPrivacy() {
  const releases = [acquireWatch("consentStore"), acquireWatch("consentStoreMachine")];
  const off = onWatchChange(["consentStore", "consentStoreMachine"], () => void refresh());
  void refresh();
  return () => {
    off();
    releases.forEach((release) => release());
    // A read still waiting on names or the process list lands nowhere.
    generation++;
  };
}

let users = 0;
let stop: (() => void) | null = null;

/**
 * Read when held and again whenever the consent store changes (a registry change notification on
 * HKCU's and HKLM's ConsentStore), nothing polled. A use seen before shows at once; a new one once
 * the process list was walked (walkProcesses: ~12 ms of the JS thread in 2 ms slices), which waits
 * for `after` when given (a panel's entrance). Shared by its users. The last lists stay when
 * released, so a closing panel keeps its look; the next hold reads them again before anything shows.
 */
export const privacyPoller = {
  acquire(after?: Promise<unknown>): () => void {
    walkAfter = after ?? Promise.resolve();
    if (users++ === 0) stop = watchPrivacy();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--users === 0) {
        stop?.();
        stop = null;
      }
    };
  },
};
