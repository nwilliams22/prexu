import { useVisualEffects } from "./useVisualEffects";

/**
 * `true` when movement should be replaced by simple fades: the animations
 * switch is off (Reduced, an Auto guess/correction, the user's switch, or the
 * OS reduce-motion setting under Auto). Backed by the visual effects store
 * (prexu-6blw.3) instead of reading `prefers-reduced-motion` directly.
 */
export function useReducedMotion(): boolean {
  return !useVisualEffects().switches.animations;
}
