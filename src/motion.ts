import { viewport, type MotionEasing, type MotionTransition } from "@tarve/core";
import { config } from "./config";

/** How the bar moves (config.motion): each movement eases out, or ends on a spring. */

/** Windows' animation effects are off: nothing of the bar moves, every change is at once. Read in a view, the view follows it. */
export const stillMotion = () => viewport().reducedMotion;

export const elastic = () => config.motion === "elastic" && !stillMotion();

/** How far a spring overshoots at `elasticity` %, as SwiftUI's `bounce` (0 none, towards 1 more). */
export const bounceOf = (elasticity: unknown) => 0.3 + 0.45 * (Math.max(0, Math.min(100, Number(elasticity) || 0)) / 100);

/** The same at the user's elasticity. */
export const bounce = () => bounceOf(config.elasticity);

/** A spring that takes about `duration` ms, with `share` of the user's bounce. */
export const springOf = (duration: number, share = 1): MotionEasing => ({ type: "spring", duration, bounce: bounce() * share });

/** `ms` of easing out, or a spring of `springMs` with elastic movement; none with Windows' animations off. */
export const move = (ms: number, springMs: number, share = 1): MotionTransition =>
  stillMotion() ? { duration: 0 } : elastic() ? { duration: springMs, easing: springOf(springMs, share) } : { duration: ms, easing: "easeOut" };

/** A duration of `ms`, none with Windows' animations off. */
export const motionMs = (ms: number) => (stillMotion() ? 0 : ms);

/**
 * What is left of the way at `t` ms of a spring that takes about `duration` ms: 1 at the start,
 * below 0 while it overshoots; `push` sets it off that much faster. For what no style moves (a popup's window).
 */
export function springLeft(t: number, duration: number, push = 0) {
  const damping = 1 - bounce();
  const speed = (2 * Math.PI) / duration;
  const swing = speed * Math.sqrt(1 - damping * damping);
  return Math.exp(-damping * speed * t) * (Math.cos(swing * t) + ((damping * speed) / swing - push) * Math.sin(swing * t));
}
