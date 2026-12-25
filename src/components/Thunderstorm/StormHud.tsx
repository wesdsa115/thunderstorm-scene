import type { ReactNode } from 'react';
import { SCENE_DURATION } from './config';
import { clamp, formatTime } from './timeline';
import type { StormPhase } from './types';

interface StormHudProps {
  phase: StormPhase;
  elapsedSeconds: number;
  muted: boolean;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onRestart: () => void;
  controls?: ReactNode;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
      <path d="M7 4.8v14.4a1 1 0 0 0 1.52.85l11.2-7.2a1 1 0 0 0 0-1.7L8.52 3.95A1 1 0 0 0 7 4.8Z" fill="currentColor" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
      <rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
    </svg>
  );
}

function SoundIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
      <path d="M4 9.5v5h3.4l4.6 3.7V5.8L7.4 9.5H4Z" fill="currentColor" />
      <path d="M15.5 8.6a4.8 4.8 0 0 1 0 6.8M18.2 6a8.4 8.4 0 0 1 0 12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function MutedIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
      <path d="M4 9.5v5h3.4l4.6 3.7V5.8L7.4 9.5H4Z" fill="currentColor" />
      <path d="m16 9.4 5 5.2m0-5.2-5 5.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    </svg>
  );
}

function RestartIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
      <path d="M19.2 12a7.2 7.2 0 1 1-2.2-5.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M17.4 3.2v4.2h-4.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Lightweight transparent HUD: timer at top right, controls docked at the
 * bottom. It only re-renders when the phase, elapsed second or mute changes.
 */
export function StormHud({
  phase,
  elapsedSeconds,
  muted,
  onTogglePlay,
  onToggleMute,
  onRestart,
  controls,
}: StormHudProps) {
  const safeElapsed = clamp(elapsedSeconds, 0, SCENE_DURATION);
  const progress = (safeElapsed / SCENE_DURATION) * 100;

  const canTogglePlay = phase === 'ready' || phase === 'running' || phase === 'paused';
  const canRestart = canTogglePlay || phase === 'finished';
  const canMute = canTogglePlay || phase === 'finished';

  const playLabel = phase === 'running'
    ? 'Pause'
    : phase === 'finished'
      ? 'Finished'
      : 'Play';
  const playTitle = phase === 'running'
    ? 'Pause the scene and audio'
    : phase === 'paused'
      ? 'Resume the scene and audio'
      : phase === 'ready'
        ? 'Start the storm and unlock audio'
        : undefined;
  const statusText = phase === 'running'
    ? 'Live scene'
    : phase === 'paused'
      ? 'Paused'
      : phase === 'finished'
        ? 'Scene complete'
        : 'Ready when you are';

  return (
    <div className={`storm-hud storm-hud--${phase}`}>
      <header className="storm-hud__top">
        <div className="storm-hud__brand">
          <span className="storm-hud__mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none">
              <path d="M13.2 2.5 5.2 13.4h5.1l-1 8.1 8.5-11.2h-5.4l.8-7.8Z" fill="currentColor" />
            </svg>
          </span>
          <div>
            <p className="storm-hud__eyebrow">{statusText}</p>
            <h1 className="storm-hud__title">Thunderstorm</h1>
          </div>
        </div>

        <div
          className="storm-hud__timer-block"
          role="timer"
          aria-label={`Elapsed time ${formatTime(safeElapsed)} of 02:00`}
        >
          <span className="storm-hud__timer">{formatTime(safeElapsed)} / 02:00</span>
          <span className="storm-hud__track" aria-hidden="true">
            <span className="storm-hud__track-fill" style={{ width: `${progress}%` }} />
          </span>
        </div>
      </header>

      {phase === 'finished' ? (
        <p className="storm-hud__complete" role="status">
          The storm has passed. Press Restart to run it again.
        </p>
      ) : null}

      <footer className="storm-hud__bottom">
        <div className="storm-hud__dock" role="group" aria-label="Storm controls">
          <button
            type="button"
            className="storm-btn storm-btn--primary"
            onClick={onTogglePlay}
            disabled={!canTogglePlay}
            title={playTitle}
            aria-label={phase === 'running' ? 'Pause' : phase === 'paused' ? 'Resume play' : undefined}
          >
            {phase === 'running' ? <PauseIcon /> : <PlayIcon />}
            <span>{playLabel}</span>
          </button>

          <button
            type="button"
            className="storm-btn"
            onClick={onToggleMute}
            disabled={!canMute}
            aria-pressed={muted}
            title={muted ? 'Unmute thunder and rain' : 'Mute thunder and rain'}
          >
            {muted ? <MutedIcon /> : <SoundIcon />}
            <span>{muted ? 'Unmute' : 'Mute'}</span>
          </button>

          <button
            type="button"
            className="storm-btn"
            onClick={onRestart}
            disabled={!canRestart}
            title="Restart from 00:00"
          >
            <RestartIcon />
            <span>Restart</span>
          </button>
          {controls}
        </div>

        <p className="storm-hud__credit">
Developed by Wesley · React + TypeScript + Three.js · one renderer, one Points draw call, one pooled LineSegments buffer, Web Audio limiter.
        </p>
      </footer>
    </div>
  );
}
