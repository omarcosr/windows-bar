import { expect, test } from "bun:test";
import * as bunFfi from "bun:ffi";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as core from "../src/native/shell-core";
import { ownProcess } from "./own-process";

// The shell keeps the first drawing of an icon it had not drawn yet in the process that drew it, and
// lays a copy in its icon cache, a step of rounding apart here and there, which every other process
// draws from. The bar's reads, compared with the shell's in processes of their own, run in a process
// of their own too, where no other test file drew an icon first.
const own = ownProcess(import.meta.path);

/** The shell's own icon for `path` at `size` px through IShellItemImageFactory, read by .NET as RGBA hex. */
function shellReference(path: string, size: number): string {
  const script = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }
[StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; }
public static class ShellIconReference {
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)] static extern void SHCreateItemFromParsingName(string p, IntPtr bc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory f);
  [DllImport("gdi32.dll")] static extern int GetDIBits(IntPtr dc, IntPtr h, uint s, uint n, byte[] px, byte[] bmi, uint u);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
  public static string Rgba(string path, int size) {
    IShellItemImageFactory f; SHCreateItemFromParsingName(path, IntPtr.Zero, new Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"), out f);
    IntPtr hbm; if (f.GetImage(new SIZE { cx = size, cy = size }, 4, out hbm) != 0) return "";
    var bmi = new byte[40 + 1024]; BitConverter.GetBytes(40).CopyTo(bmi, 0); BitConverter.GetBytes(size).CopyTo(bmi, 4); BitConverter.GetBytes(-size).CopyTo(bmi, 8); bmi[12] = 1; bmi[14] = 32;
    var px = new byte[size * size * 4]; var dc = GetDC(IntPtr.Zero); GetDIBits(dc, hbm, 0, (uint)size, px, bmi, 0); ReleaseDC(IntPtr.Zero, dc); DeleteObject(hbm);
    var sb = new System.Text.StringBuilder();
    for (int i = 0; i < px.Length; i += 4) sb.Append(px[i + 2].ToString("x2")).Append(px[i + 1].ToString("x2")).Append(px[i].ToString("x2")).Append(px[i + 3].ToString("x2"));
    return sb.ToString();
  }
}
'@
[ShellIconReference]::Rgba('${path.replace(/'/g, "''")}', ${size})`;
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", script], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  expect(new TextDecoder().decode(result.stderr)).toBe("");
  return new TextDecoder().decode(result.stdout).trim();
}

const shellIconPixels = (path: string, size: number) => {
  const ffi = { ...bunFfi, FfiUnsupported: class extends Error {} };
  return core.shellIcons(ffi as never, core.comHelpers(ffi as never)).shellIconPixels(path, size);
};

// 24 px: 100 % scale; 30 px: 125 %, a size between the icon's own frames.
test.if(own).each([24, 30])("an app icon at %i px is the shell's own rendering at that size", (size) => {
  const path = `${process.env.SystemRoot}\\System32\\notepad.exe`;
  const reference = shellReference(path, size);
  expect(reference.length).toBe(size * size * 8);
  const pixels = shellIconPixels(path, size);
  expect(pixels && { width: pixels.width, height: pixels.height }).toEqual({ width: size, height: size });
  expect(Buffer.from(pixels!.rgba).toString("hex")).toBe(reference);
}, 60_000);

// 20 px: a jump list's 16 px icon at 125 %.
test.if(own)("a document that no longer exists gets the icon the shell draws for its file type", () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-icon-missing-"));
  try {
    const present = join(dir, "present.json");
    writeFileSync(present, "{}");
    // Drawn first apart, as on a machine that never drew it (GitHub's runner): what follows is the cache's.
    shellReference(present, 20);
    const reference = shellReference(present, 20);
    expect(reference.length).toBe(20 * 20 * 8);
    const pixels = shellIconPixels(join(dir, "gone", "package.json"), 20);
    expect(pixels && { width: pixels.width, height: pixels.height }).toEqual({ width: 20, height: 20 });
    expect(Buffer.from(pixels!.rgba).toString("hex")).toBe(reference);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
