/**
 * Ranges shared by the in-player controls and their keyboard shortcuts, so a
 * key can never take a value past what the matching slider shows.
 */

/** Main volume slider (ControlsBottomBar). Above 1.0 is Web Audio boost. */
export const PLAYER_VOLUME_MIN = 0;
export const PLAYER_VOLUME_MAX = 2;
/** Up / Down step. */
export const PLAYER_VOLUME_KEY_STEP = 0.1;

/**
 * In-player "Audio gain" slider (AudioEnhancementsPanel) and the `[` / `]`
 * keys. Settings > Audio allows a saved default up to 5x; the player keys
 * never push past the panel maximum, but `]` does not pull a higher saved
 * value down either.
 */
export const PLAYER_GAIN_MIN = 0.25;
export const PLAYER_GAIN_MAX = 3;
export const PLAYER_GAIN_STEP = 0.25;
