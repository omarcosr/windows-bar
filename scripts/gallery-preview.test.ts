import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA, behind scripts/no-effects.ts (it mounts widgets). */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-preview-"));
  try {
    const result = Bun.spawnSync([process.execPath, "--preload", "./scripts/no-effects-preload.ts", "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    const out = new TextDecoder().decode(result.stdout);
    if (!out) throw new Error(new TextDecoder().decode(result.stderr));
    return JSON.parse(out) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

test("a gallery preview of the tray, the apps or an AI usage widget neither hosts the tray nor reads a usage source", () => {
  const reached = run<{ previews: string[]; placed: string[] }>(`
    import { mock } from "bun:test";
    import * as host from "./src/services/taskbar-host.ts";
    import * as usage from "./src/services/ai-usage.ts";
    import * as gemini from "./src/services/providers2-gemini.ts";
    const real = { host: { ...host }, usage: { ...usage }, gemini: { ...gemini } };
    // Each source only notes that it was reached: hosting the tray, credentials and requests stay untouched.
    let reached = [];
    const source = (name) => ({ acquire: () => (reached.push(name), () => {}) });
    mock.module("./src/services/taskbar-host.ts", () => ({ ...real.host, acquireTaskbarHost: () => (reached.push("tray host"), () => {}) }));
    mock.module("./src/services/ai-usage.ts", () => ({ ...real.usage, claudePoller: source("claude"), claudeModelsPoller: source("claude models"), codexPoller: source("codex"), opencodePoller: source("opencode") }));
    mock.module("./src/services/providers2-gemini.ts", () => ({ ...real.gemini, geminiPoller: source("gemini") }));
    const { registerWidget } = await import("./src/widgets/registry.ts");
    const { mountWidget } = await import("./src/widgets/host.ts");
    const widgets = [(await import("./src/widgets/builtin/tray.tsx")).default, (await import("./src/widgets/builtin/apps/index.tsx")).default, ...(await import("./src/widgets/builtin/ai/index.ts")).default];
    widgets.forEach(registerWidget);
    for (const w of widgets) mountWidget({ id: "preview:" + w.type, type: w.type, config: {} });
    mountWidget({ id: "preview:ai-limits-gemini", type: "ai-limits", config: { first: "gemini" } });
    const previews = reached;
    reached = [];
    mountWidget({ id: "tray-1", type: "tray", config: {} });
    mountWidget({ id: "ai-claude-1", type: "ai-claude", config: {} });
    console.log(JSON.stringify({ previews, placed: reached }));
    process.exit(0);`);
  expect(reached.previews).toEqual([]);
  // The same widgets placed on the bar do reach them.
  expect(reached.placed).toEqual(["tray host", "claude"]);
}, 30_000);
