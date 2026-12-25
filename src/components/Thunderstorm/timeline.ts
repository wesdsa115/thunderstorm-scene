import { LIFECYCLE, LIGHTNING_TIMING, SCENE_DURATION } from './config';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** Smooth 0..1 ramp with zero velocity at both ends. */
export function smoothstep01(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

/** Format whole seconds as MM:SS. */
export function formatTime(seconds: number): string {
  const safe = clamp(Math.floor(seconds), 0, SCENE_DURATION);
  const minutes = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Visual rain fade: 1 for most of the scene, smoothly down to 0 at 02:00.
 * The last 12 seconds taper both drop opacity and the number of drawn points.
 */
export function rainVisualLevelAt(elapsed: number): number {
  const remaining = SCENE_DURATION - elapsed;
  return smoothstep01(remaining / LIFECYCLE.particleFadeSeconds);
}

/**
 * Flash strength: 1 until the taper window, then eases to 0 at flashStopAt.
 * New flashes are skipped once this reaches 0, so lightning dies away before
 * the final frame instead of cutting off abruptly.
 */
export function flashEnergyAt(elapsed: number): number {
  if (elapsed >= LIFECYCLE.flashStopAt) return 0;
  const taperStart = LIFECYCLE.flashStopAt - LIFECYCLE.flashTaperSeconds;
  if (elapsed <= taperStart) return 1;
  return clamp01((LIFECYCLE.flashStopAt - elapsed) / LIFECYCLE.flashTaperSeconds);
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

export function firstFlashDelay(frequency = 1): number {
  const f = Math.max(0.2, frequency);
  return randomBetween(LIGHTNING_TIMING.firstMin, LIGHTNING_TIMING.firstMax) / f;
}

export function nextFlashGap(frequency = 1): number {
  const f = Math.max(0.2, frequency);
  return randomBetween(LIGHTNING_TIMING.gapMin, LIGHTNING_TIMING.gapMax) / f;
}
