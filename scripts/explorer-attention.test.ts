import { expect, test } from "bun:test";
import { parse } from "../src/services/explorer-buttons";

/** The taskbar's "attention requested" text in the display language, read by .NET from Windows' own resources. */
function attentionPhrase(): string {
  const script = `
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class AttentionPhrase {
  [DllImport("shlwapi.dll", CharSet=CharSet.Unicode)] static extern int SHLoadIndirectString(string src, StringBuilder buf, int cch, IntPtr r);
  public static string Load(string s) { var sb = new StringBuilder(512); return SHLoadIndirectString(s, sb, sb.Capacity, IntPtr.Zero) == 0 ? sb.ToString() : ""; }
}
'@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[AttentionPhrase]::Load("@{$env:SystemRoot\\SystemApps\\MicrosoftWindows.Client.Core_cw5n1h2txyewy\\resources.pri?ms-resource://MicrosoftWindows.Client.Core/Taskbar/Resources/RequestingAttentionText}")`;
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", script], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  expect(new TextDecoder().decode(result.stderr)).toBe("");
  return new TextDecoder().decode(result.stdout).trim();
}

test("a flashing button's attention text is no badge, a count beside it still is", () => {
  const phrase = attentionPhrase();
  expect(phrase).not.toBe("");
  expect(parse(phrase).badge).toBeUndefined();
  expect(parse(`${phrase}, 3 Unread Notifications`).badge).toBe("3");
}, 60_000);
