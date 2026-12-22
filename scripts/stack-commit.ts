// Lowers SizeOfStackCommit in a Windows executable's PE header: the stack each thread commits as it
// starts. Bun links 2 MB, charged to every thread that brings no size of its own (the GPU driver's,
// Tarve's, the OS pools'); a stack still grows as it is touched, and JSC commits its JS threads' own.
// 64 KB, not one page: a RegExp match the DFG folds on a JIT thread skips the guard page (oven-sh/bun#45094).
//   bun scripts/stack-commit.ts <exe>
import { readFileSync, writeFileSync } from "node:fs";

const STACK_COMMIT = 64 * 1024;

export function lowerStackCommit(path: string, commit = STACK_COMMIT) {
  const file = readFileSync(path);
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const pe = view.getUint32(0x3c, true);
  const optional = pe + 24;
  if (view.getUint32(pe, true) !== 0x4550 || view.getUint16(optional, true) !== 0x20b) {
    throw new Error(`${path} is not a 64-bit Windows executable`);
  }
  const field = optional + 80;
  if (view.getBigUint64(field, true) <= BigInt(commit)) return;
  view.setBigUint64(field, BigInt(commit), true);
  if (view.getUint32(optional + 64, true) !== 0) view.setUint32(optional + 64, peChecksum(file, optional + 64), true);
  writeFileSync(path, file);
}

/** The PE checksum (imagehlp's CheckSumMappedFile) of `file`, whose own field at `at` counts as zero. */
function peChecksum(file: Uint8Array, at: number) {
  let sum = 0;
  const even = file.length & ~1;
  for (let i = 0; i < even; i += 2) {
    if (i === at || i === at + 2) continue;
    sum += file[i]! | (file[i + 1]! << 8);
  }
  if (file.length & 1) sum += file[even]!;
  while (sum > 0xffff) sum = (sum % 0x10000) + Math.floor(sum / 0x10000);
  return (sum + file.length) >>> 0;
}

if (import.meta.main) {
  const path = process.argv[2];
  if (!path) throw new Error("usage: bun scripts/stack-commit.ts <exe>");
  lowerStackCommit(path);
}
