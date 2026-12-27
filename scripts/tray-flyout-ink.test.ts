import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("the hidden-icons flyout keeps white tray icons white when the full bar is painted in a light app's colour, and inks them on a light popup", () => {
  const appData = mkdtempSync(join(tmpdir(), "windowsbar-flyout-"));
  try {
    const code = `
      import { deflateSync } from "node:zlib";
      import { writeFileSync } from "node:fs";
      import { join } from "node:path";
      const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
      const crc = (b) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
      const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
      const side = 16;
      const header = Buffer.alloc(13); header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4); header[8] = 8; header[9] = 6;
      const raw = Buffer.alloc(side * (1 + side * 4), 255);
      for (let y = 0; y < side; y++) raw[y * (1 + side * 4)] = 0;
      const file = join(process.env.APPDATA, "white.png");
      writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
      const { config } = await import("./src/config.ts");
      const { barTheme } = await import("./src/menu/popup.ts");
      const { modeShown } = await import("./src/theme.ts");
      const { inkedIcon } = await import("./src/services/picture-color.ts");
      const { overflowSpec } = await import("./src/widgets/builtin/tray.tsx");
      for (let i = 0; i < 200 && !inkedIcon(file); i++) await new Promise((r) => setTimeout(r, 20));
      const icon = { key: "app", hwnd: 0, tip: "App", image: file, hidden: false, exe: "" };
      const shown = () => overflowSpec([icon], []).sections[0][0].icon.image;
      Object.assign(config, { mode: "full", material: "default" });
      modeShown.light = false;
      barTheme("light");
      const paper = shown() === file;
      // In light mode the flyout is light, whatever colour the bar is painted in.
      modeShown.light = true;
      barTheme("dark");
      const light = shown() !== file;
      modeShown.light = false;
      config.material = "pearl";
      barTheme();
      const pearl = shown() !== file;
      console.log(JSON.stringify({ paper, light, pearl }));
      process.exit(0);`;
    const result = Bun.spawnSync([process.execPath, "-e", code], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, APPDATA: appData },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
    // On the white pearl popup the same icon is drawn in ink: the check above sees the inked one.
    expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual({ paper: true, light: true, pearl: true });
  } finally {
    rmSync(appData, { recursive: true, force: true });
  }
}, 30_000);
