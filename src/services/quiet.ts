import { store } from "@tarve/core";
import { QUIET_PROFILES, readDnd, readQuietProfile, writeQuietProfile } from "../native/quiet";
import { createPoller } from "./poller";

/** Do not disturb as Windows has it; null where it cannot be read soundly. */
export const quiet = store({
  dnd: null as boolean | null,
  canSetDnd: false,
  /** canSetDnd has been read (the notification service answered, or could not be reached). */
  checked: false,
  ready: false,
});

function assign(next: Partial<typeof quiet>) {
  for (const [key, value] of Object.entries(next)) {
    if ((quiet as Record<string, unknown>)[key] !== value) (quiet as Record<string, unknown>)[key] = value;
  }
}

/** The shell reports no change to a program like this one: read once a second while used. */
const poller = createPoller(1000, async () => assign({ dnd: readDnd(), ready: true }));
const KNOWN_PROFILES: readonly string[] = Object.values(QUIET_PROFILES);

export const quietPoller = {
  acquire(): () => void {
    readQuietProfile().then(
      (profile) => assign({ canSetDnd: profile !== null && KNOWN_PROFILES.includes(profile), checked: true }),
      (error) => {
        console.error("[quiet]", error);
        assign({ canSetDnd: false, checked: true });
      },
    );
    return poller.acquire();
  },
};

/** How long the shell takes to publish a new profile (under 600 ms when measured), with room to spare. */
const PUBLISH_MS = 2000;

/** Waits until `done()` holds, up to `ms`. */
async function settle(done: () => boolean, ms: number) {
  const until = Date.now() + ms;
  while (!done()) {
    if (Date.now() >= until) return false;
    await Bun.sleep(100);
  }
  return true;
}

/** Do not disturb as the bell sets it; true once the shell has it in force. */
export async function setDnd(on: boolean): Promise<boolean> {
  // Already in force (alarms only included): rewriting would only change which profile.
  if (readDnd() === on) return true;
  const written = await writeQuietProfile(on ? QUIET_PROFILES.priority : QUIET_PROFILES.off).catch((error) => {
    console.error("[quiet]", error);
    return false;
  });
  const done = written && (await settle(() => readDnd() === on, PUBLISH_MS));
  assign({ dnd: readDnd() });
  return done;
}
