import { dlopen } from "../native/ffi";
import { exitApp } from "../services/exit";
import { mainBar, PACK_FOLDER, type FromMain, type ToMain } from "./bar";

const user32 = dlopen("user32.dll", { AllowSetForegroundWindow: { args: ["u32"], returns: "i32" } });

/** Tarve confirms the pack it booted this long after its start (pack-host.js CONFIRM_MS); until then a failure starts the process again. */
const PACK_CONFIRM_MS = 3000;

/**
 * The bars' private channel. A bar that is not the main one is a child process of the main one
 * (bar-processes.ts), which holds the other ends of its standard input and output: anonymous pipes
 * no other program has a handle to nor a name to open. One JSON message per line: the main one's on
 * the bar's input, the bar's on its output after MARK, which tells them from anything else printed
 * there (console.log).
 */
export const MARK = "\u001ewb:";

/** Splits text that comes in chunks into its lines. */
export function lines(onLine: (line: string) => void): (chunk: string) => void {
  let rest = "";
  return (chunk) => {
    rest += chunk;
    let end: number;
    while ((end = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, end).replace(/\r$/, "");
      rest = rest.slice(end + 1);
      if (line) onLine(line);
    }
  };
}

const listeners = new Set<(message: FromMain) => void>();
let quitHandler: (() => void) | undefined;
let ended = false;
let mainGone = false;

/** In a bar that is not the main one: runs `fn` for each message of the main one but "quit" (onQuitFromMain); returns the unsubscribe. */
export function onMainMessage(fn: (message: FromMain) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** In a bar that is not the main one: sends `message` to the main one. Nothing in the main one, or once the main one is gone. */
export function tellMain(message: ToMain): void {
  if (mainBar || mainGone) return;
  process.stdout.write(`${MARK}${JSON.stringify(message)}\n`);
}

/**
 * In a bar that is not the main one, with a click of the user's: the main one may bring a window to
 * the front for it (the settings window), as only the process the user clicked may.
 */
export function letMainToFront(): void {
  if (!mainBar) user32.symbols.AllowSetForegroundWindow(process.ppid);
}

/**
 * In a bar that is not the main one: how it ends when the main one asks it to (a quit, an update, its
 * display gone) or is gone. Until it is given, such an end exits at once.
 */
export function onQuitFromMain(fn: () => void): void {
  quitHandler = fn;
}

function quit() {
  if (ended) return;
  ended = true;
  if (quitHandler) quitHandler();
  else exitApp(0);
}

if (!mainBar) {
  process.stdin.setEncoding("utf8");
  process.stdin.on(
    "data",
    lines((line) => {
      let message: FromMain;
      try {
        message = JSON.parse(line);
      } catch {
        return console.error("[bar-channel] not a message:", line.slice(0, 200));
      }
      if (message.type === "quit") return quit();
      for (const fn of listeners) {
        try {
          fn(message);
        } catch (error) {
          console.error("[bar-channel]", error);
        }
      }
    }),
  );
  const gone = () => {
    if (mainGone) return;
    mainGone = true;
    // No one else ends this process: a close that hangs must not leave it behind.
    setTimeout(() => exitApp(0), 10_000).unref?.();
    quit();
  };
  process.stdin.on("end", gone);
  process.stdin.on("close", gone);
  process.stdin.on("error", gone);
  // The main one gone, its end of the output is closed: what is still written is lost.
  process.stdout.on("error", () => {});
  if (process.env[PACK_FOLDER] !== undefined) {
    // What ShellExecute and CreateProcess start gets the native environment, what child_process starts process.env (launchEnv until then).
    dlopen("kernel32.dll", { SetEnvironmentVariableW: { args: ["ptr", "ptr"], returns: "i32" } }).symbols.SetEnvironmentVariableW(Buffer.from(`${PACK_FOLDER}\0`, "utf16le"), null);
    // Tarve starts a bar that fails before it confirmed its pack again with process.env (pack-host.js restart()): that one boots from this copy too, not from the main one's pack.
    setTimeout(() => delete process.env[PACK_FOLDER], PACK_CONFIRM_MS).unref?.();
  }
}
