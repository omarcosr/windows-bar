/**
 * A script's first import when it mounts widgets, the dock or a gallery page: it stops the script,
 * before any module of the bar loads, unless scripts/no-effects.ts is up (`bun --preload
 * ./scripts/no-effects-preload.ts <script>`, with WINDOWSBAR_NO_EFFECTS=renderer or =window when it
 * draws or opens windows of its own). Synchronous: the imports after it never run otherwise.
 */
if (!(globalThis as Record<symbol, unknown>)[Symbol.for("windows-bar.no-effects")]) {
  throw new Error("Run behind the walls: bun --preload ./scripts/no-effects-preload.ts <this script> (WINDOWSBAR_NO_EFFECTS=renderer or =window when it draws)");
}

export {};
