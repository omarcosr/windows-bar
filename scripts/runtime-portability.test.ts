import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { dlopen, pointerNumber } from "../src/native/ffi";
import { openReadonly } from "../src/runtime/sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { probeTypedArrays } from "./ffi-typed-arrays-probe.ts";

test("Win32 sign-extended handles stay exact without allowing unsafe addresses", () => {
  expect(pointerNumber(0xffffffffe1014366n)).toBe(-520010906);
  expect(pointerNumber(0n)).toBeNull();
  expect(pointerNumber(0x123456789abn)).toBe(0x123456789ab);
  expect(() => pointerNumber(0x20000000000001n)).toThrow(RangeError);
});

test("GetDC handles survive a native roundtrip", () => {
  const { symbols } = dlopen("user32.dll", {
    GetDC: { args: ["ptr"], returns: "ptr" },
    ReleaseDC: { args: ["ptr", "ptr"], returns: "i32" },
  });
  for (let i = 0; i < 100; i++) {
    const dc = symbols.GetDC(null);
    expect(dc).not.toBeNull();
    expect(symbols.ReleaseDC(null, dc)).toBe(1);
  }
});

test("exit cleanup uses process events and leaves pack confirmation to Tarve", () => {
  const result = Bun.spawnSync([process.execPath, "-e", `
    import { exitApp, onExit } from './src/services/exit.ts';
    let calls = 0;
    const remove = onExit(() => { throw new Error('removed handler ran'); });
    remove();
    onExit(() => { calls++; });
    Object.defineProperty(globalThis, Symbol.for('tarve.packHost'), {
      get() { throw new Error('application must not inspect pack host'); }
    });
    process.once('exit', code => console.log(JSON.stringify({ code, calls })));
    exitApp(7);
  `], { cwd: fileURLToPath(new URL("..", import.meta.url)), stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(7);
  expect(new TextDecoder().decode(result.stderr)).toBe("");
  expect(JSON.parse(new TextDecoder().decode(result.stdout))).toEqual({ code: 7, calls: 1 });
});

test("FFI typed arrays alias native output buffers", () => {
  expect(probeTypedArrays().result).toBe("PASS");
});

test("openReadonly reads an existing SQLite database and refuses writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "windows-bar-sqlite-"));
  try {
    const path = join(dir, "badges.db");
    const writer = new Database(path);
    writer.run("CREATE TABLE badge (id INTEGER, app TEXT)");
    writer.run("INSERT INTO badge VALUES (1, 'mail'), (2, 'chat')");
    writer.close();
    const db = await openReadonly(path);
    try {
      expect(db.all<{ id: number; app: string }>("SELECT id, app FROM badge ORDER BY id")).toEqual([{ id: 1, app: "mail" }, { id: 2, app: "chat" }]);
      expect(() => db.all("INSERT INTO badge VALUES (3, 'news')")).toThrow();
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


