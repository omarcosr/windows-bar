import { readdirSync, readFileSync, statSync } from "node:fs";
import { dlopen } from "./ffi";
import { defaultAppIdForProgram } from "./shell-core";
import { identityHere } from "./shell-here";
import { displayName, itemStrings, itemValues, listFiles, PKEY } from "./shell-item";

/**
 * The Win+X ("quick link") menu, read from where Explorer builds it: the shortcuts in
 * %LOCALAPPDATA%\Microsoft\Windows\WinX\GroupN. Each folder is a section, the highest-numbered on
 * top; inside one, the shortcuts run from the highest file name down. Explorer shows only shortcuts
 * carrying the WinX hash of their target and arguments, and opens them as shortcuts (so a
 * "run as administrator" flag holds).
 */

const shlwapi = dlopen("shlwapi.dll", {
  HashData: { args: ["ptr", "u32", "ptr", "u32"], returns: "i32" },
});
const powrprof = dlopen("powrprof.dll", {
  PowerDeterminePlatformRoleEx: { args: ["u32"], returns: "i32" },
});

export interface WinXEntry {
  /** The .lnk, which is what opening the entry runs. */
  path: string;
  label: string;
  target: string;
  args: string;
  appId: string;
  /** A PowerShell entry Windows Terminal stands in for: the verb Terminal opens with ("runas" for the admin one), else "". */
  terminal: string;
}

const ROOT = `${process.env.LOCALAPPDATA}\\Microsoft\\Windows\\WinX`;
const SALT = "do not prehash links.  this should only be done by the user.";

/** The hash Explorer checks: HashData over the generalized target, the arguments and its salt, lower-cased. */
function winxHash(target: string, args: string): number {
  const text = Buffer.from(`${defaultAppIdForProgram(target)}${args}${SALT}\0`.toLowerCase(), "utf16le");
  const out = new Uint32Array(1);
  shlwapi.symbols.HashData(text, text.length - 2, new Uint8Array(out.buffer), 4);
  return out[0]!;
}

/** The menu's own labels in twinui.pcshell.dll, where they differ from the shortcut's name ("&" marks the access key). */
const twinuiLabel = (id: number) => {
  const text = identityHere().indirect(`@%SystemRoot%\\system32\\twinui.pcshell.dll,-${id}`);
  return text.startsWith("@") ? "" : text.replace(/&(.)/g, "$1");
};

/** SLDF_RUNAS_USER in the shortcut's LinkFlags (MS-SHLLINK header, offset 0x14). */
function runsAsAdmin(path: string): boolean {
  try {
    const bytes = readFileSync(path);
    return bytes.length >= 24 && (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(20, true) & 0x2000) !== 0;
  } catch {
    return false;
  }
}

/** twinui.pcshell.dll string IDs of Windows' own entries, by AppUserModelID, shell: argument or program and arguments. */
const LABELS: Record<string, number> = {
  "microsoft.windows.pcsettings.appsandfeatures": 10946,
  "mblctr.exe": 10927,
  "microsoft.windows.pcsettings.power": 10913,
  "eventvwr.exe": 10914,
  "microsoft.windows.pcsettings.systemabout": 10915,
  "control.exe /name microsoft.devicemanager": 10916,
  "microsoft.windows.pcsettings.networkstatus": 10912,
  "diskmgmt.msc": 10917,
  "compmgmt.msc": 10918,
  "taskmgr.exe /0": 10921,
  "microsoft.windows.pcsettings": 10922,
  "shell:::{52205fd8-5dfb-447d-801a-d0b52f2e83e1}": 10923,
  "shell:::{2559a1f8-21d7-11d4-bdaf-00c04f60b9f0}": 10924,
  "shell:::{2559a1f3-21d7-11d4-bdaf-00c04f60b9f0}": 10925,
  "shell:::{3080f90d-d7ad-11d9-bd98-0000947b0257}": 10926,
};

function label(path: string, target: string, args: string, appId: string, terminal: string): string {
  const program = target.replace(/^.*\\/, "").toLowerCase();
  let id = LABELS[(appId || (/^shell:/i.test(args) ? args : `${program} ${args}`.trim())).toLowerCase()] ?? 0;
  if (program === "cmd.exe") id = runsAsAdmin(path) ? 10920 : 10919;
  else if (program === "powershell.exe") {
    id = terminal ? (terminal === "runas" ? 10961 : 10960) : runsAsAdmin(path) ? 10929 : 10928;
  }
  return (id && twinuiLabel(id)) || displayName(path) || path.replace(/^.*\\|\.lnk$/gi, "");
}

/** Mobility Center is listed on mobile and slate PCs only (POWER_PLATFORM_ROLE_V2). */
const mobilePc = () => [2 /* PlatformRoleMobile */, 8 /* PlatformRoleSlate */].includes(powrprof.symbols.PowerDeterminePlatformRoleEx(2));

/** Entries already read, by shortcut path, while the file's stamp (time and size) is unchanged. */
const cache = new Map<string, { stamp: string; entry: WinXEntry | null }>();

function readEntry(path: string): WinXEntry | null {
  const [target, args, appId, hash] = itemValues(path, [PKEY.linkTarget, PKEY.linkArguments, PKEY.appUserModelId, PKEY.winxHash]);
  const t = typeof target === "string" ? target : "";
  const a = typeof args === "string" ? args : "";
  if (hash !== winxHash(t, a)) return null;
  if (/\\mblctr\.exe$/i.test(t) && !mobilePc()) return null;
  const id = typeof appId === "string" ? appId : "";
  // With Windows Terminal installed, Explorer names the PowerShell entries after it and opens
  // Terminal (its default profile) instead of the shortcut, elevated for the admin one.
  const terminal =
    /\\powershell\.exe$/i.test(t) && itemStrings("shell:AppsFolder\\Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", [PKEY.displayName])[0]
      ? runsAsAdmin(path) ? "runas" : "open"
      : "";
  return { path, label: label(path, t, a, id, terminal), target: t, args: a, appId: id, terminal };
}

/** The Win+X menu's sections, top to bottom, as Explorer lists them. */
export function readWinX(): WinXEntry[][] {
  let groups: { n: number; dir: string }[] = [];
  try {
    groups = readdirSync(ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^Group\d+$/i.test(e.name))
      .map((e) => ({ n: Number(e.name.slice(5)), dir: `${ROOT}\\${e.name}` }));
  } catch {
    return [];
  }
  return groups
    .sort((a, b) => b.n - a.n)
    .map(({ dir }) =>
      listFiles(dir, "*.lnk")
        .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? 1 : a.toLowerCase() > b.toLowerCase() ? -1 : 0))
        .flatMap((file): WinXEntry[] => {
          const path = `${dir}\\${file}`;
          let stamp = "";
          try {
            const stat = statSync(path);
            stamp = `${stat.mtimeMs}|${stat.size}`;
          } catch {
            return [];
          }
          let cached = cache.get(path);
          if (cached?.stamp !== stamp) {
            cached = { stamp, entry: readEntry(path) };
            cache.set(path, cached);
          }
          return cached.entry ? [cached.entry] : [];
        }),
    )
    .filter((section) => section.length > 0);
}
