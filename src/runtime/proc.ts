import { spawn } from "node:child_process";
import { launchEnv } from "./bar";

/** Starts a hidden process without keeping the dock alive. */
export function run(args: readonly string[]): void {
  if (!args.length) throw new Error("Missing executable");
  const child = spawn(args[0]!, args.slice(1), { windowsHide: true, detached: true, stdio: "ignore", env: launchEnv() });
  child.on("error", (error) => console.error("[process]", error));
  child.unref();
}

/** How to start this program again: the built exe, or bun with the script it runs (development). */
export function ownCommand(): string[] {
  const exe = process.execPath;
  return /\\bun(\.exe)?$/i.test(exe) && process.argv[1] ? [exe, process.argv[1]] : [exe];
}

/** Runs a console program with no console window and returns its stdout. */
export async function output(args: readonly string[]): Promise<{ code: number; stdout: string }> {
    if (!args.length) throw new Error("Missing executable");
    const child = spawn(args[0]!, args.slice(1), { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], env: launchEnv() });
    const chunks: Uint8Array[] = [];
    child.stdout!.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    const code = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (exit) => resolve(exit ?? -1));
    });
    return { code, stdout: Buffer.concat(chunks).toString("utf8") };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** FNV-1a 64-bit, independent of runtime-specific hash functions. */
export function hash(bytes: Uint8Array): bigint {
  let value = 0xcbf29ce484222325n;
  for (const byte of bytes) value = ((value ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return value;
}
