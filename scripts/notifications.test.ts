import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as ffi from "../src/native/ffi";
import { idsAgree, imageCandidate, notificationsCore, parseToast, parseXml, safeLaunchUri, toastList, type StoredToast } from "../src/native/notifications";
import { openReadonly } from "../src/runtime/sqlite";

const { readToastStore } = notificationsCore({ ...ffi, openReadonly });

const generic = (inner: string, attrs = "") => `<toast${attrs}><visual><binding template="ToastGeneric">${inner}</binding></visual></toast>`;

describe("toast XML", () => {
  test("entities, character references, CDATA, comments, the prolog and a BOM", () => {
    const toast = parseToast(
      `\uFEFF<?xml version="1.0" encoding="utf-8"?><!-- note --><toast launch='a=1&amp;b=2'><visual><binding template="ToastGeneric">` +
        `<text>Tom &amp; Jerry &lt;3 &#233;&#x1F600; &quot;hi&apos;</text><text><![CDATA[<b>raw</b> & more]]></text></binding></visual></toast>`,
    );
    expect(toast).toMatchObject({ title: "Tom & Jerry <3 é😀 \"hi'", body: "<b>raw</b> & more", launch: "a=1&b=2", activationType: "foreground" });
  });

  test("malformed or unexpected XML gives null, never an exception", () => {
    for (const xml of [
      "",
      "not xml",
      "<toast><visual></toast>",
      "<toast><text>a</text>",
      "<toast>&bogus;</toast>",
      "<toast>&#0;</toast>",
      "<toast>a & b</toast>",
      '<toast a="1" a="2"/>',
      '<toast a="<"/>',
      '<!DOCTYPE toast [<!ENTITY x "y">]><toast>&x;</toast>',
      "<toast/><toast/>",
      "<toast/>trailing",
      "<tile><visual/></tile>",
      "<toast><![CDATA[x</toast>",
    ])
      expect(parseToast(xml)).toBeNull();
    expect(parseXml("<a b='1'/>")).toEqual({ name: "a", attrs: Object.assign(Object.create(null), { b: "1" }), children: [] });
  });

  test("the ToastGeneric binding wins over a legacy one; legacy texts follow their ids", () => {
    const both = `<toast><visual><binding template="ToastText02"><text id="1">old</text></binding><binding template="ToastGeneric"><text>new</text><text>line</text></binding></visual></toast>`;
    expect(parseToast(both)).toMatchObject({ title: "new", body: "line" });
    const legacy = `<toast><visual><binding template="ToastText04"><text id="3">third</text><text id="1">first</text><text id="2">second</text></binding></visual></toast>`;
    expect(parseToast(legacy)).toMatchObject({ title: "first", body: "second\nthird" });
  });

  test("attribution goes last, three texts at most, adaptive groups and progress follow", () => {
    const toast = parseToast(
      generic(
        `<text placement="attribution">Via SMS</text><text>Title</text><text>One</text><text>Two</text><text>Hidden</text>` +
          `<group><subgroup><text>Left</text><image src="ms-appx:///a.png"/></subgroup><subgroup><text hint-style="caption">Right</text></subgroup></group>` +
          `<progress title="{progressTitle}" value="{progressValue}" status="Downloading..."/>` +
          `<progress value="indeterminate" status="Waiting"/><progress value="0.25" valueStringOverride="1/4 songs" status=""/>`,
      ),
      { progressTitle: "Weekly playlist", progressValue: "0.6" },
    );
    expect(toast?.title).toBe("Title");
    expect(toast?.body.split("\n")).toEqual(["One", "Two", "Left", "Right", "Weekly playlist", "Downloading... 60%", "Waiting", "1/4 songs", "Via SMS"]);
  });

  test("missing text: no binding, empty texts, only groups, unbound data", () => {
    expect(parseToast("<toast/>")).toMatchObject({ title: "", body: "", images: [] });
    expect(parseToast(generic("<text/><text>  </text>"))).toMatchObject({ title: "", body: "" });
    expect(parseToast(generic("<group><subgroup><text>Only</text><text>Group</text></subgroup></group>"))).toMatchObject({ title: "Only", body: "Group" });
    expect(parseToast(generic("<text>{missing}</text><text>{not bound} here</text>"))).toMatchObject({ title: "{not bound} here", body: "" });
  });

  test("pictures: content first, then the logo override, resolved against baseUri; launch and display time", () => {
    const toast = parseToast(
      `<toast activationType="Protocol" launch="https://example.com/x" displayTimestamp="2024-03-01T10:00:00Z"><visual baseUri="ms-appx:///Assets/">` +
        `<binding template="ToastGeneric"><image placement="appLogoOverride" src="logo.png"/><image placement="hero" src="hero.png"/><image src="C:\\pics\\inline.png"/></binding></visual></toast>`,
    );
    expect(toast).toMatchObject({
      images: ["ms-appx:///Assets/hero.png", "C:\\pics\\inline.png", "ms-appx:///Assets/logo.png"],
      launch: "https://example.com/x",
      activationType: "protocol",
      shownAt: Date.UTC(2024, 2, 1, 10),
    });
    expect(parseToast(generic("<text>x</text>", ' displayTimestamp="soon"'))?.shownAt).toBeUndefined();
  });
});

describe("launch URIs", () => {
  const registered = (scheme: string) => scheme === "ms-phone" || scheme === "search-ms" || scheme === "ms-msdt";
  test("web, mail and registered schemes open; dangerous or unregistered ones never", () => {
    for (const uri of ["https://example.com/a?b=c", "http://x", "mailto:a@b.c", "ms-phone:phonenotifications"]) expect(safeLaunchUri(uri, registered)).toBe(true);
    for (const uri of ["", "file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "search-ms:query=x&crumb=location:\\\\evil", "ms-msdt:/id", "unknown-app:go", "C:\\Windows\\notepad.exe", "\\\\server\\share", "https://a b", " https://a", "https://a\n", "relative/path"])
      expect(safeLaunchUri(uri, registered)).toBe(false);
  });
});

describe("toast pictures", () => {
  const root = (family: string) => (family === "Pkg.App_abc123" ? "C:\\Program Files\\WindowsApps\\Pkg.App_1.0.0.0_x64__abc123" : "");
  const at = (src: string, family = "Pkg.App_abc123") => imageCandidate(src, family, root, "C:\\Users\\u\\AppData\\Local");
  test("local files and package paths resolve; remote, network and escaping ones do not", () => {
    expect(at("file:///C:/Pics/My%20Photo.png")).toBe("C:\\Pics\\My Photo.png");
    expect(at("C:/Pics/a.png", "")).toBe("C:\\Pics\\a.png");
    expect(at("ms-appx:///Assets/Logo.png")).toBe("C:\\Program Files\\WindowsApps\\Pkg.App_1.0.0.0_x64__abc123\\Assets\\Logo.png");
    expect(at("ms-appx://pkg.app/Assets/Logo.png?ms-scale=200")).toBe("C:\\Program Files\\WindowsApps\\Pkg.App_1.0.0.0_x64__abc123\\Assets\\Logo.png");
    expect(at("Assets/Logo.png")).toBe("C:\\Program Files\\WindowsApps\\Pkg.App_1.0.0.0_x64__abc123\\Assets\\Logo.png");
    expect(at("ms-appdata:///local/avatars/1.jpg")).toBe("C:\\Users\\u\\AppData\\Local\\Packages\\Pkg.App_abc123\\LocalState\\avatars\\1.jpg");
    for (const src of [
      "https://example.com/a.png",
      "http://127.0.0.1/a.png",
      "data:image/png;base64,AAAA",
      "file://server/share/a.png",
      "\\\\server\\share\\a.png",
      "//server/share/a.png",
      "\\\\?\\C:\\a.png",
      "C:relative.png",
      "ms-appx:///../../Windows/a.png",
      "ms-appx:///Assets/%2e%2e/%2e%2e/%2e%2e/a.png",
      "ms-appx://other.app/a.png",
      "ms-appdata:///shared/a.png",
      "ms-appdata:///local/../../a.png",
      "ftp://x/a.png",
    ])
      expect(at(src)).toBeNull();
    expect(at("Assets/Logo.png", "")).toBeNull();
    expect(at("ms-appx:///Assets/Logo.png", "Unknown_x")).toBeNull();
  });
});

test("the database's ids agree with the listener's only when the ids current throughout are all listed", () => {
  const now = Date.now();
  const row = (id: number, expiry = 0) => ({ id, expiry }) as StoredToast;
  expect(idsAgree([row(1), row(2)], [1, 2], [row(1), row(2)], now)).toBe(true);
  // One removed and one added while the listener answered.
  expect(idsAgree([row(1), row(2)], [2], [row(2), row(3)], now)).toBe(true);
  expect(idsAgree([row(1), row(2), row(3, now - 1)], [1, 2], [row(1), row(2), row(3, now - 1)], now)).toBe(true);
  expect(idsAgree([row(1), row(2)], [7, 8], [row(1), row(2)], now)).toBe(false);
  expect(idsAgree([row(1)], [1, 9], [row(1)], now)).toBe(false);
  expect(idsAgree([], [], [], now)).toBeNull();
});

describe("the notification database", () => {
  const SCHEMA = [
    "create table NotificationHandler (RecordId integer primary key, PrimaryId text not null, HandlerType text, ParentId text)",
    "create table Notification ([Order] integer primary key, Id integer not null, HandlerId integer, Type text not null, Payload blob, ExpiryTime int64, ArrivalTime int64, PayloadType text not null)",
    "create table NotificationData (NotificationId integer, Key text not null, Value text)",
    "create table HandlerAssets (HandlerId integer, AssetKey text not null, AssetValue text)",
  ];
  const filetime = (ms: number) => BigInt(ms) * 10000n + 116444736000000000n;
  const now = Date.now();

  function synthetic(dir: string, schema = SCHEMA) {
    const path = join(dir, "wpndatabase.db");
    const db = new Database(path);
    db.run("pragma journal_mode = wal");
    for (const sql of schema) db.run(sql);
    return { path, db };
  }

  function fill(db: Database) {
    db.run("insert into NotificationHandler values (1, 'Pkg.App_abc123!App', 'app:immersive', null), (2, 'Some.Desktop.App', 'app:desktop', null), (3, 'Phone_abc!Sub', 'app:immersive', 'Phone_abc!App')");
    const add = db.prepare("insert into Notification (Id, HandlerId, Type, Payload, ExpiryTime, ArrivalTime, PayloadType) values (?, ?, ?, ?, ?, ?, ?)");
    add.run(10, 1, "toast", Buffer.from(generic("<text>Older</text>")), filetime(now + 3600_000), filetime(now - 60_000), "Xml");
    add.run(11, 2, "toast", Buffer.from(generic("<text>Newer</text>")), filetime(now + 3600_000), filetime(now - 1_000), "Xml");
    add.run(12, 3, "toast", Buffer.from(generic('<progress value="{v}" status="Sync"/>')), filetime(now + 3600_000), filetime(now - 30_000), "Xml");
    add.run(13, 1, "toast", Buffer.from(generic("<text>Expired</text>")), filetime(now - 1_000), filetime(now - 90_000), "Xml");
    add.run(14, 1, "toast", Buffer.from("<toast><broken>"), filetime(now + 3600_000), filetime(now - 2_000), "Xml");
    add.run(15, 1, "toast", Buffer.from("{}"), filetime(now + 3600_000), filetime(now - 3_000), "Json");
    add.run(16, 1, "toast", Buffer.from(generic("<text>Bad time</text>")), filetime(now + 3600_000), "yesterday", "Xml");
    add.run(17, 1, "badge", Buffer.from('<badge value="3"/>'), 0, filetime(now), "Xml");
    add.run(18, 2, "toast", Buffer.from("<toast/>"), null, filetime(now - 5_000), "Xml");
    add.finalize();
    db.run("insert into NotificationData values (12, 'v', '0.5')");
    db.run("insert into HandlerAssets values (3, 'DisplayName', 'WhatsApp'), (3, 'LaunchArgs', 'ms-phone:phonenotifications'), (3, 'IconUri', 'ms-appx:///x.png')");
  }

  const digest = (path: string) => createHash("sha1").update(readFileSync(path)).digest("hex");

  test("reads toasts read-only, leaving out rows that do not look as expected", async () => {
    const dir = mkdtempSync(join(tmpdir(), "windowsbar-wpn-"));
    const { path, db } = synthetic(dir);
    try {
      fill(db);
      const before = [digest(path), digest(`${path}-wal`)];
      const read = await readToastStore(path);
      expect([digest(path), digest(`${path}-wal`)]).toEqual(before);
      expect(read.ok).toBe(true);
      if (!read.ok) return;
      const rows = Object.fromEntries(read.rows.map((row) => [row.id, row]));
      expect(Object.keys(rows).map(Number).sort()).toEqual([10, 11, 12, 13, 14, 18]);
      expect(rows[12]).toMatchObject({ aumid: "Phone_abc!Sub", parent: "Phone_abc!App", name: "WhatsApp", launchArgs: "ms-phone:phonenotifications", data: { v: "0.5" } });
      expect(Math.abs(rows[11]!.arrival - (now - 1_000))).toBeLessThan(2);
      expect(rows[18]!.expiry).toBe(0);

      const list = toastList(read.rows, now, (row, app) => row.name || app, () => undefined);
      expect(list.items.map((item) => [item.id, item.title, item.body])).toEqual([
        [11, "Newer", ""],
        [18, "", ""],
        [12, "Sync 50%", ""],
        [10, "Older", ""],
      ]);
      expect(list.items.find((item) => item.id === 12)).toMatchObject({ app: "WhatsApp", icon: "shell:AppsFolder\\Phone_abc!App" });
      expect(new Map(list.targets).get(12)).toEqual({ app: "Phone_abc!App", protocol: "", launchArgs: "ms-phone:phonenotifications" });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unexpected schema, a missing file or a lock reads as not ok", async () => {
    const dir = mkdtempSync(join(tmpdir(), "windowsbar-wpn-"));
    try {
      expect(await readToastStore(join(dir, "none.db"))).toEqual({ ok: false, reason: "missing" });
      const { path, db } = synthetic(dir, [SCHEMA[0]!, "create table Notification (Id integer, Type text)", SCHEMA[2]!, SCHEMA[3]!]);
      db.close();
      expect(await readToastStore(path)).toEqual({ ok: false, reason: "unexpected" });
      const junk = join(dir, "junk.db");
      writeFileSync(junk, "this is not a database file at all, just text padding it out".repeat(20));
      expect(await readToastStore(junk)).toEqual({ ok: false, reason: "unexpected" });
      const lockedPath = join(dir, "locked.db");
      const locked = new Database(lockedPath);
      for (const sql of SCHEMA) locked.run(sql);
      locked.run("begin exclusive");
      locked.run("insert into NotificationHandler values (1, 'x', null, null)");
      const started = performance.now();
      expect(await readToastStore(lockedPath)).toEqual({ ok: false, reason: "locked" });
      expect(performance.now() - started).toBeLessThan(1_000);
      locked.run("rollback");
      locked.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The registry keys Windows makes for the test sender once it shows a toast: removed after the live test. */
const TEST_SENDER_KEYS = [
  "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\WindowsBar.NotificationsTest",
  "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications\\Backup\\WindowsBar.NotificationsTest",
];

/**
 * Against this PC's real notifications (WINDOWSBAR_LIVE_NOTIFICATIONS=1): reads them, measuring the
 * longest hold of the JS thread during the first acquire, then shows a toast of its own (a test
 * AppUserModelID, straight to Action Center), dismisses only that sender's toasts and removes the
 * registry keys Windows made for it. Prints counts and timings, never notification text.
 */
test.skipIf(!process.env.WINDOWSBAR_LIVE_NOTIFICATIONS)(
  "live: reads the notifications and dismisses a toast of its own",
  () => {
    const script = `
      // The service's own hold of the JS thread: acquire()'s synchronous part, and each worker reply up to
      // the next turn (its promise chain, the snapshot and the store update). An event-loop gap monitor
      // cannot tell: idle, this test process alone shows 15-40 ms gaps (collection, other listeners).
      const chains = [];
      const RealWorker = globalThis.Worker;
      globalThis.Worker = class extends RealWorker {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", () => { const start = performance.now(); setImmediate(() => chains.push(performance.now() - start)); });
        }
      };
      const { startShellEvents } = await import("./src/native/shell-events.ts");
      const { notifications, notificationsPoller, dismissNotification } = await import("./src/services/notifications.ts");
      const TEST = "WindowsBar.NotificationsTest";
      const until = async (ok, ms) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); return ok(); };
      const mine = () => notifications.items.filter((item) => item.aumid === TEST);
      startShellEvents(() => {});
      await new Promise((r) => setTimeout(r, 1500));
      let t = performance.now();
      const release = notificationsPoller.acquire();
      const acquireMs = performance.now() - t;
      await until(() => notifications.status !== "loading", 15000);
      const listedMs = Math.round(performance.now() - t);
      // Replies still landing after the list (programs' icons, the id check the first read started,
      // about 90 ms per toast, and the read after the writes it makes) count too; the toast below waits for them.
      await new Promise((r) => setTimeout(r, Math.max(3000, 150 * notifications.count)));
      const longest = Math.max(acquireMs, ...chains);
      const read = { status: notifications.status, count: notifications.count, ms: listedMs, replies: chains.length, longestBlockMs: +longest.toFixed(2), withImage: notifications.items.filter((i) => i.image).length, withIcon: notifications.items.filter((i) => i.icon).length };
      const othersBefore = notifications.items.filter((item) => item.aumid !== TEST).map((item) => item.id);
      const show = Bun.spawnSync(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ${JSON.stringify(
        [
          "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
          "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
          "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
          `$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>WindowsBar test &amp; title</text><text><![CDATA[Body <b>]]></text><image placement="appLogoOverride" src="${new URL("../assets/icon.png", import.meta.url).href}"/></binding></visual></toast>')`,
          "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
          "$toast.SuppressPopup = $true",
          "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('WindowsBar.NotificationsTest').Show($toast)",
        ].join("; "),
      )}]);
      t = performance.now();
      const appeared = await until(() => mine().some((item) => item.title === "WindowsBar test & title"), 10000);
      const created = mine().find((item) => item.title === "WindowsBar test & title");
      const arrivedMs = Math.round(performance.now() - t);
      let dismissed = 0;
      t = performance.now();
      for (const item of mine()) if (await dismissNotification(item.id)) dismissed++;
      const dismissMs = Math.round(performance.now() - t);
      const gone = await until(() => mine().length === 0, 10000);
      await new Promise((r) => setTimeout(r, 1500));
      const othersAfter = notifications.items.filter((item) => item.aumid !== TEST).map((item) => item.id);
      release();
      console.log(JSON.stringify({
        read, shown: show.exitCode, appeared, arrivedMs, body: created?.body, image: !!created?.image, dismissed, dismissMs, gone, stillGone: mine().length === 0 || notifications.status === "off",
        othersKept: othersBefore.every((id) => othersAfter.includes(id)), status: notifications.status,
      }));
      process.exit(0);`;
    let out: Record<string, any>;
    try {
      const result = Bun.spawnSync([process.execPath, "-e", script], { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "pipe", stderr: "pipe", timeout: 60_000 });
      out = JSON.parse(new TextDecoder().decode(result.stdout).trim().split("\n").pop()!);
    } finally {
      const keys = TEST_SENDER_KEYS.map((key) => `'${key}'`).join(",");
      Bun.spawnSync(["powershell", "-NoProfile", "-Command", `foreach ($k in @(${keys})) { if (Test-Path -LiteralPath $k) { Remove-Item -LiteralPath $k -Recurse } }`]);
    }
    console.log("live:", JSON.stringify({ ...out, body: undefined }));
    const left = Bun.spawnSync(["powershell", "-NoProfile", "-Command", TEST_SENDER_KEYS.map((key) => `Test-Path -LiteralPath '${key}'`).join("; ")]);
    expect(new TextDecoder().decode(left.stdout).trim().split(/\s+/)).toEqual(["False", "False"]);
    expect(out.read.status).toBe("ok");
    expect(out.read.longestBlockMs).toBeLessThan(4);
    expect(out).toMatchObject({ shown: 0, appeared: true, body: "Body <b>", image: true, gone: true, stillGone: true, othersKept: true });
    expect(out.dismissed).toBeGreaterThan(0);
  },
  90_000,
);
