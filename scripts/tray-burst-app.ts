// An app of its own process for scripts/tray-modify-refused.test.ts: for each GUID icon it sends a
// burst of NIM_MODIFY to the test's tray at once, as Windows Security may when a tray starts, then
// answers the TaskbarCreated the tray sends it. One that re-adds adds its icon again whenever a
// modify fails (NIM_ADD, NIM_SETVERSION); one that never does ignores failures and TaskbarCreated.
// Prints its window, waits for "go", then prints every icon's answers as JSON. Arguments: the
// tray's window class, the number of runs.
import { randomUUID } from "node:crypto";
import { messageWindow } from "@tarve/core";
import { dlopen, pointerNumber, ptr } from "../src/native/ffi";

const [trayClass, runs] = process.argv.slice(2);
const U = dlopen("user32.dll", {
  FindWindowW: { args: ["ptr", "ptr"], returns: "ptr" },
  SendMessageTimeoutW: { args: ["ptr", "u32", "u64", "ptr", "u32", "u32", "ptr"], returns: "i64" },
}).symbols;
const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
const tray = U.FindWindowW(wide(trayClass!), null);

let wake: (() => void) | null = null;
let nudges = 0;
const window = messageWindow({
  messages: ["TaskbarCreated"],
  onMessage: (event) => {
    if (event.type !== "message") return;
    nudges++;
    wake?.();
  },
});
const hwnd = Number(window.hwnd);

const NIM_ADD = 0;
const NIM_MODIFY = 1;
const NIM_SETVERSION = 4;
const NIF_MESSAGE = 0x1;
const NIF_TIP = 0x4;
const NIF_GUID = 0x20;

/** Shell_NotifyIcon as shell32 sends it (SHELLTRAYDATA, 0x5cc bytes): the tray's answer. */
function notifyIcon(message: number, guid: string, flags: number) {
  const bytes = new Uint8Array(0x5cc);
  const v = new DataView(bytes.buffer);
  v.setUint32(0, 0x34753423, true);
  v.setUint32(4, message, true);
  v.setUint32(8, 956, true);
  v.setUint32(12, hwnd, true);
  v.setUint32(16, 1, true);
  v.setUint32(20, flags | NIF_GUID, true);
  v.setUint32(24, 0x8001, true);
  v.setUint32(8 + 800, message === NIM_SETVERSION ? 4 : 0, true);
  bytes.set(Buffer.from(guid.replace(/-/g, ""), "hex"), 8 + 936);
  // Data1..Data3 are little-endian in a GUID.
  bytes.subarray(8 + 936, 8 + 940).reverse();
  bytes.subarray(8 + 940, 8 + 942).reverse();
  bytes.subarray(8 + 942, 8 + 944).reverse();
  const cds = new BigUint64Array([1n, BigInt(bytes.length), BigInt(pointerNumber(ptr(bytes))!)]);
  const result = new BigInt64Array(1);
  U.SendMessageTimeoutW(tray, 0x4a, BigInt(hwnd), cds, 0x2 /* SMTO_ABORTIFHUNG */, 5000, result);
  return Number(result[0]);
}

async function icon(burst: number, readds: boolean) {
  const guid = randomUUID();
  const answers: number[] = [];
  let added = false;
  const modify = () => {
    const answer = notifyIcon(NIM_MODIFY, guid, NIF_TIP);
    answers.push(answer);
    if (answer === 0 && readds) {
      notifyIcon(NIM_ADD, guid, NIF_MESSAGE | NIF_TIP);
      notifyIcon(NIM_SETVERSION, guid, 0);
      added = true;
    }
  };
  const before = nudges;
  for (let i = 0; i < burst; i++) modify();
  // The tray asks once, right after the first modify of an icon it does not hold.
  if (nudges === before) await new Promise<void>((resolve) => (wake = resolve));
  wake = null;
  if (readds) modify();
  for (let i = 0; i < 3; i++) modify();
  return { burst, readds, answers, added };
}

console.log(hwnd);
for await (const line of console) if (line === "go") break;
const results = [];
for (let run = 0; run < Number(runs); run++) for (const burst of [2, 5, 20]) for (const readds of [true, false]) results.push(await icon(burst, readds));
console.log(JSON.stringify(results));
window.dispose();
process.exit(0);
