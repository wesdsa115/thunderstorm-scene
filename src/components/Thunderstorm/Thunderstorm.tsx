import { useCallback, useEffect, useRef, useState } from 'react';
import { ASSET_BASE, SCENE_DURATION, THUNDER_DELAY, LIFECYCLE } from './config';
import {
  disposeAssetBundle,
  loadStormAssets,
} from './assetLoader';
import { StormAudioEngine } from './audioEngine';
import { createStormEnvironment, type StormEnvironment } from './environment';
import { LightningSystem } from './lightningSystem';
import { RainSystem } from './rainSystem';
import { StormHud } from './StormHud';
import { StormOverlay } from './StormOverlay';
import { StormControls } from './StormControls';
import { loadSettings, saveSettings, type StormSettings } from './settings';
import {
  firstFlashDelay,
  flashEnergyAt,
  nextFlashGap,
  rainVisualLevelAt,
} from './timeline';

interface ThunderStrikePlan {
  flashAt: number;
  delay: number;
}

function buildThunderPlan(lightningFrequency = 1): ThunderStrikePlan[] {
  const plan: ThunderStrikePlan[] = [];
  let t = firstFlashDelay(lightningFrequency);
  while (t < LIFECYCLE.flashStopAt) {
    plan.push({
      flashAt: t,
      delay: THUNDER_DELAY.min + Math.random() * (THUNDER_DELAY.max - THUNDER_DELAY.min),
    });
    t += nextFlashGap(lightningFrequency);
  }
  return plan;
}
import type { StormPhase } from './types';
import './Thunderstorm.css';

interface StormController {
  /** Ready -> start, running -> pause, paused -> resume, finished -> no-op. */
  togglePlay(): void;
  restart(): void;
  setMuted(muted: boolean): void;
  applySettings(settings: StormSettings): void;
  /** Trigger an immediate extra lightning strike (when running). */
  strikeNow(): void;
  screenshot(): void;
}

interface TimelineState {
  /** True while the clock, rAF loop and finish timeout are active. */
  running: boolean;
  /** True after Pause, until Play resumes or Restart starts over. */
  paused: boolean;
  finished: boolean;
  /** Elapsed seconds captured when the loop stopped (used to resume). */
  elapsed: number;
  /** performance.now() minus elapsed at the start of the current run segment. */
  startMs: number;
  /** Elapsed seconds at which the next bolt may strike. */
  nextFlashAt: number;
  /** Precomputed flash times (seconds from scene start). */
  flashTimes: number[];
  /** Index into flashTimes for the next visual flash. */
  flashIndex: number;
}

/** Longest visual step; background tabs or GC pauses cannot teleport rain. */
const MAX_FRAME_DELTA = 0.05;

/**
 * Self-contained 2-minute thunderstorm scene.
 *
 * React owns only the HUD and the canvas host. All WebGL objects are created
 * inside one effect and disposed in its cleanup, so two mounts under StrictMode
 * never share contexts, GPU buffers or audio nodes.
 */
export function Thunderstorm() {
  const hostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<StormController | null>(null);
  const mutedRef = useRef(false);

  const [phase, setPhase] = useState<StormPhase>('loading');
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [needsAudioGesture, setNeedsAudioGesture] = useState(false);
  const [settings, setSettings] = useState<StormSettings>(() => loadSettings());
  const settingsRef = useRef(settings);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [strikes, setStrikes] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    const abort = new AbortController();

    // Everything below belongs to this effect invocation only.
    const audio = new StormAudioEngine(mutedRef.current);
    audio.setVolume(settingsRef.current.volume);
    audio.setWindLevel(settingsRef.current.wind);
    let environment: StormEnvironment | null = null;
    let rain: RainSystem | null = null;
    let lightning: LightningSystem | null = null;
    let assignedController: StormController | null = null;
    let removeResizeListeners: (() => void) | null = null;
    let removeUnlockListeners: (() => void) | null = null;

    let rafId: number | null = null;
    let finishTimer: number | null = null;
    let lastFrameMs: number | null = null;
    let lastUiSecond = -1;

    const timeline: TimelineState = {
      running: false,
      paused: false,
      finished: false,
      elapsed: 0,
      startMs: 0,
      nextFlashAt: Number.POSITIVE_INFINITY,
      flashTimes: [],
      flashIndex: 0,
    };

    const clearFinishTimer = () => {
      if (finishTimer !== null) {
        window.clearTimeout(finishTimer);
        finishTimer = null;
      }
    };

    const stopLoop = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastFrameMs = null;
    };

    /** Draw the calm, pre-Play, paused or post-finish frame without a loop. */
    const renderIdle = () => {
      if (!environment) return;
      environment.applyFlash(0);
      environment.render();
    };

    /** Arm the wall-clock finish timeout for the time left in the scene. */
    const armFinishTimer = (remainingSeconds: number) => {
      clearFinishTimer();
      finishTimer = window.setTimeout(() => {
        finishTimer = null;
        finishScene();
      }, Math.max(0, remainingSeconds) * 1000);
    };

    /** Called by the 120 s timeout and as a fallback from the frame loop. */
    const finishScene = () => {
      clearFinishTimer();
      stopLoop();
      if (!timeline.running) return;
      timeline.running = false;
      timeline.paused = false;
      timeline.finished = true;
      timeline.elapsed = SCENE_DURATION;

      // Final frame: no bolt, no rain, flash tint reset.
      lightning?.clear();
      rain?.setFade(0);
      renderIdle();
      audio.finishScene();

      lastUiSecond = SCENE_DURATION;
      if (!disposed) {
        setElapsed(SCENE_DURATION);
        if (settingsRef.current.loop) {
          // Loop: restart seamlessly.
          window.setTimeout(() => { if (!disposed) startScene(); }, 600);
        } else {
          setPhase('finished');
        }
      }
    };

    const tick = (now: number) => {
      rafId = null;
      if (disposed || !timeline.running || !environment || !rain || !lightning) return;

      const delta = lastFrameMs === null
        ? 0
        : Math.min(MAX_FRAME_DELTA, Math.max(0, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      // startMs is shifted on resume, so this is elapsed scene time that
      // excludes any time spent paused.
      const elapsedNow = Math.min(SCENE_DURATION, Math.max(0, (now - timeline.startMs) / 1000));

      // Trigger any visual flashes that are due. Audio for these was already
      // scheduled on the Web Audio clock at scene start, so thunder still plays
      // when the tab is in the background.
      while (
        timeline.flashIndex < timeline.flashTimes.length &&
        elapsedNow >= timeline.flashTimes[timeline.flashIndex]
      ) {
        const flashTime = timeline.flashTimes[timeline.flashIndex];
        const energy = flashEnergyAt(flashTime);
        // Only draw the bolt if we are close to its time; skip catch-up bursts.
        if (energy > 0 && elapsedNow - flashTime <= 0.5) {
          lightning?.trigger(settingsRef.current.flashSafe ? energy * 0.45 : energy);
          if (!disposed) setStrikes((n) => n + 1);
        }
        timeline.flashIndex += 1;
      }

      environment.update(delta);
      rain.update(delta);
      rain.setFade(rainVisualLevelAt(elapsedNow));

      const rawFlash = lightning.update(delta);
      const flashLevel = settingsRef.current.flashSafe ? rawFlash * 0.4 : rawFlash;
      environment.applyFlash(flashLevel);
      environment.render();

      // Only re-render React once per second, not once per frame.
      const wholeSecond = Math.min(SCENE_DURATION, Math.floor(elapsedNow));
      if (wholeSecond !== lastUiSecond) {
        lastUiSecond = wholeSecond;
        setElapsed(wholeSecond);
      }

      if (elapsedNow >= SCENE_DURATION) {
        finishScene();
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    /** Start over from 00:00 (used by both Play on ready and Restart). */
    const startScene = () => {
      if (disposed || !environment || !rain || !lightning) return;

      // unlock() MUST stay synchronous inside this click handler so the
      // browser treats AudioContext creation/resume as a user gesture.
      audio.unlock();

      clearFinishTimer();
      stopLoop();

      const thunderPlan = buildThunderPlan(settingsRef.current.lightning);
      if (!disposed) setStrikes(0);
      timeline.flashTimes = thunderPlan.map((item) => item.flashAt);
      timeline.flashIndex = 0;

      audio.startScene(thunderPlan);

      timeline.running = true;
      timeline.paused = false;
      timeline.finished = false;
      timeline.elapsed = 0;
      timeline.startMs = performance.now();
      timeline.nextFlashAt = Number.POSITIVE_INFINITY;

      lightning.clear();
      rain.reset();
      environment.applyFlash(0);

      lastFrameMs = null;
      lastUiSecond = -1;
      setElapsed(0);
      setPhase('running');

      // A timeout (not rAF) ends the scene at exactly 120 s, even if rendering
      // stalls or the tab is hidden. finishScene is idempotent.
      armFinishTimer(SCENE_DURATION);
      rafId = requestAnimationFrame(tick);
    };

    /**
     * Freeze the scene: capture elapsed time, stop the render loop and finish
     * timeout, clear any active flash, and suspend the AudioContext so rain,
     * rumbles and sparks hold at the exact same moment.
     */
    const pauseScene = () => {
      if (disposed || !timeline.running || !environment || !rain || !lightning) return;

      const elapsedNow = Math.min(
        SCENE_DURATION,
        Math.max(0, (performance.now() - timeline.startMs) / 1000),
      );
      if (elapsedNow >= SCENE_DURATION) {
        finishScene();
        return;
      }

      timeline.elapsed = elapsedNow;
      timeline.running = false;
      timeline.paused = true;

      clearFinishTimer();
      stopLoop();
      audio.pauseScene();

      // A lightning flash is a brief transient, so end it cleanly at the
      // paused frame instead of leaving a frozen bright sky.
      lightning.clear();
      renderIdle();

      const wholeSecond = Math.min(SCENE_DURATION, Math.floor(elapsedNow));
      lastUiSecond = wholeSecond;
      setElapsed(wholeSecond);
      setPhase('paused');
    };

    /** Continue from the frozen elapsed time without losing pause duration. */
    const resumeScene = () => {
      if (disposed || !timeline.paused || timeline.finished) return;
      if (!environment || !rain || !lightning) return;

      // Play/Resume is a user gesture, so this can also resume a context that
      // the browser suspended on its own.
      audio.unlock();
      audio.resumeScene();

      timeline.running = true;
      timeline.paused = false;
      timeline.startMs = performance.now() - timeline.elapsed * 1000;

      lastFrameMs = null;
      renderIdle();
      setPhase('running');

      // Only the remaining part of the 2 minutes is scheduled.
      armFinishTimer(SCENE_DURATION - timeline.elapsed);
      rafId = requestAnimationFrame(tick);
    };

    const togglePlay = () => {
      if (timeline.running) {
        pauseScene();
      } else if (timeline.paused) {
        resumeScene();
      } else if (!timeline.finished) {
        startScene();
      }
    };

    void (async () => {
      const assets = await loadStormAssets(
        ASSET_BASE,
        (ratio) => {
          if (!disposed) setProgress(ratio);
        },
        abort.signal,
      );

      // Unmounted while files were loading (StrictMode's first pass does this).
      if (disposed) {
        disposeAssetBundle(assets);
        return;
      }

      try {
        environment = createStormEnvironment(host, assets);
        rain = new RainSystem();
        rain.setAmount(settingsRef.current.rain);
        rain.setWind(settingsRef.current.wind);
        lightning = new LightningSystem(environment.scene, (delaySeconds) => {
          audio.scheduleThunder(delaySeconds);
        });
        environment.scene.add(rain.points);

        // Drag-to-look: pointer drag on the canvas rotates the view a little.
        let dragging = false; let lastX = 0; let lastY = 0; let yaw = 0; let pitch = 0;
        const canvas = environment.renderer.domElement;
        canvas.style.touchAction = 'none';
        const onDown = (e: PointerEvent) => { dragging = true; lastX = e.clientX; lastY = e.clientY; canvas.setPointerCapture(e.pointerId); };
        const onMove = (e: PointerEvent) => {
          if (!dragging) return;
          const dx = e.clientX - lastX; const dy = e.clientY - lastY;
          lastX = e.clientX; lastY = e.clientY;
          yaw = Math.max(-35, Math.min(35, yaw + dx * 0.12));
          pitch = Math.max(-16, Math.min(20, pitch - dy * 0.1));
          environment?.setLookOffset(yaw, pitch);
          if (!timeline.running) renderIdle();
        };
        const onUp = () => { dragging = false; };
        const onDbl = () => { yaw = 0; pitch = 0; environment?.setLookOffset(0, 0); if (!timeline.running) renderIdle(); };
        canvas.addEventListener('pointerdown', onDown);
        canvas.addEventListener('pointermove', onMove);
        canvas.addEventListener('pointerup', onUp);
        canvas.addEventListener('pointercancel', onUp);
        canvas.addEventListener('dblclick', onDbl);
        const removeLook = () => {
          canvas.removeEventListener('pointerdown', onDown);
          canvas.removeEventListener('pointermove', onMove);
          canvas.removeEventListener('pointerup', onUp);
          canvas.removeEventListener('pointercancel', onUp);
          canvas.removeEventListener('dblclick', onDbl);
        };
        void removeLook;

        audio.setSourceAudio(assets.audio);
        audio.setMuted(mutedRef.current);

        if (disposed) {
          lightning.dispose();
          rain.dispose();
          environment.dispose();
          return;
        }

        // Window resize covers browser chrome; ResizeObserver also covers
        // layout changes when the component is embedded in a sized parent.
        const onResize = () => {
          if (disposed || !environment) return;
          environment.resize();
          // Redraw the still frame when ready, paused or finished.
          if (!timeline.running) renderIdle();
        };
        window.addEventListener('resize', onResize);
        let resizeObserver: ResizeObserver | null = null;
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(onResize);
          resizeObserver.observe(host);
        }
        removeResizeListeners = () => {
          window.removeEventListener('resize', onResize);
          resizeObserver?.disconnect();
          resizeObserver = null;
          removeLook();
        };

        setProgress(1);

        assignedController = {
          togglePlay,
          restart: startScene,
          setMuted: (nextMuted: boolean) => {
            audio.setMuted(nextMuted);
          },
          applySettings: (next: StormSettings) => {
            audio.setVolume(next.volume);
            audio.setWindLevel(next.wind);
            rain?.setAmount(next.rain);
            rain?.setWind(next.wind);
            if (!timeline.running) renderIdle();
          },
          strikeNow: () => {
            if (!timeline.running || !lightning) return;
            audio.unlock();
            lightning.trigger(settingsRef.current.flashSafe ? 0.45 : 1);
            setStrikes((n) => n + 1);
          },
          screenshot: () => {
            if (!environment) return;
            try {
              const url = environment.captureFrame();
              const a = document.createElement('a');
              a.href = url;
              a.download = `thunderstorm-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
              a.click();
            } catch { /* canvas tainted or unavailable */ }
          },
        };
        controllerRef.current = assignedController;

        // Auto-start the scene as soon as assets are ready.
        startScene();

        // Browsers may block audio until a user gesture. Unlock on the first one.
        const unlockOnGesture = () => {
          audio.unlock();
          if (!disposed) setNeedsAudioGesture(false);
        };
        window.addEventListener('pointerdown', unlockOnGesture, { once: true });
        window.addEventListener('keydown', unlockOnGesture, { once: true });
        removeUnlockListeners = () => {
          window.removeEventListener('pointerdown', unlockOnGesture);
          window.removeEventListener('keydown', unlockOnGesture);
        };

        // Show the prompt only if the browser blocked autoplay.
        if (!disposed) setNeedsAudioGesture(audio.isSuspended());
      } catch (error) {
        if (disposed) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unknown WebGL error.');
        setPhase('error');
      }
    })();

    return () => {
      disposed = true;
      abort.abort();
      clearFinishTimer();
      stopLoop();
      removeResizeListeners?.();
      removeUnlockListeners?.();

      timeline.running = false;
      timeline.paused = false;
      if (assignedController && controllerRef.current === assignedController) {
        controllerRef.current = null;
      }

      // Stop WebGL work before releasing the audio context.
      lightning?.dispose();
      if (rain) {
        rain.points.removeFromParent();
        rain.dispose();
      }
      environment?.dispose(); // geometries, materials, textures, renderer, context

      // Cancels queued thunder, fades/stops sources and closes the AudioContext.
      audio.dispose();
    };
  }, []);

  const handleTogglePlay = useCallback(() => {
    controllerRef.current?.togglePlay();
  }, []);

  const handleRestart = useCallback(() => {
    controllerRef.current?.restart();
  }, []);

  const handleToggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    controllerRef.current?.setMuted(next);
  }, []);

  const handleSettingsChange = useCallback((next: StormSettings) => {
    settingsRef.current = next;
    setSettings(next);
    saveSettings(next);
    controllerRef.current?.applySettings(next);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await rootRef.current?.requestFullscreen();
    } catch { /* not allowed */ }
  }, []);

  // Fullscreen state + keyboard shortcuts.
  useEffect(() => {
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.code === 'Space') { e.preventDefault(); controllerRef.current?.togglePlay(); }
      else if (e.key === 'r' || e.key === 'R') controllerRef.current?.restart();
      else if (e.key === 'm' || e.key === 'M') handleToggleMute();
      else if (e.key === 's' || e.key === 'S') setControlsOpen((o) => !o);
      else if (e.key === 'f' || e.key === 'F') void toggleFullscreen();
      else if (e.key === 'l' || e.key === 'L') controllerRef.current?.strikeNow();
      else if (e.key === 'Escape') setControlsOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('fullscreenchange', onFs); window.removeEventListener('keydown', onKey); };
  }, [handleToggleMute, toggleFullscreen]);

  return (
    <section
      ref={rootRef}
      className={`storm storm--${phase}`}
      aria-label="Thunderstorm scene"
      aria-busy={phase === 'loading'}
    >
      <div ref={hostRef} className="storm__canvas-host" />
      <div className="storm__vignette" aria-hidden="true" />
      {needsAudioGesture && phase !== 'paused' ? (
        <div className="storm__audio-prompt" role="status" aria-live="polite">
          Click screen to play audio
        </div>
      ) : null}

      <StormHud
        phase={phase}
        elapsedSeconds={elapsed}
        muted={muted}
        onTogglePlay={handleTogglePlay}
        onToggleMute={handleToggleMute}
        onRestart={handleRestart}
        controls={(
          <StormControls
            settings={settings}
            open={controlsOpen}
            phase={phase}
            strikes={strikes}
            onChange={handleSettingsChange}
            onToggleOpen={() => setControlsOpen((o) => !o)}
            onScreenshot={() => controllerRef.current?.screenshot()}
            onFullscreen={() => void toggleFullscreen()}
            isFullscreen={isFullscreen}
          />
        )}
      />

      <StormOverlay phase={phase} progress={progress} errorMessage={errorMessage} />
    </section>
  );
}
