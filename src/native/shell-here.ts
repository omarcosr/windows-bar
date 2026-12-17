import * as ffi from "./ffi";
import { comHelpers, shellIcons, shellIdentity, type Com, type ShellFfi } from "./shell-core";
import { decodeWide, encodeWide } from "./wide";

/**
 * shell-core's lookups on the dock's own thread, made when first used: for callers that need an
 * answer at once, and under txiki and Node, where no worker reads them (services/shell-worker.ts).
 */

const here: ShellFfi = { ...ffi, encodeWide, decodeWide };
let com: Com | undefined;
let icons: ReturnType<typeof shellIcons> | undefined;
let identity: ReturnType<typeof shellIdentity> | undefined;

export function iconsHere() {
  return (icons ??= shellIcons(here, (com ??= comHelpers(here))));
}

export function identityHere() {
  return (identity ??= shellIdentity(here, (com ??= comHelpers(here))));
}
