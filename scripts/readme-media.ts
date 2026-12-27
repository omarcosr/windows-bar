/**
 * Makes the README's pictures and video (docs/media) from readme-media/scene.js: Edge draws them
 * without a window and ffmpeg, which must be on the PATH, encodes the video.
 *
 *   bun scripts/readme-media.ts                      everything
 *   bun scripts/readme-media.ts --only materials     one picture (materials, formats, music) or "video"
 *   bun scripts/readme-media.ts --at 5,12.5          those seconds of the video, as PNGs in the temp folder
 *   --out <dir>                                      default docs/media
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const arg = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const here = join(import.meta.dir, "readme-media");
const only = arg("--only");
const at = arg("--at")?.split(",").map(Number);
const out = resolve(arg("--out") ?? (at ? join(tmpdir(), "readme-media") : join(import.meta.dir, "..", "docs", "media")));
const FPS = 30;
/** The second of the scene the video opens on: the bar and the title are there, for whoever shows only its first frame. */
const OPENING = 1.6;
const work = mkdtempSync(join(tmpdir(), "windowsbar-readme-"));
mkdirSync(out, { recursive: true });

// The materials' own options, with a config that is not the user's.
process.env.APPDATA = join(work, "appdata");
const { glassPresets } = await import("../src/config");
const { glassOf } = await import("../src/glass/state");
const glass = Object.fromEntries(Object.entries(glassPresets).map(([id, options]) => [id, glassOf(id as keyof typeof glassPresets, options, false)]));
const data = (type: string, file: string) => `data:image/${type};base64,${readFileSync(file).toString("base64")}`;
const icons = Object.fromEntries(readdirSync(join(here, "icons")).map((f) => [f.replace(".svg", ""), data("svg+xml", join(here, "icons", f))]));
const assets = { GLASS: glass, ICONS: icons, LOGO: data("png", join(import.meta.dir, "..", "assets", "icon.png")) };

const built = await Bun.build({
  entrypoints: [join(here, "scene.js")],
  target: "browser",
  plugins: [
    {
      // The pearl is drawn by the bar's own module: only what ties it to the bar's window is replaced.
      name: "pearl-alone",
      setup(build) {
        const stand = (path: string, contents: string) => ({ path, contents });
        const stands = [
          stand("tarve", "export const ImageData = globalThis.ImageData, View = 0, jsx = () => 0, jsxs = jsx, jsxDEV = jsx, Fragment = 0; export const store = (v) => v; export const viewport = () => ({});"),
          stand("config", "export const config = { pearlClear: 55, pearlColour: 60 }; export const pearlDark = () => false;"),
          stand("dock", "export const dockUi = {};"),
          stand("poller", "export const dockCovered = () => false;"),
        ];
        const use = (filter: RegExp, path: string) => build.onResolve({ filter }, (from) => (path === "tarve" || from.importer.endsWith("pearl.tsx") ? { path, namespace: "stand" } : undefined));
        use(/^@tarve\/core/, "tarve");
        use(/^\.\.\/config$/, "config");
        use(/^\.\.\/dock\/state$/, "dock");
        use(/^\.\.\/services\/poller$/, "poller");
        build.onLoad({ filter: /.*/, namespace: "stand" }, ({ path }) => ({ contents: stands.find((s) => s.path === path)!.contents, loader: "js" }));
        build.onLoad({ filter: /glass[\\/]pearl\.tsx$/ }, ({ path }) => ({ contents: `${readFileSync(path, "utf8")}\nexport { makeField, makeRim, paintField, paintRim, START };`, loader: "tsx" }));
      },
    },
  ],
});
if (!built.success) throw new AggregateError(built.logs, "scene.js");
writeFileSync(join(work, "scene.bundle.js"), `globalThis.ASSETS=${JSON.stringify(assets)};\n${await built.outputs[0]!.text()}`);
writeFileSync(join(work, "scene.html"), readFileSync(join(here, "scene.html")));

const edge = Bun.spawn(
  [
    join(process.env["ProgramFiles(x86)"]!, "Microsoft", "Edge", "Application", "msedge.exe"),
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${join(work, "profile")}`,
    "--no-first-run",
    "--force-color-profile=srgb",
    "--hide-scrollbars",
    "about:blank",
  ],
  { stderr: "pipe", stdout: "ignore" },
);

/** Edge writes where it listens to its error output. */
async function listening() {
  let seen = "";
  const reader = edge.stderr.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`Edge ended:\n${seen}`);
    seen += new TextDecoder().decode(value);
    const found = /ws:\/\/([^/]+)/.exec(seen);
    if (!found) continue;
    reader.releaseLock();
    void edge.stderr.pipeTo(new WritableStream());
    return found[1]!;
  }
}

try {
  const host = await listening();
  const pages = (await (await fetch(`http://${host}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(pages.find((p) => p.type === "page")!.webSocketDebuggerUrl);
  await new Promise((ready, fail) => Object.assign(socket, { onopen: ready, onerror: fail }));
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let loaded = () => {};
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data as string);
    if (message.method === "Page.loadEventFired") loaded();
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(new Error(message.error.message));
    else call?.resolve(message.result);
  };
  let calls = 0;
  const send = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      waiting.set(++calls, { resolve, reject });
      socket.send(JSON.stringify({ id: calls, method, params }));
    });
  const run = async (expression: string) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const open = async (width: number, height: number, scale: number) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
    const done = new Promise<void>((r) => (loaded = r));
    await send("Page.navigate", { url: pathToFileURL(join(work, "scene.html")).href });
    await done;
  };
  const shoot = async (width: number, height: number, format: "png" | "jpeg" | "webp") =>
    Buffer.from((await send("Page.captureScreenshot", { format, quality: format === "png" ? undefined : 94, clip: { x: 0, y: 0, width, height, scale: 1 }, captureBeyondViewport: false })).data, "base64");
  await send("Page.enable");
  await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });

  for (const name of ["materials", "formats", "music"]) {
    if (at || (only && only !== name)) continue;
    await open(1400, 1000, 2);
    const [width, height] = await run(`showStill(${JSON.stringify(name)})`);
    writeFileSync(join(out, `${name}.webp`), await shoot(width, height, "webp"));
    console.log(join(out, `${name}.webp`));
  }

  if (at || !only || only === "video") {
    await open(1200, 600, 1.6);
    const { w, h, seconds } = await run("showFrame(0).then(() => FILM)");
    const frame = async (t: number, format: "png" | "jpeg") => {
      await run(`showFrame(${t})`);
      return shoot(w, h, format);
    };
    if (at) {
      for (const t of at) writeFileSync(join(out, `at-${t}.png`), await frame(t, "png"));
    } else {
      const video = join(out, "windowsbar.mp4");
      const common = ["ffmpeg", "-y", "-loglevel", "error"];
      const encoder = Bun.spawn(
        [...common, "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-movflags", "+faststart", video],
        { stdin: "pipe", stdout: "inherit", stderr: "inherit" },
      );
      for (let i = 0; i < seconds * FPS; i++) {
        encoder.stdin.write(await frame((OPENING + i / FPS) % seconds, "jpeg"));
        await encoder.stdin.flush();
      }
      encoder.stdin.end();
      if (await encoder.exited) throw new Error("ffmpeg: mp4");
      // What the README shows, with the pictures' round corners: GitHub plays no video from the repository in place.
      const corners = join(work, "corners.png");
      await run(`document.body.innerHTML = '<div style="width:${w}px;height:${h}px;border-radius:18px;background:#fff"></div>'`);
      writeFileSync(corners, await shoot(w, h, "png"));
      const moving = Bun.spawnSync([...common, "-i", video, "-i", corners, "-filter_complex", "[1]alphaextract,scale=1100:550[round];[0]fps=24,scale=1100:550:flags=lanczos:in_color_matrix=bt709:out_color_matrix=bt601[moving];[moving][round]alphamerge", "-c:v", "libwebp_anim", "-q:v", "72", "-compression_level", "5", "-loop", "0", join(out, "windowsbar.webp")], { stdout: "inherit", stderr: "inherit" });
      if (moving.exitCode) throw new Error("ffmpeg: webp");
      console.log(video);
    }
  }
  // Killed instead, it leaves processes behind that still hold its profile.
  void send("Browser.close");
  await edge.exited;
} finally {
  edge.kill();
  await edge.exited;
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
