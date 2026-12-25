import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// A zone with no daylight saving: a local time is UTC + 9 h all year.
const ZONE = "Asia/Tokyo";
const ZONE_MS = 9 * 3600_000;

/** Runs code as a dock process would, with its own data folder; errors.log is read once it has exited. */
function run(code: string, prepare?: (dir: string) => void) {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-errors-"));
  const dir = join(appData, "windows-bar");
  try {
    prepare?.(dir);
    const result = Bun.spawnSync([process.execPath, "-e", `import "./src/services/error-log.ts";\nimport { exitApp } from "./src/services/exit.ts";\n${code}\nexitApp(0);`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData, TZ: ZONE },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 20_000,
    });
    const read = (name: string) => (existsSync(join(dir, name)) && statSync(join(dir, name)).isFile() ? readFileSync(join(dir, name), "utf8") : "");
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString(), log: read("errors.log"), previous: read("errors.log.1") };
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("console.error lands in errors.log with local time and stack, credentials masked", () => {
  const started = Date.now();
  const { exitCode, log } = run(`
    import { maskSecrets } from "./src/services/error-log.ts";
    maskSecrets(() => ["https://cal.example/feeds/plainpathsecret/basic.ics\\nhttps://cal.example/feeds/otherpathsecret/basic.ics", 42]);
    console.error("[fetch]", new Error("GET https://api.example/v1?api_key=KEYVALUE1&page=2 failed"));
    console.error("[headers]", { headers: { Authorization: "Bearer TOKENVALUE2", "X-Shopify-Access-Token": "shpat_TOKENVALUE3" }, apiKey: "KEYVALUE4", region: "eu" });
    console.error("[url]", "https://someone:PASSVALUE5@host.example/path");
    console.error("[calendar] could not read https://cal.example/feeds/otherpathsecret/basic.ics");
    // In pieces: whole, these made-up keys look leaked to GitHub, which may refuse the push.
    console.error("[key] rejected " + ["sk", "live", "51HxQabcdEFGH1234567890zz"].join("_"));
    console.error("[body]", '{"error":"bad","refresh_token":"TOKENVALUE6"}');
    console.error("[named]", { key: "AIzaSyKEYVALUE7xQ2mL7vT0pR3sW8nE1cJ6hD5g", appid: "9f2c4e6a8b0d1f3e5a7c9b1d3f5e7a90", password: 735196, sessionId: "SESSIONVALUE8", auth: "admin:PASSVALUE9", tokenExpiry: "TOKENVALUE10" });
    console.error("[bare] " + ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_") + " " + ["xoxb", "123456789012", "1234567890123", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-"));
    console.error("[ids]", { clsid: "{0AC0837C-BBF8-452A-850D-79D08E667CA7}", folder: "a3f2c1d4-5b6e-4f70-8a9b-0c1d2e3f4a5b", aumid: "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", appId: "Microsoft.WindowsCalculator_8wekyb3d8bbwe", key: "Delete", usage: { input_tokens: 1234 }, sessionId: 5 });
  `);
  expect(exitCode).toBe(0);
  const credentials = ["KEYVALUE1", "TOKENVALUE2", "TOKENVALUE3", "KEYVALUE4", "PASSVALUE5", "otherpathsecret", "plainpathsecret", "sk_live_51HxQ", "TOKENVALUE6"];
  credentials.push("KEYVALUE7", "9f2c4e6a8b0d", "735196", "SESSIONVALUE8", "PASSVALUE9", "TOKENVALUE10", "ghp_a1B2", "AbCdEfGhIj");
  for (const secret of credentials) expect(log).not.toContain(secret);
  const diagnostic = ["page=2", "region", "{0AC0837C-BBF8-452A-850D-79D08E667CA7}", "a3f2c1d4-5b6e-4f70-8a9b-0c1d2e3f4a5b", "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App"];
  diagnostic.push("Microsoft.WindowsCalculator_8wekyb3d8bbwe", "key: 'Delete'", "input_tokens: 1234", "sessionId: 5");
  for (const value of diagnostic) expect(log).toContain(value);

  const first = log.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\.\d{3} \[fetch\] Error: GET /m);
  expect(first).not.toBeNull();
  const [y, mo, d, h, mi, s] = first!.slice(1).map(Number) as [number, number, number, number, number, number];
  expect(Math.abs(Date.UTC(y, mo - 1, d, h, mi, s) - ZONE_MS - started)).toBeLessThan(60_000);
  expect(log).toMatch(/\[fetch\] Error: GET [^\n]*\n\s+at /);
});

test("an error while the app loads is written and the process still ends with exit 1", () => {
  const lib = mkdtempSync(join(tmpdir(), "windowsbar-loading-"));
  try {
    const broken = join(lib, "broken.ts");
    // A process kept alive would show it here and end.
    writeFileSync(broken, `setTimeout(() => { console.log("still running"); process.exit(3); }, 300);\nthrow new Error("broken while loading");\n`);
    const { exitCode, stdout, log } = run(`import ${JSON.stringify(pathToFileURL(broken).href)};\nconsole.log("ran past");`);
    expect(exitCode).toBe(1);
    expect(stdout).toBe("");
    expect(log).toMatch(/\[uncaughtException\] Error: broken while loading\n\s+at /);
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
});

test("once the app has loaded, an uncaught error is written and the process keeps running", () => {
  const { exitCode, stdout, log } = run(`
    import { appLoaded } from "./src/services/error-log.ts";
    appLoaded();
    setTimeout(() => { throw new Error("thrown after start"); });
    Promise.reject(new Error("rejected after start"));
    await Bun.sleep(200);
    console.log("still running");
  `);
  expect(exitCode).toBe(0);
  expect(stdout.trim()).toBe("still running");
  expect(log).toMatch(/\[uncaughtException\] Error: thrown after start\n\s+at /);
  expect(log).toMatch(/\[unhandledRejection\] Error: rejected after start\n\s+at /);
});

test("a repeated error is written once with its count, after the burst and not on each call", () => {
  const { exitCode, stdout, log } = run(`
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (let i = 0; i < 500; i++) console.error("[poll]", new Error("same failure"));
    console.log(existsSync(join(process.env.APPDATA, "windows-bar", "errors.log")));
  `);
  expect(exitCode).toBe(0);
  expect(stdout.trim()).toBe("false");
  expect(log.match(/\[poll\] Error: same failure/g)).toHaveLength(2);
  expect(log).toMatch(/came 499 more time\(s\), [^\n]*: \[poll\] Error: same failure/);
});

test("past 30 new errors in a minute the rest are counted, not written", () => {
  const { exitCode, log } = run(`for (let i = 0; i < 100; i++) console.error("[flood] error number", i);`);
  expect(exitCode).toBe(0);
  expect(log.match(/\[flood\] error number/g)).toHaveLength(30);
  expect(log).toContain("70 more error(s) not written");
});

test("errors.log past its size moves to errors.log.1", () => {
  const old = "old line\n".repeat(64 * 1024);
  const { exitCode, log, previous } = run(`console.error("[after] fresh entry");`, (dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "errors.log"), old);
  });
  expect(exitCode).toBe(0);
  expect(previous).toBe(old);
  expect(log).toMatch(/^\S+ \S+ \[after\] fresh entry\n$/);
});

test("a log that cannot be written leaves console.error working, reported once", () => {
  const { exitCode, stdout, stderr } = run(
    `
    for (let i = 0; i < 50; i++) console.error("[cannot write]", i);
    await Bun.sleep(1500);
    console.error("[still]", "works");
    console.log("returned");
  `,
    // A folder where the file should be: every write fails.
    (dir) => mkdirSync(join(dir, "errors.log"), { recursive: true }),
  );
  expect(exitCode).toBe(0);
  expect(stdout.trim()).toBe("returned");
  expect(stderr).toContain("[still] works");
  expect(stderr.match(/\[errors\.log\]/g)).toHaveLength(1);
});
