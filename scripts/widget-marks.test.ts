import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** What `code` logs as JSON, run in a process of its own with a sandbox APPDATA, behind scripts/no-effects.ts (it draws widgets' marks). */
function run<T>(code: string): T {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-marks-"));
  try {
    const result = Bun.spawnSync([process.execPath, "--preload", "./scripts/no-effects-preload.ts", "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    return JSON.parse(new TextDecoder().decode(result.stdout)) as T;
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}

/** WCAG contrast of an #rrggbb colour against white. */
function againstWhite(hex: string) {
  const linear = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = hex.slice(1).match(/../g)!.map((h) => linear(parseInt(h, 16)));
  return 1.05 / (0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05);
}

test("the charging bolt and a light brand's mark stand out on a white pearl bar", () => {
  const fills = run<{ bolt: string; paddle: string }>(`
    import { config } from "./src/config.ts";
    import { Bolt } from "./src/widgets/builtin/hardware/shared.tsx";
    import { BrandIcon } from "./src/widgets/brand-icons.tsx";
    config.material = "pearl";
    const fill = (svg) => svg.props.children.props.fill;
    console.log(JSON.stringify({ bolt: fill(Bolt({ size: 12 })), paddle: fill(BrandIcon({ brand: "paddle", size: 24 })) }));
    process.exit(0);`);
  // WCAG 1.4.11: graphics that carry meaning need 3:1 against what is next to them.
  expect(againstWhite(fills.bolt)).toBeGreaterThanOrEqual(3);
  expect(againstWhite(fills.paddle)).toBeGreaterThanOrEqual(3);
}, 30_000);
