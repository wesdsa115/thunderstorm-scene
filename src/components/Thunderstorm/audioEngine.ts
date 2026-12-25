import { AUDIO_MIX, LIFECYCLE, SCENE_DURATION, THUNDER_DELAY } from './config';
import { clamp } from './timeline';
import type { RawAudioAssets } from './assetLoader';

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

interface ActiveSound {
  source: AudioBufferSourceNode;
  gain: GainNode;
  extraNodes: AudioNode[];
  /** AudioContext time at which this source starts; used to cancel not-yet-started sounds. */
  startAt?: number;
}

/** Hold an automated parameter at its current value before cancelling later events. */
function holdParam(param: AudioParam, now: number): void {
  if (typeof param.cancelAndHoldAtTime === 'function') {
    param.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
  }
}

function getAudioContextCtor(): AudioContextCtor | null {
  const scope = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** Filtered noise loop used when rain.wav is missing. */
function createRainFallback(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 3);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    const gustRate = 0.35 + channel * 0.07;
    for (let i = 0; i < length; i += 1) {
      const t = i / ctx.sampleRate;
      const gust = 0.82 + 0.18 * Math.sin(2 * Math.PI * gustRate * t + channel);
      data[i] = (Math.random() * 2 - 1) * 0.5 * gust;
    }
  }
  return buffer;
}

/** Low, gusty wind bed used as a constant ambient layer. */
function createWindFallback(ctx: AudioContext): AudioBuffer {
  const seconds = 4;
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let brown = 0;
  for (let i = 0; i < length; i += 1) {
    const t = i / ctx.sampleRate;
    const white = Math.random() * 2 - 1;
    brown = (brown + 0.012 * white) / 1.012;
    const gust = 0.7 + 0.3 * Math.sin(2 * Math.PI * 0.18 * t);
    data[i] = brown * gust;
  }
  return buffer;
}

/** Deep brown-noise rumble used when all thunder clips are missing. */
function createThunderFallback(ctx: AudioContext): AudioBuffer {
  const seconds = 3.8;
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    let brown = 0;
    let peak = 0.0001;
    const phase = channel * 0.6;

    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      const white = Math.random() * 2 - 1;
      brown = (brown + 0.02 * white) / 1.02;

      const mainSwell =
        (1 - Math.exp(-t * 16)) *
        Math.exp(-t * 0.95) *
        (0.8 + 0.2 * Math.sin(2 * Math.PI * (1.1 * t + phase)));
      const afterShock = t > 0.9
        ? 0.35 * (1 - Math.exp(-(t - 0.9) * 10)) * Math.exp(-(t - 0.9) * 2.2)
        : 0;

      data[i] = brown * (mainSwell + afterShock);
      peak = Math.max(peak, Math.abs(data[i]));
    }

    // Normalise so every generated rumble is audible at the same mix level.
    const scale = 0.9 / peak;
    for (let i = 0; i < length; i += 1) data[i] *= scale;
  }

  return buffer;
}

/**
 * Short, bright crackle bursts layered at the start of every thunder hit.
 * variant 0 is one sharp crack with two echoes; variant 1 is a longer string
 * of small snaps. Both are high-passed at playback so they read as "spark".
 */
function createSparkBuffer(ctx: AudioContext, variant: number): AudioBuffer {
  const seconds = variant === 0 ? 0.32 : 0.46;
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);

  const hits = variant === 0 ? [0, 0.055, 0.12] : [0, 0.038, 0.085, 0.16, 0.235];
  const strengths = variant === 0 ? [1, 0.55, 0.35] : [0.85, 0.65, 0.75, 0.4, 0.25];
  const decays = variant === 0 ? [0.035, 0.028, 0.055] : [0.028, 0.022, 0.03, 0.05, 0.07];

  let peak = 0.0001;
  for (let i = 0; i < length; i += 1) {
    const t = i / ctx.sampleRate;
    let envelope = 0;
    for (let h = 0; h < hits.length; h += 1) {
      const dt = t - hits[h];
      if (dt < 0) continue;
      // ~1 ms attack keeps the snap sharp without a click at sample zero.
      const value = strengths[h] * Math.min(1, dt * 900) * Math.exp(-dt / decays[h]);
      if (value > envelope) envelope = value;
    }
    // Sparse random ticks add sizzle after the main crack.
    const sizzle = Math.random() < 0.03 * Math.exp(-t / 0.16) ? (Math.random() * 2 - 1) * 0.3 : 0;
    data[i] = (Math.random() * 2 - 1) * (envelope * 0.9 + sizzle);
    peak = Math.max(peak, Math.abs(data[i]));
  }

  const scale = 0.85 / peak;
  for (let i = 0; i < length; i += 1) data[i] *= scale;
  return buffer;
}

/**
 * Web Audio layer:
 * - AudioContext is created/resumed inside Play, Pause and Restart clicks.
 * - Master GainNode handles mute fades, then a DynamicsCompressorNode acts as
 *   a limiter so the loud thunder + spark layer never clips harshly.
 * - One looping rain source with a 120 s scheduled gain envelope.
 * - Each thunder hit is a random clip (or brown-noise fallback) PLUS a short
 *   high-passed spark crack layered on its onset.
 * - Pause suspends the AudioContext (freezing the rain envelope and any active
 *   rumble) and remembers pending thunder delays for resume.
 * - Missing audio falls back to filtered noise rain / brown-noise rumble.
 */
export class StormAudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private rainGain: GainNode | null = null;
  private rainSource: AudioBufferSourceNode | null = null;
  private windGain: GainNode | null = null;
  private windSource: AudioBufferSourceNode | null = null;

  private rawRain: ArrayBuffer | null = null;
  private rawThunders: ArrayBuffer[] = [];

  private rainBuffer: AudioBuffer | null = null;
  private rainUsesFilter = false;
  private windBuffer: AudioBuffer | null = null;
  private thunderBuffers: AudioBuffer[] = [];
  private fallbackThunderBuffer: AudioBuffer | null = null;
  private sparkBuffers: AudioBuffer[] = [];

  private buffersReady = false;
  private decoding = false;
  private pendingPlayback = false;
  private pendingThunderPlan: Array<{ flashAt: number; delay: number }> | null = null;
  private started = false;
  private sceneStartAudioTime = 0;
  private paused = false;
  private disposed = false;
  private muted: boolean;
  /** User volume 0–1 (live). */
  private volume = 1;
  /** Wind level multiplier 0–2 (live). */
  private windLevel = 1;

  private readonly activeSounds = new Set<ActiveSound>();

  constructor(muted = false) {
    this.muted = muted;
  }

  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    if (!this.muted) this.applyMaster();
  }

  setWindLevel(level: number): void {
    this.windLevel = Math.min(2, Math.max(0, level));
    if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(AUDIO_MIX.wind * this.windLevel, this.ctx.currentTime, 0.3);
    }
  }

  private masterLevel(): number {
    return this.muted ? 0 : AUDIO_MIX.master * this.volume;
  }

  private applyMaster(): void {
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.masterLevel(), this.ctx.currentTime, 0.08);
    }
  }

  /** Hand over downloaded audio; decoding waits for the user gesture. */
  setSourceAudio(raw: RawAudioAssets): void {
    this.rawRain = raw.rain;
    this.rawThunders = [...raw.thunders];
  }

  /**
   * Must be called synchronously from a click handler. Creates and resumes the
   * AudioContext there, which is the only reliable autoplay unlock.
   */
  unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) return;
      try {
        this.ctx = new Ctor();
      } catch {
        return;
      }

      // Master gain handles mute. The compressor after it is a simple limiter:
      // thunder runs hot for loudness, and the limiter keeps peaks from clipping.
      const master = this.ctx.createGain();
      master.gain.value = this.masterLevel();

      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -4;
      limiter.knee.value = 6;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.2;
      master.connect(limiter);
      limiter.connect(this.ctx.destination);

      const rainGain = this.ctx.createGain();
      rainGain.gain.value = 0;
      rainGain.connect(master);

      const windGain = this.ctx.createGain();
      windGain.gain.value = 0;
      windGain.connect(master);

      this.master = master;
      this.limiter = limiter;
      this.rainGain = rainGain;
      this.windGain = windGain;
    }

    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => undefined);
    }
    this.ensureBuffers();
  }

  /** Decode external clips once per context; failures fall back to noise. */
  private ensureBuffers(): void {
    const ctx = this.ctx;
    if (!ctx || this.buffersReady || this.decoding || this.disposed) return;
    this.decoding = true;

    const decode = async (data: ArrayBuffer): Promise<AudioBuffer | null> => {
      try {
        // decodeAudioData detaches its input, so pass a copy.
        return await ctx.decodeAudioData(data.slice(0));
      } catch {
        return null;
      }
    };

    void (async () => {
      const rainData = this.rawRain;
      const thunderData = this.rawThunders;
      this.rawRain = null;
      this.rawThunders = [];

      const [rainDecoded, ...thunderDecoded] = await Promise.all([
        rainData ? decode(rainData) : Promise.resolve(null),
        ...thunderData.map((clip) => decode(clip)),
      ]);

      // The component was unmounted, or an old context was replaced, mid-decode.
      if (this.disposed || this.ctx !== ctx) return;

      this.thunderBuffers = thunderDecoded.filter((buffer): buffer is AudioBuffer => buffer !== null);
      if (rainDecoded) {
        this.rainBuffer = rainDecoded;
        this.rainUsesFilter = false;
      } else {
        this.rainBuffer = createRainFallback(ctx);
        this.rainUsesFilter = true;
      }
      this.fallbackThunderBuffer =
        this.thunderBuffers.length > 0 ? null : createThunderFallback(ctx);
      // Two short crack variants, reused for every hit (no per-strike allocation).
      this.sparkBuffers = [createSparkBuffer(ctx, 0), createSparkBuffer(ctx, 1)];
      this.windBuffer = createWindFallback(ctx);

      this.buffersReady = true;
      this.decoding = false;

      if (this.pendingPlayback) {
        this.pendingPlayback = false;
        this.beginPlayback();
        if (this.pendingThunderPlan) {
          const plan = this.pendingThunderPlan;
          this.pendingThunderPlan = null;
          this.scheduleThunderStrikes(plan);
        }
      }
    })().catch(() => {
      if (this.disposed || this.ctx !== ctx) return;
      this.decoding = false;
      this.pendingPlayback = false;
    });
  }

  /** Restart the 120 s rain envelope and clear any previous thunder. */
  startScene(thunderPlan: Array<{ flashAt: number; delay: number }> = []): void {
    if (this.disposed) return;

    this.paused = false;
    this.stopActiveSounds(0.08);
    this.stopRain(0.05);
    this.stopWind(0.05);
    this.started = true;
    this.pendingThunderPlan = thunderPlan;
    if (this.ctx) this.sceneStartAudioTime = this.ctx.currentTime;

    if (!this.ctx || !this.rainGain) return;
    if (this.buffersReady) {
      this.pendingPlayback = false;
      this.beginPlayback();
      const plan = this.pendingThunderPlan;
      this.pendingThunderPlan = null;
      if (plan) this.scheduleThunderStrikes(plan);
    } else {
      // Decoding can lag the first click slightly; start as soon as it lands.
      this.pendingPlayback = true;
    }
  }

  /**
   * Suspend the AudioContext so the rain envelope, active rumbles and sparks
   * freeze at the exact sample where Pause was pressed. Pending thunder timers
   * are stopped and their remaining delays are stored for resume.
   */
  pauseScene(): void {
    if (this.disposed || !this.started || this.paused) return;
    this.paused = true;

    const ctx = this.ctx;
    if (ctx && ctx.state === 'running') {
      void ctx.suspend().catch(() => undefined);
    }
  }

  /** Resume the frozen audio clock and re-arm any thunder that was waiting. */
  resumeScene(): void {
    if (this.disposed || !this.started || !this.paused) return;
    this.paused = false;

    const ctx = this.ctx;
    if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') {
      void ctx.resume().catch(() => undefined);
    }
  }

  private beginPlayback(): void {
    const ctx = this.ctx;
    const rainGain = this.rainGain;
    const buffer = this.rainBuffer;
    if (this.disposed || !ctx || !rainGain || !buffer || !this.started) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    // Extra nodes exist only for generated noise; external rain connects dry.
    const filterNodes: AudioNode[] = [];
    if (this.rainUsesFilter) {
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 650;
      highpass.Q.value = 0.4;
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 5200;
      lowpass.Q.value = 0.3;
      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(rainGain);
      filterNodes.push(highpass, lowpass);
    } else {
      source.connect(rainGain);
    }

    const now = ctx.currentTime;
    const startAt = now + 0.07;

    // The whole rain life is scheduled once, so fades stay sample-accurate
    // even if React stops rendering for a slow frame.
    const gain = rainGain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(0, now);
    gain.setValueAtTime(0, startAt);
    gain.linearRampToValueAtTime(AUDIO_MIX.rain, startAt + LIFECYCLE.rainFadeIn);
    gain.setValueAtTime(AUDIO_MIX.rain, startAt + LIFECYCLE.rainFadeOutStart);
    gain.linearRampToValueAtTime(0, startAt + SCENE_DURATION);

    this.rainSource = source;
    source.onended = () => {
      try {
        source.disconnect();
        filterNodes.forEach((node) => node.disconnect());
      } catch {
        // Nodes may already be torn down during context close.
      }
      if (this.rainSource === source) this.rainSource = null;
    };
    source.start(startAt);

    // Wind bed: looping generated noise with the same gain envelope as rain.
    const windGain = this.windGain;
    const windBuffer = this.windBuffer;
    if (windGain && windBuffer) {
      const windSource = ctx.createBufferSource();
      windSource.buffer = windBuffer;
      windSource.loop = true;
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 120;
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 900;
      windSource.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(windGain);

      const wg = windGain.gain;
      wg.cancelScheduledValues(now);
      wg.setValueAtTime(0, now);
      wg.setValueAtTime(0, startAt);
      wg.linearRampToValueAtTime(AUDIO_MIX.wind * this.windLevel, startAt + LIFECYCLE.rainFadeIn);
      wg.setValueAtTime(AUDIO_MIX.wind * this.windLevel, startAt + LIFECYCLE.rainFadeOutStart);
      wg.linearRampToValueAtTime(0, startAt + SCENE_DURATION);

      this.windSource = windSource;
      windSource.onended = () => {
        try { windSource.disconnect(); highpass.disconnect(); lowpass.disconnect(); } catch { /* already torn down */ }
        if (this.windSource === windSource) this.windSource = null;
      };
      windSource.start(startAt);
    }
  }

  /** True when the browser blocked audio and a user gesture is needed. */
  isSuspended(): boolean {
    return !!this.ctx && this.ctx.state !== 'running';
  }

  /** Smoothly mute or unmute everything through the master GainNode. */
  setMuted(muted: boolean): void {
    this.muted = muted;
    const ctx = this.ctx;
    const master = this.master;
    if (this.disposed || !ctx || !master) return;

    void ctx; void master;
    this.applyMaster();
  }

  /**
   * Pre-schedule all thunder sounds on the Web Audio clock.
   * This keeps thunder audible when the tab is minimized, because the audio
   * clock runs even when requestAnimationFrame and timers are throttled.
   */
  scheduleThunderStrikes(events: Array<{ flashAt: number; delay: number }>): void {
    const ctx = this.ctx;
    if (this.disposed || !ctx || !this.started) return;
    for (const event of events) {
      const delay = clamp(event.delay, THUNDER_DELAY.min, THUNDER_DELAY.max);
      const when = this.sceneStartAudioTime + event.flashAt + delay;
      // Skip events that would already be in the past.
      if (when <= ctx.currentTime) continue;
      this.playThunderAt(when);
    }
  }

  /**
   * Legacy single-strike scheduling (kept for safety). Uses a delay from "now".
   */
  scheduleThunder(delaySeconds: number): void {
    if (this.disposed || !this.ctx || !this.started || this.paused) return;
    const delay = clamp(delaySeconds, THUNDER_DELAY.min, THUNDER_DELAY.max);
    const now = this.ctx.currentTime;
    this.playThunderAt(now + delay);
  }

  private playThunderAt(startAt: number): void {
    const ctx = this.ctx;
    const master = this.master;
    if (this.disposed || !ctx || !master || !this.started || this.paused) return;
    if (startAt < ctx.currentTime) return;

    const useExternal = this.thunderBuffers.length > 0;
    const buffer = useExternal
      ? this.thunderBuffers[Math.floor(Math.random() * this.thunderBuffers.length)]
      : this.fallbackThunderBuffer;
    if (!buffer) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    if (!useExternal) {
      // Slight pitch variation keeps repeated fallback rumbles from sounding identical.
      source.playbackRate.value = 0.9 + Math.random() * 0.2;
    }

    const clipLength = buffer.duration / source.playbackRate.value;
    const duration = Math.max(clipLength, 0.3);
    const fadeOut = Math.min(0.9, Math.max(0.15, duration * 0.3));
    const volume = useExternal
      ? AUDIO_MIX.thunder * (0.9 + Math.random() * 0.2)
      : AUDIO_MIX.thunder * (1 + Math.random() * 0.1);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(volume, startAt + 0.035);
    gain.gain.setValueAtTime(volume, startAt + Math.max(0.08, duration - fadeOut));
    gain.gain.linearRampToValueAtTime(0, startAt + duration);

    source.connect(gain);
    gain.connect(master);

    const entry: ActiveSound = { source, gain, extraNodes: [], startAt };
    this.activeSounds.add(entry);
    source.onended = () => this.releaseSound(entry);
    source.start(startAt);
    source.stop(startAt + duration + 0.03);

    // Layer the bright spark crack right onto the start of the rumble.
    this.playSpark(ctx, master, startAt + 0.005, useExternal);
  }

  /**
   * Play one short crackle burst: noise buffer -> highpass -> lowpass -> gain.
   * It is routed through the same master limiter and tracked like a thunder
   * source, so Mute, Pause, Finish, Restart and Dispose all handle it cleanly.
   */
  private playSpark(ctx: AudioContext, master: GainNode, startAt: number, hasExternalClip: boolean): void {
    if (this.sparkBuffers.length === 0) return;

    const buffer = this.sparkBuffers[Math.floor(Math.random() * this.sparkBuffers.length)];
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.9 + Math.random() * 0.25;

    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 1100 + Math.random() * 600;
    highpass.Q.value = 0.6;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 7200;
    lowpass.Q.value = 0.4;

    const length = buffer.duration / source.playbackRate.value;
    const peak = AUDIO_MIX.spark * (hasExternalClip ? 0.95 + Math.random() * 0.2 : 1.1);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, startAt + length);
    gain.gain.setValueAtTime(0, startAt + length + 0.004);

    source.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(master);

    const entry: ActiveSound = { source, gain, extraNodes: [highpass, lowpass], startAt };
    this.activeSounds.add(entry);
    source.onended = () => this.releaseSound(entry);
    source.start(startAt);
    source.stop(startAt + length + 0.05);
  }

  private releaseSound(entry: ActiveSound): void {
    try {
      entry.source.disconnect();
      entry.gain.disconnect();
      entry.extraNodes.forEach((node) => node.disconnect());
    } catch {
      // Nodes may already be torn down during context close.
    }
    this.activeSounds.delete(entry);
  }

  /** Scene end: drop queued thunder, fade rumbles and rain to silence. */
  finishScene(): void {
    this.started = false;
    this.paused = false;
    this.pendingPlayback = false;
    if (!this.ctx) return;

    this.stopActiveSounds(1.0);
    this.stopRain(0.25);
    this.stopWind(0.25);
  }

  private stopActiveSounds(fadeSeconds: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const end = now + Math.max(0.02, fadeSeconds);

    this.activeSounds.forEach(({ source, gain, startAt }) => {
      try {
        // A not-yet-started scheduled source cannot be "stopped at a past time".
        // Stopping it at its start time cancels it cleanly.
        if (typeof startAt === 'number' && startAt > now) {
          source.stop(startAt);
          return;
        }
        holdParam(gain.gain, now);
        gain.gain.linearRampToValueAtTime(0, end);
        source.stop(end + 0.03);
      } catch {
        // Source already ended or was never started.
      }
    });
  }

  private stopRain(fadeSeconds: number): void {
    const ctx = this.ctx;
    const rainGain = this.rainGain;
    if (!ctx || !rainGain) return;

    const now = ctx.currentTime;
    const end = now + Math.max(0.01, fadeSeconds);
    holdParam(rainGain.gain, now);
    rainGain.gain.linearRampToValueAtTime(0, end);

    const source = this.rainSource;
    if (source) {
      this.rainSource = null;
      try {
        source.stop(end + 0.02);
      } catch {
        // Source already ended.
      }
    }
  }

  private stopWind(fadeSeconds: number): void {
    const ctx = this.ctx;
    const windGain = this.windGain;
    if (!ctx || !windGain) return;

    const now = ctx.currentTime;
    const end = now + Math.max(0.01, fadeSeconds);
    holdParam(windGain.gain, now);
    windGain.gain.linearRampToValueAtTime(0, end);

    const source = this.windSource;
    if (source) {
      this.windSource = null;
      try { source.stop(end + 0.02); } catch { /* already ended */ }
    }
  }

  /** Stop every node and close the AudioContext. Safe to call more than once. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.started = false;
    this.paused = false;
    this.pendingPlayback = false;
    this.activeSounds.forEach(({ source, gain, extraNodes }) => {
      source.onended = null;
      try {
        source.stop();
        source.disconnect();
        gain.disconnect();
        extraNodes.forEach((node) => node.disconnect());
      } catch {
        // Context may already be closing.
      }
    });
    this.activeSounds.clear();

    if (this.rainSource) {
      const source = this.rainSource;
      this.rainSource = null;
      source.onended = null;
      try { source.stop(); source.disconnect(); } catch { /* closing */ }
    }
    if (this.windSource) {
      const source = this.windSource;
      this.windSource = null;
      source.onended = null;
      try { source.stop(); source.disconnect(); } catch { /* closing */ }
    }

    try {
      this.rainGain?.disconnect();
      this.windGain?.disconnect();
      this.master?.disconnect();
      this.limiter?.disconnect();
    } catch {
      // Already disconnected.
    }

    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    this.limiter = null;
    this.rainGain = null;
    this.windGain = null;
    this.rainBuffer = null;
    this.windBuffer = null;
    this.thunderBuffers = [];
    this.fallbackThunderBuffer = null;
    this.sparkBuffers = [];
    this.rawRain = null;
    this.rawThunders = [];

    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => undefined);
    }
  }
}
