import { store } from "@tarve/core";
import { t } from "../i18n";
import { openUri } from "../native/desktop";
import * as ffi from "../native/ffi";
import { answer, notificationsCore, safeLaunchUri, type Reply, type Request, type ToastItem, type ToastList, type ToastTarget } from "../native/notifications";
import * as coreSource from "../native/notifications.ts" with { type: "text" };
import { notificationConsent } from "../native/privacy";
import { acquireWatch, onWatchChange } from "../native/shell-events";
import { openReadonly } from "../runtime/sqlite";
import { openPlayer } from "./media";
import { dockCovered, onDockCoveredChange } from "./poller";
import { programs } from "./shell-worker";

/**
 * Windows' notifications as Action Center holds them, for the Home panel and a count: read from the
 * notification database (native/notifications.ts) while notificationsPoller is held or primed (a
 * tile on the bar opens Home) and again whenever Windows writes its folder (the "notifications"
 * folder watch), nothing polled; dismissed and cleared through the notification listener. The store
 * lists them only while held; the last list read stays in memory while primed, so the next hold
 * shows it from its first frame, and goes once the leave to read them changes or nothing primes or
 * holds. Their text is private: it is never logged or written.
 *
 * The native side runs in a Worker of its own (started on the first hold): the listener's calls, the
 * database read and the name lookups take 3–100 ms each, and the panel animates open while they run.
 * As in shell-worker.ts, the worker is made of source text (a trimmed Bun executable cannot start one
 * from a module file of the app): notifications.ts as the build embeds it, given bun:ffi and bun:sqlite.
 */

export type NotificationsStatus = "off" | "loading" | "ok" | "denied" | "unavailable";

export interface NotificationItem extends Omit<ToastItem, "icon"> {
  /** The sending app, for iconFor(icon, size). */
  icon?: string;
}

/** `status`: "off" while no one holds notificationsPoller, "denied" without the user's leave to read notifications. Items newest first. */
export const notifications = store({
  status: "off" as NotificationsStatus,
  items: [] as NotificationItem[],
  count: 0,
});

// ---------- The worker ----------

const blobUrl = (text: string, type: string) => URL.createObjectURL(new Blob([text], { type }));

/** The core on the dock's thread: where the worker could not start or stopped, and for the registry check before a launch. */
let hereCore: ReturnType<typeof notificationsCore> | undefined;
const here = () => (hereCore ??= notificationsCore({ ...ffi, openReadonly }));

const waiting = new Map<number, { request: Request; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
let nextSeq = 1;
let worker: Worker | null | undefined;

function startWorker(): Worker | null {
  try {
    const source = [
      `import * as bunFfi from "bun:ffi";`,
      `import { Database } from "bun:sqlite";`,
      `import * as core from ${JSON.stringify(blobUrl((coreSource as unknown as { default: string }).default, "application/typescript"))};`,
      `const openReadonly = async (path) => { const db = new Database(path, { readonly: true }); return { all: (sql) => db.query(sql).all(), close: () => db.close() }; };`,
      `core.serve({ ...bunFfi, openReadonly });`,
    ].join("\n");
    const started = new Worker(blobUrl(source, "text/javascript"));
    // The dock's exit does not wait for it: the worker ends with the process.
    started.unref();
    started.onmessage = (event: MessageEvent<Reply>) => {
      const asked = waiting.get(event.data.seq);
      if (!asked) return;
      waiting.delete(event.data.seq);
      if (event.data.error !== undefined) asked.reject(new Error(event.data.error));
      else asked.resolve(event.data.value);
    };
    started.onerror = (event) => workerFailed(event.message);
    return started;
  } catch (error) {
    console.error("[notifications] worker not started; reading on the dock's thread", error);
    return null;
  }
}

/** The worker died: what it still owed, and everything after, runs on the dock's thread. */
function workerFailed(error: unknown) {
  console.error("[notifications] worker stopped; reading on the dock's thread", error);
  worker?.terminate();
  worker = null;
  const owed = [...waiting.values()];
  waiting.clear();
  for (const { request, resolve, reject } of owed) answer(here(), request).then(resolve, reject);
}

type Ask = { op: "list" | "checkIds" | "clear" } | { op: "remove"; id: number };

function ask(job: Ask): Promise<unknown> {
  if (worker === undefined) worker = startWorker();
  const request = { ...job, seq: nextSeq++ } as Request;
  if (!worker) return answer(here(), request);
  return new Promise((resolve, reject) => {
    waiting.set(request.seq, { request, resolve, reject });
    worker!.postMessage(request);
  });
}

// ---------- The list ----------

interface Snapshot {
  status: NotificationsStatus;
  items?: NotificationItem[];
  targets?: Map<number, ToastTarget>;
}

/** Windows writes the database a few times per toast. */
const SETTLE_MS = 200;

const targets = new Map<number, ToastTarget>();
let users = 0;
/** The bar's tiles that open Home (prime): while one is there, the list is followed though no one holds it. */
let primes = 0;
/** Moves on the first acquire and the last release: each hold checks the ids once (idsMatch). */
let session = 0;
/** The last list read, in memory only: what the next hold shows until its own read comes. */
let last: Snapshot = { status: "loading" };
/** Windows' writes followed (and read): while held or primed. */
let following = false;
let unfollow: (() => void)[] = [];
/** The leave to read notifications (notificationConsent) when last seen. */
let consentSeen = "";
/** Moves when what was read before may no longer be shown (the leave changed, or the list was let go): a read begun before lands nowhere. */
let generation = 0;
let reading = false;
let again = false;
/** A change came while the dock was covered: read when it is seen again. */
let deferred = false;
/** Toasts removed here: a read begun before one is made again. */
let removals = 0;
let shown = "";

/** The program behind an unpackaged sender's ID ("{folder}\\app.exe"), as media.ts's playerPath finds it: from shell-worker, off this thread. */
async function programIcon(app: string): Promise<string> {
  return programs.wait(app.replace(/^.*\\/, ""));
}

/** The worker's list as the store holds it: a title for toasts without text, programs' icons. */
async function snapshot(list: ToastList): Promise<Snapshot> {
  if (list.status !== "ok") return { status: list.status };
  const targetOf = new Map(list.targets);
  const items = await Promise.all(
    list.items.map(async ({ icon, ...item }): Promise<NotificationItem> => {
      const path = icon || (await programIcon(targetOf.get(item.id)?.app ?? item.aumid));
      return { ...item, title: item.title || t("services.notifications.newNotification"), ...(path ? { icon: path } : {}) };
    }),
  );
  return { status: "ok", items, targets: targetOf };
}

function apply(next: Snapshot) {
  const items = next.items ?? [];
  targets.clear();
  for (const [id, target] of next.targets ?? []) targets.set(id, target);
  const signature = JSON.stringify(items);
  if (signature !== shown) {
    shown = signature;
    notifications.items = items;
  }
  if (notifications.count !== items.length) notifications.count = items.length;
  if (notifications.status !== next.status) notifications.status = next.status;
}

let mismatched = false;
let idCheck: Promise<boolean> | null = null;
/** The hold whose first read started the id check. */
let checkedIn = 0;

/**
 * Whether the database's ids are the listener's (idsAgree), checked once per run before anything is
 * removed by id. A mismatch means the database is not laid out as expected (unavailable from then
 * on); a check that failed or had nothing to compare is made again at the next hold or removal, never
 * on a database change: while the service builds the listener's list (slow, see toastIds) it writes
 * the database folder many times a second, and that would start it again.
 */
function idsMatch(): Promise<boolean> {
  idCheck ??= (ask({ op: "checkIds" }) as Promise<boolean | null>)
    .catch(() => null)
    .then((match) => {
      if (match === null) idCheck = null;
      else if (!match) {
        mismatched = true;
        console.error("[notifications] the notification database's ids are not the listener's: notifications unavailable");
        void refresh();
      }
      return match === true;
    });
  return idCheck;
}

async function read(): Promise<Snapshot> {
  if (mismatched) return { status: "unavailable" };
  const list = (await ask({ op: "list" })) as ToastList;
  if (list.status === "ok" && users && checkedIn !== session) {
    checkedIn = session;
    void idsMatch();
  }
  return snapshot(list);
}

/** A read's list: kept, and in the store while held. */
function keep(next: Snapshot) {
  last = next;
  if (users) apply(next);
}

/** Reads the toasts again; one read at a time, a change during it reads once more after it. */
async function refresh() {
  if (!following) return;
  if (dockCovered()) {
    deferred = true;
    return;
  }
  if (reading) {
    again = true;
    return;
  }
  reading = true;
  const seen = removals;
  const mine = generation;
  try {
    const next = await read();
    if (mine !== generation) again = following;
    else if (removals !== seen) again = true;
    else keep(next);
  } catch (error) {
    if (mine === generation) keep({ status: "unavailable" });
    console.error("[notifications]", error);
  } finally {
    reading = false;
    if (again) {
      again = false;
      void refresh();
    }
  }
}

/** The leave to read notifications changed (Settings, Privacy, Notifications): nothing read before is shown again until a read under the new one. */
function consentChanged() {
  const now = notificationConsent();
  if (now === consentSeen) return;
  consentSeen = now;
  generation++;
  // Refused by the user or for the whole PC: what the listener answers then, at once.
  keep({ status: now.split("|").includes("Deny") ? "denied" : "loading" });
  void refresh();
}

function follow() {
  if (following) return;
  following = true;
  consentSeen = notificationConsent();
  unfollow = [
    onWatchChange(["notifications"], () => void refresh(), SETTLE_MS),
    // The leave lives in the consent store (HKCU's and HKLM's userNotificationListener): its registry change notification, at once.
    acquireWatch("consentStore"),
    acquireWatch("consentStoreMachine"),
    onWatchChange(["consentStore", "consentStoreMachine"], consentChanged, 0),
    onDockCoveredChange(() => {
      if (!deferred || dockCovered()) return;
      deferred = false;
      void refresh();
    }),
  ];
}

/** Neither held nor primed: the watches, the reads under way and the kept list (its text) go, and the worker once idle. */
function letGo() {
  following = false;
  generation++;
  for (const off of unfollow.splice(0)) off();
  deferred = again = false;
  last = { status: "loading" };
  if (worker && !waiting.size) {
    worker.terminate();
    worker = undefined;
  }
}

function start() {
  session++;
  follow();
  // The list read last, from the panel's first frame; the read below corrects it.
  apply(last);
  void refresh();
}

function stop() {
  session++;
  apply({ status: "off" });
  if (!primes) letGo();
}

/** Reads the notifications while held (the Home panel open, a count shown); returns the release function. */
export const notificationsPoller = {
  acquire(): () => void {
    if (users++ === 0) start();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--users === 0) stop();
    };
  },
  /** While a tile on the bar opens Home: read now and followed from then on, held or not, so the first hold shows them at once. Returns the release function. */
  prime(): () => void {
    if (primes++ === 0 && !following) {
      follow();
      void refresh();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--primes === 0 && !users) letGo();
    };
  },
};

/** Toasts gone from Action Center by this side: out of the kept list with their targets, and out of the store while held. */
function forget(ids: readonly number[] | null) {
  removals++;
  const items = ids ? (last.items ?? []).filter((item) => !ids.includes(item.id)) : [];
  const kept = new Map(ids ? last.targets : []);
  for (const id of ids ?? []) kept.delete(id);
  last = { ...last, items, targets: kept };
  if (users) apply(last);
}

/** Removes a listed toast from Action Center, as its close button does. */
export async function dismissNotification(id: number): Promise<boolean> {
  if (!targets.has(id) || !(await idsMatch()) || !targets.has(id)) return false;
  if (!(await ask({ op: "remove", id }).catch(() => false))) return false;
  forget([id]);
  return true;
}

/** Removes every toast from Action Center, as its "Clear all" does. */
export async function clearNotifications(): Promise<boolean> {
  if (notifications.status !== "ok" || !(await ask({ op: "clear" }).catch(() => false))) return false;
  forget(null);
  return true;
}

const openSafely = async (uri: string) => safeLaunchUri(uri, here().isUrlProtocol) && (await openUri(uri));

/**
 * Opens what a listed toast came from, then dismisses it: the toast's own URI when it asks for
 * protocol activation (only a safe scheme, see safeLaunchUri), else a secondary sender's launch URI,
 * else its app brought forward or started by AppUserModelID. Arguments for the app's own activation
 * handler are not passed: only Windows can raise that activation.
 */
export async function openNotification(id: number): Promise<boolean> {
  const target = targets.get(id);
  if (!target) return false;
  if (!(await openSafely(target.protocol)) && !(await openSafely(target.launchArgs))) openPlayer(target.app);
  await dismissNotification(id);
  return true;
}
