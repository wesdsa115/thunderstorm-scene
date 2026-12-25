import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Points,
  PointsMaterial,
  SRGBColorSpace,
} from 'three';
import { RAIN_COUNT } from './config';

/**
 * Rain as ONE THREE.Points object with ONE BufferGeometry.
 * - All 4,000 drops live in a fixed-size Float32Array.
 * - Drops fall with a wind vector, then wrap inside the box; no allocation
 *   happens during the loop and there is a single draw call.
 * - The PointsMaterial uses a tiny generated streak sprite and additive
 *   blending, so lightning flashes light up the rain for free.
 */
export class RainSystem {
  readonly points: Points<BufferGeometry, PointsMaterial>;

  private readonly geometry: BufferGeometry;
  private readonly material: PointsMaterial;
  private readonly streakTexture: CanvasTexture;
  private readonly positions: Float32Array;
  private readonly speeds: Float32Array;

  private readonly halfWidth = 25;
  private readonly halfDepth = 24;
  private readonly centerZ = -2;
  private readonly top = 28;
  private readonly bottom = -1.5;
  private readonly height = this.top - this.bottom;
  private readonly spanX = this.halfWidth * 2;
  private readonly spanZ = this.halfDepth * 2;

  private windX = -5.2;
  private windZ = 0.7;
  private readonly fallSpeed = 24;
  /** User rain amount 0–1.5 (multiplies opacity + drawn count). */
  private amount = 1;

  private readonly baseOpacity = 0.5;
  private fade = 1;
  private disposed = false;

  constructor() {
    this.positions = new Float32Array(RAIN_COUNT * 3);
    this.speeds = new Float32Array(RAIN_COUNT);
    this.seed();

    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(this.positions, 3));
    this.geometry.boundingSphere = null;

    this.streakTexture = createStreakTexture();
    this.material = new PointsMaterial({
      color: new Color(0xb9d2f5),
      map: this.streakTexture,
      size: 0.34,
      sizeAttenuation: true,
      transparent: true,
      opacity: this.baseOpacity,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: true,
    });

    this.points = new Points(this.geometry, this.material);
    this.points.name = 'Rain';
    // The drops wrap around a fixed box, so the cached bounding sphere from
    // seeding could cull the Points at some camera angles. One object is cheap
    // enough to always submit.
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 2;
  }

  /** Randomise every drop and restore full opacity / draw count. */
  reset(): void {
    this.seed();
    (this.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
    this.applyFade(1);
    this.points.visible = true;
  }

  /**
   * Tail fade: dim the drops and lower the drawn point count together so the
   * rain visibly thins out instead of popping off at 02:00.
   */
  setFade(level: number): void {
    const next = Math.min(1, Math.max(0, level));
    // Skip redundant opacity/draw-range writes while the fade is flat.
    if (Math.abs(next - this.fade) < 0.0005) return;
    this.applyFade(next);
  }

  /** Live rain amount (0–1.5) from settings. */
  setAmount(amount: number): void {
    this.amount = Math.min(1.5, Math.max(0, amount));
    this.applyFade(this.fade);
  }

  /** Live wind strength multiplier (0–2). */
  setWind(strength: number): void {
    const s = Math.min(2, Math.max(0, strength));
    this.windX = -5.2 * s;
    this.windZ = 0.7 * s;
  }

  private applyFade(level: number): void {
    this.fade = level;
    const effective = level * this.amount;
    this.material.opacity = this.baseOpacity * Math.min(1, effective);
    const frac = Math.min(1, effective);
    const activeCount = effective <= 0.001 ? 0 : Math.max(1, Math.ceil(RAIN_COUNT * (0.35 + 0.65 * frac) * Math.min(1, this.amount)));
    this.geometry.setDrawRange(0, activeCount);
    this.points.visible = level > 0.001 && this.amount > 0.01;
  }

  /** Advance every drop and wrap it inside the rain box. */
  update(deltaSeconds: number): void {
    if (this.disposed || deltaSeconds <= 0 || !this.points.visible) return;

    const pos = this.positions;
    const speeds = this.speeds;
    const dt = Math.min(deltaSeconds, 0.05); // long frames must not teleport drops

    for (let i = 0; i < RAIN_COUNT; i += 1) {
      const speed = speeds[i];
      const step = dt * speed;
      const offset = i * 3;

      let x = pos[offset] + this.windX * step;
      let y = pos[offset + 1] - this.fallSpeed * step;
      let z = pos[offset + 2] + this.windZ * step;

      if (y < this.bottom) y += this.height;
      if (x < -this.halfWidth) x += this.spanX;
      else if (x > this.halfWidth) x -= this.spanX;
      if (z < this.centerZ - this.halfDepth) z += this.spanZ;
      else if (z > this.centerZ + this.halfDepth) z -= this.spanZ;

      pos[offset] = x;
      pos[offset + 1] = y;
      pos[offset + 2] = z;
    }

    (this.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
  }

  private seed(): void {
    const pos = this.positions;
    for (let i = 0; i < RAIN_COUNT; i += 1) {
      const offset = i * 3;
      pos[offset] = (Math.random() * 2 - 1) * this.halfWidth;
      pos[offset + 1] = this.bottom + Math.random() * this.height;
      pos[offset + 2] = this.centerZ + (Math.random() * 2 - 1) * this.halfDepth;
      this.speeds[i] = 0.78 + Math.random() * 0.5;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    this.streakTexture.dispose();
  }
}

/** Small canvas-drawn angled streak; avoids a second external texture request. */
function createStreakTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createLinearGradient(22, 2, 10, 62);
    gradient.addColorStop(0, 'rgba(255,255,255,0)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.85)');
    gradient.addColorStop(0.8, 'rgba(255,255,255,0.35)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(22, 3);
    ctx.lineTo(10, 61);
    ctx.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
