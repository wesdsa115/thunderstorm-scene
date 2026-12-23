import { clamp01 } from './timeline';
import type { StormPhase } from './types';

interface StormOverlayProps {
  phase: StormPhase;
  progress: number;
  errorMessage: string | null;
}

/** Minimal loading progress card, plus a readable error card if WebGL fails. */
export function StormOverlay({ phase, progress, errorMessage }: StormOverlayProps) {
  if (phase === 'error') {
    return (
      <div className="storm-overlay" role="alert">
        <div className="storm-overlay__card">
          <span className="storm-overlay__icon storm-overlay__icon--warn" aria-hidden="true">!</span>
          <p className="storm-overlay__eyebrow">Scene unavailable</p>
          <h2 className="storm-overlay__title">The storm could not start</h2>
          <p className="storm-overlay__text">
            WebGL is required. Enable hardware acceleration or try another browser.
          </p>
          {errorMessage ? <p className="storm-overlay__detail">{errorMessage}</p> : null}
        </div>
      </div>
    );
  }

  if (phase !== 'loading') return null;

  const ratio = clamp01(progress);
  const percent = Math.round(ratio * 100);

  return (
    <div className="storm-overlay" role="status" aria-live="polite">
      <div className="storm-overlay__card">
        <span className="storm-overlay__icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none">
            <path d="M13.2 2.5 5.2 13.4h5.1l-1 8.1 8.5-11.2h-5.4l.8-7.8Z" fill="currentColor" />
          </svg>
        </span>
        <p className="storm-overlay__eyebrow">Preparing the scene</p>
        <h2 className="storm-overlay__title">Gathering the storm</h2>
        <div
          className="storm-overlay__progress"
          role="progressbar"
          aria-label="Loading storm assets"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span className="storm-overlay__progress-fill" style={{ width: `${percent}%` }} />
        </div>
        <p className="storm-overlay__meta">Loading assets · {percent}%</p>
      </div>
    </div>
  );
}
