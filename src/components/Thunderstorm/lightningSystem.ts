import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DirectionalLight,
  DynamicDrawUsage,
  Group,
  LineBasicMaterial,
  LineSegments,
  Object3D,
  PointLight,
  Scene,
  Vector3,
} from 'three';
import { THUNDER_DELAY } from './config';

interface FlashPulse {
  /** Seconds after the strike when this pulse starts. */
  start: number;
  /** Relative brightness of the pulse. */
  peak: number;
  /** Exponential decay time constant in seconds. */
  decay: number;
}

/** Preallocated bolt buffer: 48 segments = 96 vertices = 288 floats. */
const MAX_SEGMENTS = 48;
const MAX_VERTICES = MAX_SEGMENTS * 2;

/** Peak light values before the taper multiplier is applied. */
const POINT_PEAK = 2400;
const DIRECTIONAL_PEAK = 3.4;

const BOLT_COLOR = 0xeaf3ff;
const LIGHT_COLOR = 0xd4e4ff;

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Lightning system in a handful of draw calls:
 * - ONE LineSegments object holds the main jagged bolt and 2-3 branches.
 *   Its position buffer is preallocated and rewritten per strike, so there
 *   is no geometry churn and no per-flash allocation.
 * - A PointLight + DirectionalLight share one multi-pulse envelope per strike
 *   (2-4 quick flickers) for the characteristic lightning stutter.
 * - Lights stay in the scene at intensity 0 between strikes so the shader
 *   program and its light count never change (avoids recompilation hitches).
 * - Each strike fires the onThunder callback, which schedules a random
 *   external clip 0.4-1.8 s later for the speed-of-sound delay.
 */
export class LightningSystem {
  private readonly scene: Scene;
  private readonly onThunder: ((delaySeconds: number) => void) | null;

  private readonly group: Group;
  private readonly geometry: BufferGeometry;
  private readonly material: LineBasicMaterial;
  private readonly bolt: LineSegments<BufferGeometry, LineBasicMaterial>;
  private readonly positions: Float32Array;

  private readonly pointLight: PointLight;
  private readonly directionLight: DirectionalLight;
  private readonly directionTarget: Object3D;

  private vertexCursor = 0;
  private pulses: FlashPulse[] = [];
  private flashTime = 0;
  private endTime = 0;
  private active = false;
  private pointPeak = 0;
  private directionPeak = 0;
  private boltCenterX = 0;
  private disposed = false;

  constructor(scene: Scene, onThunder?: (delaySeconds: number) => void) {
    this.scene = scene;
    this.onThunder = onThunder ?? null;

    this.positions = new Float32Array(MAX_VERTICES * 3);

    this.geometry = new BufferGeometry();
    const attribute = new BufferAttribute(this.positions, 3);
    attribute.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('position', attribute);
    this.geometry.setDrawRange(0, 0);

    this.material = new LineBasicMaterial({
      color: BOLT_COLOR,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
      fog: false,
      toneMapped: false,
    });

    this.bolt = new LineSegments(this.geometry, this.material);
    this.bolt.name = 'LightningBolt';
    this.bolt.visible = false;
    this.bolt.frustumCulled = false; // buffer is rewritten in world space per strike
    this.bolt.renderOrder = 3;

    this.pointLight = new PointLight(LIGHT_COLOR, 0, 95, 2);
    this.pointLight.position.set(0, 11, 4.5);

    this.directionLight = new DirectionalLight(LIGHT_COLOR, 0);
    this.directionLight.position.set(0, 26, 15);
    this.directionTarget = new Object3D();
    this.directionTarget.position.set(0, 0, -6);
    this.directionLight.target = this.directionTarget;

    this.group = new Group();
    this.group.name = 'Lightning';
    this.group.add(this.bolt, this.pointLight, this.directionLight, this.directionTarget);
    this.scene.add(this.group);
  }

  /**
   * Start a new strike. `energy` (0..1) scales light peaks during the
   * end-of-scene taper, so late flashes are softer before stopping entirely.
   */
  trigger(energy = 1): void {
    if (this.disposed || energy <= 0) return;

    this.flashTime = 0;
    this.pulses = this.createPulses();
    this.endTime = this.pulses.reduce(
      (latest, pulse) => Math.max(latest, pulse.start + pulse.decay * 5.5),
      0,
    );
    this.active = true;

    this.writeBolt();

    // Put the lights in front of the props (positive z) so camera-facing
    // walls, tree cones and the ground all catch the flash.
    this.pointLight.position.set(this.boltCenterX * 0.45, 11, 4.5);
    this.directionLight.position.set(this.boltCenterX, 26, 15);
    this.directionTarget.position.set(this.boltCenterX * 0.25, 0, -6);

    this.pointPeak = POINT_PEAK * energy;
    this.directionPeak = DIRECTIONAL_PEAK * energy;

    // Simulated speed of sound: thunder arrives after the light.
    this.onThunder?.(randomBetween(THUNDER_DELAY.min, THUNDER_DELAY.max));
  }

  /**
   * Advance the flicker envelope. Returns the current flash level (0..1)
   * so the environment can tint the clouds, sky and fog to match.
   */
  update(deltaSeconds: number): number {
    if (!this.active) return 0;

    this.flashTime += deltaSeconds;
    if (this.flashTime >= this.endTime) {
      this.clear();
      return 0;
    }

    // Sum-free envelope: the brightest active pulse wins. Each pulse attacks
    // in ~10 ms and decays exponentially, separated by short gaps.
    let level = 0;
    for (const pulse of this.pulses) {
      const t = this.flashTime - pulse.start;
      if (t < 0) continue;
      const attack = Math.min(1, t / 0.012);
      const value = pulse.peak * attack * Math.exp(-t / pulse.decay);
      if (value > level) level = value;
    }

    this.pointLight.intensity = this.pointPeak * level;
    this.directionLight.intensity = this.directionPeak * level;

    const opacity = clamp(level * 1.15, 0, 1);
    this.material.opacity = opacity;
    this.bolt.visible = opacity > 0.05;

    return clamp(level, 0, 1);
  }

  /** Instantly hide bolt and lights (used by finish, restart and dispose). */
  clear(): void {
    this.active = false;
    this.pulses = [];
    this.flashTime = 0;
    this.pointLight.intensity = 0;
    this.directionLight.intensity = 0;
    this.material.opacity = 0;
    this.bolt.visible = false;
    this.geometry.setDrawRange(0, 0);
  }

  private createPulses(): FlashPulse[] {
    const pulses: FlashPulse[] = [];
    const pulseCount = 2 + Math.floor(Math.random() * 3); // 2-4 flickers
    let cursor = 0;

    for (let i = 0; i < pulseCount; i += 1) {
      pulses.push({
        start: cursor,
        peak: i === 0 ? 1 : randomBetween(0.45, 1),
        decay: i === 0 ? randomBetween(0.045, 0.07) : randomBetween(0.04, 0.075),
      });
      // Short dark-ish gap between pulses makes the flicker read clearly.
      cursor += randomBetween(0.085, 0.19);
    }
    return pulses;
  }

  private writeBolt(): void {
    this.vertexCursor = 0;

    const topX = randomBetween(-18, 18);
    const top = new Vector3(topX, randomBetween(24, 28), randomBetween(-37, -30));
    const bottom = new Vector3(
      clamp(topX + randomBetween(-8, 8), -22, 22),
      0.05,
      top.z + randomBetween(9, 18),
    );
    this.boltCenterX = topX * 0.5 + bottom.x * 0.5;

    // Main channel: straight-ish path with per-step jitter, endpoints exact.
    const steps = 15 + Math.floor(Math.random() * 5);
    const mainPoints: Vector3[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const envelope = Math.sin(Math.PI * t); // 0 at sky and ground, max mid-air
      const point = new Vector3().lerpVectors(top, bottom, t);
      point.x += (Math.random() * 2 - 1) * 4.4 * envelope;
      point.z += (Math.random() * 2 - 1) * 1.9 * envelope;
      // Small alternating sideways snap adds the classic forked zig-zag.
      if (i > 0 && i < steps) point.x += (i % 2 === 0 ? 1 : -1) * randomBetween(0.15, 0.7);
      mainPoints.push(point);
    }
    for (let i = 0; i < steps; i += 1) {
      this.pushSegment(mainPoints[i], mainPoints[i + 1]);
    }

    // 2-3 shorter branches that fork out and down from the middle of the bolt.
    const branchCount = 2 + (Math.random() < 0.45 ? 1 : 0);
    const usedIndices = new Set<number>();
    for (let b = 0; b < branchCount; b += 1) {
      let forkIndex = 3 + Math.floor(Math.random() * Math.max(1, steps - 8));
      for (let attempt = 0; attempt < 6 && usedIndices.has(forkIndex); attempt += 1) {
        forkIndex = 3 + Math.floor(Math.random() * Math.max(1, steps - 8));
      }
      usedIndices.add(forkIndex);

      let current = mainPoints[forkIndex].clone();
      const branchSegments = 4 + (Math.random() < 0.5 ? 1 : 0);
      const side = Math.random() < 0.5 ? -1 : 1;
      const driftX = side * randomBetween(2.2, 5.6);
      const driftY = -randomBetween(1.8, 4.6);
      let driftZ = randomBetween(-1.0, 1.4);

      for (let s = 0; s < branchSegments; s += 1) {
        const next = current.clone();
        next.x += driftX / branchSegments + randomBetween(-0.85, 0.85);
        next.y += driftY / branchSegments + randomBetween(-0.28, 0.28);
        next.z += driftZ / branchSegments + randomBetween(-0.45, 0.45);
        driftZ *= 0.8; // branches straighten out in depth as they fall
        this.pushSegment(current, next);
        current = next;
      }
    }

    this.geometry.setDrawRange(0, this.vertexCursor);
    (this.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }

  private pushSegment(from: Vector3, to: Vector3): void {
    if (this.vertexCursor + 2 > MAX_VERTICES) return;

    let offset = this.vertexCursor * 3;
    this.positions[offset] = from.x;
    this.positions[offset + 1] = from.y;
    this.positions[offset + 2] = from.z;
    offset += 3;
    this.positions[offset] = to.x;
    this.positions[offset + 1] = to.y;
    this.positions[offset + 2] = to.z;

    this.vertexCursor += 2;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.scene.remove(this.group);
    this.group.clear();
    this.geometry.dispose();
    this.material.dispose();
  }
}
