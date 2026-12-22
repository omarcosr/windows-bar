import { expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lowerStackCommit } from "./stack-commit";

const imagehlp = dlopen("imagehlp.dll", { MapFileAndCheckSumW: { args: ["ptr", "ptr", "ptr"], returns: "u32" } });

/** The checksum in the header and the one Windows computes for the file. */
function checksums(path: string) {
  const header = new Uint32Array(1);
  const computed = new Uint32Array(1);
  expect(imagehlp.symbols.MapFileAndCheckSumW(ptr(Buffer.from(`${path}\0`, "utf16le")), ptr(header), ptr(computed))).toBe(0);
  return { header: header[0], computed: computed[0] };
}

// Deep recursion on the main thread and in a Worker, then a RegExp match the DFG folds on a JIT
// thread, whose Yarr frame (~16 KB) skips the guard page of a stack committed one page at a time.
const SCRIPT = `
const deep = () => { let n = 0; const f = () => { n++; f(); }; try { f(); } catch (e) { return e.constructor.name; } };
const inWorker = await new Promise((resolve) => {
  const worker = new Worker(URL.createObjectURL(new Blob([deep.toString().replace(/^/, "postMessage((") + ")())"], { type: "text/javascript" })));
  worker.onmessage = (event) => { resolve(event.data); worker.terminate(); };
});
const match = new Function("return () => /^" + "(a?)".repeat(1000) + "b$/.test('aaab')")();
let matched = 0;
for (let i = 0; i < 30000; i++) matched += match() ? 1 : 0;
console.log(deep(), inWorker, matched);
`;

test("a Bun executable with its stack commit lowered keeps a valid checksum and runs deep recursion and JIT threads", () => {
  const dir = mkdtempSync(join(tmpdir(), "stack-commit-"));
  try {
    const exe = join(dir, "bun.exe");
    copyFileSync(process.execPath, exe);
    // tarve build writes a checksum: the patch has to leave a valid one.
    const file = readFileSync(exe);
    file.writeUInt32LE(1, file.readUInt32LE(0x3c) + 24 + 64);
    writeFileSync(exe, file);
    lowerStackCommit(exe);
    const { header, computed } = checksums(exe);
    expect(header).toBe(computed);
    writeFileSync(join(dir, "probe.js"), SCRIPT);
    const run = Bun.spawnSync([exe, join(dir, "probe.js")], { stdout: "pipe", stderr: "pipe" });
    expect({ exitCode: run.exitCode, out: run.stdout.toString().trim() }).toEqual({ exitCode: 0, out: "RangeError RangeError 30000" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
