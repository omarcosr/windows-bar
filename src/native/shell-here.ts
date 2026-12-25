import * as ffi from "./ffi";
import { comHelpers, jumpLists, shellIcons, shellIdentity, type Com, type ShellFfi } from "./shell-core";

/**
 * shell-core's lookups on the dock's own thread, made when first used: for callers that need an
 * answer at once, and once the worker has failed (services/shell-worker.ts).
 */

const here: ShellFfi = ffi;
let com: Com | undefined;
let icons: ReturnType<typeof shellIcons> | undefined;
let identity: ReturnType<typeof shellIdentity> | undefined;
let jumps: ReturnType<typeof jumpLists> | undefined;

export function iconsHere() {
  return (icons ??= shellIcons(here, (com ??= comHelpers(here))));
}

export function identityHere() {
  return (identity ??= shellIdentity(here, (com ??= comHelpers(here))));
}

export function jumpListsHere() {
  return (jumps ??= jumpLists(here, (com ??= comHelpers(here)), identityHere(), iconsHere()));
}
