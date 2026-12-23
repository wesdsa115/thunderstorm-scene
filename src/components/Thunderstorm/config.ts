/// <reference types="vite/client" />

/**
 * Shared tuning values for the thunderstorm scene.
 * Everything that affects the 2-minute lifecycle lives here so the
 * React shell, audio engine and WebGL systems stay in step.
 */

/** Public folder served at the site root, e.g. /public/assets -> /assets */
export const ASSET_BASE = `${import.meta.env.BASE_URL}assets`.replace(/\/+$/, '');

/** Total scene length in seconds. */
export const SCENE_DURATION = 120;

/** ~4,000 drops in one THREE.Points draw call. */
export const RAIN_COUNT = 4000;

/** Never render above 1.5x CSS pixels: the main win on integrated GPUs. */
export const MAX_PIXEL_RATIO = 1.5;

/** Sky, fog and base light palette (dark storm night). */
export const PALETTE = {
  sky: 0x0a0f1a,
  flashSky: 0x4f6b99,
  fogDensity: 0.016,
  cloudBase: 0x2b3a52,
  cloudFlash: 0xc4d6f5,
  groundFallback: 0x141b26,
  ambient: 0x2f4364,
  ambientIntensity: 1.05,
  fill: 0x3b547c,
  fillIntensity: 0.45,
} as const;

/** Lifecycle windows, in seconds from Play. */
export const LIFECYCLE = {
  /** Audio rain bed fades in over this many seconds. */
  rainFadeIn: 3,
  /** Audio rain starts its fade to silence here (12 s before the end). */
  rainFadeOutStart: SCENE_DURATION - 12,
  /** Visual rain particles fade and thin out during the last 12 s. */
  particleFadeSeconds: 12,
  /** No new lightning is created after this point. */
  flashStopAt: SCENE_DURATION - 8,
  /** Flash strength eases from 1 to 0 over this window before flashStopAt. */
  flashTaperSeconds: 10,
} as const;

/** Random gaps between strikes, in seconds. */
export const LIGHTNING_TIMING = {
  firstMin: 1.2,
  firstMax: 2.6,
  gapMin: 4.2,
  gapMax: 8.5,
} as const;

/** Speed-of-sound delay from flash to thunder clip start. */
export const THUNDER_DELAY = {
  min: 0.4,
  max: 1.8,
} as const;

/**
 * Audio mix levels. Thunder is deliberately much louder than the rain bed;
 * a DynamicsCompressorNode on the master bus catches the peaks so the boost
 * stays loud without harsh clipping. `spark` is the short crack at hit onset.
 */
export const AUDIO_MIX = {
  master: 0.98,
  rain: 0.25,
  wind: 0.7,
  thunder: 2.0,
  spark: 1.4,
} as const;

/** Optional external files. Missing ones fall back automatically. */
export const ASSET_FILES = {
  rain: 'rain.wav',
  thunders: ['thunder-1.wav', 'thunder-2.wav', 'thunder-3.wav'],
  groundDiffuse: 'ground-diffuse.jpg',
  groundRoughness: 'ground-roughness.jpg',
  cloud: 'cloud.png',
  tree: 'tree.glb',
  house: 'house.glb',
} as const;

/** GLB textures larger than this are scaled down to save GPU memory. */
export const MAX_GLB_TEXTURE_SIZE = 512;
