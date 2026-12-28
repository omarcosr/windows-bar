import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** A widget with a secret, registered after the config loads, as the dock's widgets are. */
const dock = (then: string) => `
  import { config, saveConfig, sealPlainSecrets } from "./src/config.ts";
  import { exitApp } from "./src/services/exit.ts";
  import { registerWidget } from "./src/widgets/registry.ts";
  registerWidget({ type: "test-secret", settings: [{ kind: "text", key: "token", label: "Token", secret: true }, { kind: "text", key: "label", label: "Label" }] });
  const live = Object.fromEntries(config.widgets.map((w) => [w.id, w.config.token]));
  console.log(JSON.stringify(live));
  ${then}
  exitApp(0);
`;

function run(appData: string, code: string): Record<string, unknown> {
  const result = Bun.spawnSync([process.execPath, "-e", code], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, APPDATA: appData },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 15_000,
  });
  expect(result.exitCode).toBe(0);
  return JSON.parse(new TextDecoder().decode(result.stdout));
}

test("widget secrets are encrypted on disk, read back plain, and one that cannot be decrypted is kept as it was", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-secrets-"));
  const file = join(appData, "windows-bar", "config.json");
  // Not DPAPI output: what a config copied from another user or PC looks like here.
  const foreign = { dpapi: Buffer.from("encrypted by someone else").toString("base64") };
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(
      file,
      JSON.stringify({
        barHeight: 48,
        widgets: [
          { id: "mine", type: "test-secret", config: { token: "plain-token-123", label: "keep me" } },
          { id: "copied", type: "test-secret", config: { token: foreign, label: "other" } },
        ],
      }),
    );

    expect(run(appData, dock("config.barHeight = 61; saveConfig();"))).toEqual({ mine: "plain-token-123", copied: "" });
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("plain-token-123");
    const saved = JSON.parse(text);
    expect(saved.barHeight).toBe(61);
    expect(saved.widgets[0].config.label).toBe("keep me");
    expect(typeof saved.widgets[0].config.token.dpapi).toBe("string");
    expect(saved.widgets[1].config.token).toEqual(foreign);

    expect(run(appData, dock(""))).toEqual({ mine: "plain-token-123", copied: "" });
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 40_000);

test("a secret saved in plain text before is encrypted once the widgets are registered, with no change made", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-secrets-"));
  const file = join(appData, "windows-bar", "config.json");
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(file, JSON.stringify({ version: 2, barHeight: 48, widgets: [{ id: "mine", type: "test-secret", config: { token: "plain-token-123", label: "keep me" } }] }));

    run(appData, dock("sealPlainSecrets();"));
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("plain-token-123");
    const saved = JSON.parse(text);
    expect(saved.barHeight).toBe(48);
    expect(saved.widgets[0].config.label).toBe("keep me");
    expect(run(appData, dock(""))).toEqual({ mine: "plain-token-123" });
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 40_000);

test("the other displays' widgets keep their secrets encrypted on disk as the main bar's do", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-secrets-"));
  const file = join(appData, "windows-bar", "config.json");
  const both = (then: string) =>
    dock(then).replace("console.log(JSON.stringify(live));", "console.log(JSON.stringify({ ...live, ...Object.fromEntries(config.secondaryWidgets.map((w) => [w.id, w.config.token])) }));");
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(
      file,
      JSON.stringify({
        version: 3,
        widgets: [{ id: "main", type: "test-secret", config: { token: "main-token-123" } }],
        secondaryWidgets: [{ id: "other", type: "test-secret", config: { token: "other-token-456", label: "keep me" } }],
      }),
    );

    // Written in plain text by hand: sealed once the widgets are registered, with no change made.
    run(appData, both("sealPlainSecrets();"));
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("main-token-123");
    expect(text).not.toContain("other-token-456");
    const sealed = saved().secondaryWidgets[0].config;
    expect(sealed.label).toBe("keep me");
    expect(typeof sealed.token.dpapi).toBe("string");
    // As an earlier version reads the file: the main bar's widgets as they were, the version it knows.
    expect(saved().version).toBe(3);
    expect(typeof saved().widgets[0].config.token.dpapi).toBe("string");

    expect(run(appData, both("config.barHeight = 61; saveConfig();"))).toEqual({ main: "main-token-123", other: "other-token-456" });
    // Not encrypted again when it did not change.
    expect(saved().secondaryWidgets[0].config.token).toEqual(sealed.token);
    expect(saved().barHeight).toBe(61);
    expect(run(appData, both(""))).toEqual({ main: "main-token-123", other: "other-token-456" });
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 60_000);

test("a secret Windows refuses to encrypt keeps the value config.json already held for it", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-secrets-"));
  const file = join(appData, "windows-bar", "config.json");
  const sealed = { dpapi: Buffer.from("sealed-token").toString("base64") };
  try {
    mkdirSync(join(appData, "windows-bar"));
    writeFileSync(
      file,
      JSON.stringify({
        widgets: [
          { id: "plain", type: "test-secret", config: { token: "plain-token-123" } },
          { id: "sealed", type: "test-secret", config: { token: sealed } },
          { id: "fresh", type: "test-secret", config: {} },
        ],
      }),
    );
    const result = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `
        import { mock } from "bun:test";
        mock.module("./src/native/dpapi.ts", () => ({
          protect: () => { throw new Error("CryptProtectData failed"); },
          unprotect: (text) => Buffer.from(text, "base64").toString(),
        }));
        const { config, saveConfig } = await import("./src/config.ts");
        const { exitApp } = await import("./src/services/exit.ts");
        const { registerWidget } = await import("./src/widgets/registry.ts");
        registerWidget({ type: "test-secret", settings: [{ kind: "text", key: "token", label: "Token", secret: true }] });
        for (const widget of config.widgets) widget.config.token = widget.id === "plain" ? "plain-token-123" : "new-token";
        saveConfig();
        exitApp(0);
        `,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, APPDATA: appData }, stdout: "pipe", stderr: "pipe", timeout: 15_000 },
    );
    expect(result.exitCode).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("new-token");
    expect(JSON.parse(text).widgets.map((w: { config: Record<string, unknown> }) => w.config.token)).toEqual(["plain-token-123", sealed, undefined]);
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 40_000);
