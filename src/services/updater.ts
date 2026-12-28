import { canInstallUpdate, checkForUpdate, cleanupUpdate, confirmUpdate, downloadUpdate, installUpdate, store, type Update } from "@tarve/core";
import pkg from "../../package.json" with { type: "json" };
import { config } from "../config";
import { endBars, resumeBars } from "../runtime/bar-processes";
import { refreshLoop, remoteGet } from "./remote";

/**
 * Self-updates from GitHub Releases, the Tarve way: `bun run release` builds, signs (tarve release)
 * and uploads WindowsBar.exe and latest.json; the app checks the signed manifest, downloads the
 * new executable, verifies it and swaps itself (installUpdate restarts it).
 */
export const UPDATE_REPO = "omarcosr/windows-bar";
/** WINDOWSBAR_UPDATE_URL points a copy at another feed (local tests); the manifest is still verified. */
const UPDATE_URL = process.env.WINDOWSBAR_UPDATE_URL || `https://github.com/${UPDATE_REPO}/releases/latest/download/latest.json`;
/** Ed25519 public key from `tarve keygen`; its private half (windows-bar-update.key) signs releases. */
const UPDATE_PUBLIC_KEY = "vE8Xw8cUxDOZnioS0ka0KelRK+2HT7wy2Aou4RDce6Q=";
const CHECK_EVERY = 6 * 60 * 60 * 1000;

export const APP_VERSION: string = pkg.version;

export type UpdateStatus = "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error" | "unsupported";

export const updater = store({
  status: "idle" as UpdateStatus,
  version: "",
  notes: "",
  progress: 0,
  error: "",
  checkedAt: 0,
});

let pending: Update | null = null;
let downloaded = "";

/** A built, installed copy (not `bun src/main.tsx`) in a folder it can write to. */
export function updatesSupported() {
  return !/\\bun(\.exe)?$/i.test(process.execPath) && canInstallUpdate();
}

/** The check and the download under way: who asks meanwhile waits for them. */
let checking: Promise<void> | undefined;
let downloading: Promise<void> | undefined;

/** Checks for a new release, and downloads it when config.autoUpdate is on. */
export async function checkNow(): Promise<void> {
  if (!updatesSupported()) {
    updater.status = "unsupported";
    return;
  }
  if (!checking && downloading) return downloading;
  checking ??= check().finally(() => (checking = undefined));
  return checking;
}

async function check(): Promise<void> {
  // The update already downloaded and verified stays ready unless there is a newer one.
  const ready = updater.status === "ready";
  updater.status = "checking";
  updater.error = "";
  try {
    const update = await checkForUpdate({ url: UPDATE_URL, publicKey: UPDATE_PUBLIC_KEY, currentVersion: APP_VERSION });
    updater.checkedAt = Date.now();
    if (!update) {
      pending = null;
      updater.status = "current";
      return;
    }
    pending = update;
    if (ready && update.version === updater.version) {
      updater.status = "ready";
      return;
    }
    Object.assign(updater, { status: "available", version: update.version, notes: update.notes ?? "" });
    if (config.autoUpdate) await download();
  } catch (error) {
    Object.assign(updater, { status: ready ? "ready" : "error", error: error instanceof Error ? error.message : String(error) });
  }
}

/** Downloads and verifies the pending update; it is installed by restartToUpdate(). */
export async function download(): Promise<void> {
  if (!pending) return;
  downloading ??= fetchUpdate(pending).finally(() => (downloading = undefined));
  return downloading;
}

async function fetchUpdate(update: Update): Promise<void> {
  updater.status = "downloading";
  updater.progress = 0;
  try {
    downloaded = await downloadUpdate(update, {
      onProgress: (received, total) => {
        updater.progress = total ? received / total : 0;
      },
    });
    updater.status = "ready";
  } catch (error) {
    Object.assign(updater, { status: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Swaps the executable for the downloaded one and starts it; this process exits (its exit handlers
 * give the strip and the Windows taskbar back first). The other displays' bars, processes of the
 * same executable, end before it is swapped; they start again when it could not be. A new version
 * that does not reach `updateStarted` is replaced by this one again; packs come back on their own.
 */
export async function restartToUpdate(): Promise<void> {
  if (!downloaded) return;
  await endBars();
  try {
    try {
      installUpdate(downloaded, { restart: true, rollback: true });
    } catch (error) {
      // The watchdog of the rollback cannot run everywhere (PowerShell in Constrained Language mode).
      console.error("[updater] rollback", error);
      installUpdate(downloaded, { restart: true });
    }
  } catch (error) {
    Object.assign(updater, { status: "error", error: error instanceof Error ? error.message : String(error) });
    resumeBars();
  }
}

/** The dock is up: an update on trial is kept. */
export function updateStarted() {
  try {
    confirmUpdate();
  } catch (error) {
    console.error("[updater] confirm", error);
  }
}

/** Checks, downloads and installs right away (`WindowsBar.exe --update`); restarts when there is one. */
export async function updateNow(): Promise<void> {
  if (updater.status !== "ready") await checkNow();
  if (updater.status === "available") await download();
  if (updater.status === "ready") await restartToUpdate();
}

/**
 * The scheduled check: the manifest is asked for conditionally first (ETag / Last-Modified of the
 * release asset); a 304 means the release is the one already checked, so nothing is verified again.
 */
let checkedOnce = false;
async function scheduledCheck() {
  const probe = await remoteGet(UPDATE_URL, {}, "Update").catch(() => null);
  if (probe?.notModified && checkedOnce && !updater.error) {
    updater.checkedAt = Date.now();
    return;
  }
  await checkNow();
  checkedOnce = !updater.error;
}

/**
 * Removes what the previous update left, then checks a minute after start and every 6 h (a failed
 * check, e.g. offline, backs off and is retried when the network answers again).
 */
export function startUpdater() {
  if (!updatesSupported()) {
    updater.status = "unsupported";
    return;
  }
  try {
    cleanupUpdate();
  } catch {
    // Nothing left behind, or not removable yet.
  }
  setTimeout(() => refreshLoop(scheduledCheck, { every: CHECK_EVERY, failed: () => !!updater.error, label: "[updater]" }), 60_000);
}
