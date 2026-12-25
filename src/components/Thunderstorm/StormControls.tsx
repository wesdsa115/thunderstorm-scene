import type { StormSettings, StormPresetId } from './settings';
import { STORM_PRESETS } from './settings';
import type { StormPhase } from './types';

interface Props {
  settings: StormSettings;
  open: boolean;
  phase: StormPhase;
  strikes: number;
  onChange(next: StormSettings): void;
  onToggleOpen(): void;
  onScreenshot(): void;
  onFullscreen(): void;
  isFullscreen: boolean;
}

function Slider({ label, hint, min, max, step, value, format, onChange }: {
  label: string; hint: string; min: number; max: number; step: number; value: number;
  format: (v: number) => string; onChange(v: number): void;
}) {
  return (
    <label className="storm-setting">
      <span className="storm-setting__row">
        <span>{label}</span>
        <output>{format(value)}</output>
      </span>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} aria-label={label} />
      <span className="storm-setting__hint">{hint}</span>
    </label>
  );
}

export function StormControls({ settings, open, phase, strikes, onChange, onToggleOpen, onScreenshot, onFullscreen, isFullscreen }: Props) {
  const set = (patch: Partial<StormSettings>) =>
    onChange({ ...settings, ...patch, preset: patch.preset ?? 'custom' });

  const applyPreset = (preset: StormPresetId) => {
    if (preset === 'custom') return;
    onChange({ ...settings, ...STORM_PRESETS[preset], preset });
  };

  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const mult = (v: number) => `${v.toFixed(2).replace(/\.?0+$/, '')}×`;

  return (
    <div className={`storm-controls-panel${open ? ' is-open' : ''}`}>
      <button type="button" className="storm-btn storm-btn--icon" onClick={onToggleOpen}
        aria-expanded={open} title="Storm settings (S)">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
          <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="15" cy="7" r="2" fill="currentColor" /><circle cx="9" cy="12" r="2" fill="currentColor" /><circle cx="17" cy="17" r="2" fill="currentColor" />
        </svg>
        <span>Storm</span>
        {anyCustom(settings) && <span className="storm-controls-panel__dot" aria-label="custom settings active" />}
      </button>

      {open && (
        <div className="storm-controls" role="dialog" aria-label="Storm settings">
          <div className="storm-controls__head">
            <strong>Storm settings</strong>
            <span className="storm-controls__stats" title="Lightning strikes this run">
              ⚡ {strikes} strike{strikes === 1 ? '' : 's'}
              {phase === 'running' ? ' · live' : phase === 'paused' ? ' · paused' : ''}
            </span>
          </div>

          <div className="storm-presets" role="group" aria-label="Presets">
            {(['calm', 'classic', 'severe'] as const).map((p) => (
              <button key={p} type="button" onClick={() => applyPreset(p)}
                aria-pressed={settings.preset === p}
                className={`storm-preset${settings.preset === p ? ' is-active' : ''}`}>
                {p === 'calm' && '🌦️ Calm'}{p === 'classic' && '⛈️ Classic'}{p === 'severe' && '🌩️ Severe'}
              </button>
            ))}
            {settings.preset === 'custom' && <span className="storm-preset is-active" aria-pressed="true">Custom</span>}
          </div>

          <Slider label="Rain amount" hint="How heavy the rain looks" min={0} max={1.5} step={0.05} value={settings.rain} format={pct} onChange={(v) => set({ rain: v })} />
          <Slider label="Lightning frequency" hint="More frequent = shorter gaps between strikes" min={0.2} max={2.2} step={0.1} value={settings.lightning} format={mult} onChange={(v) => set({ lightning: v })} />
          <Slider label="Wind" hint="Slants the rain and raises the wind sound" min={0} max={2} step={0.05} value={settings.wind} format={mult} onChange={(v) => set({ wind: v })} />
          <Slider label="Volume" hint="Overall sound level (Mute still works)" min={0} max={1} step={0.05} value={settings.volume} format={pct} onChange={(v) => set({ volume: v, preset: settings.preset })} />

          <label className="storm-toggle">
            <input type="checkbox" checked={settings.loop} onChange={(e) => set({ loop: e.target.checked, preset: settings.preset })} />
            <span>Loop storm <small>— restart automatically at 02:00</small></span>
          </label>
          <label className="storm-toggle">
            <input type="checkbox" checked={settings.flashSafe} onChange={(e) => set({ flashSafe: e.target.checked, preset: settings.preset })} />
            <span>Flash-safe mode <small>— softer lightning flashes</small></span>
          </label>

          <div className="storm-controls__actions">
            <button type="button" className="storm-btn storm-btn--small" onClick={onScreenshot}>📸 Screenshot</button>
            <button type="button" className="storm-btn storm-btn--small" onClick={onFullscreen}>
              {isFullscreen ? '⛶ Exit fullscreen' : '⛶ Fullscreen'}
            </button>
          </div>

          <p className="storm-controls__keys">
            <kbd>Space</kbd> play/pause · <kbd>R</kbd> restart · <kbd>M</kbd> mute · <kbd>S</kbd> settings · <kbd>F</kbd> fullscreen · drag scene to look around
          </p>
          <p className="storm-controls__note">Rain, wind &amp; volume apply live. Lightning frequency applies on next restart.</p>
        </div>
      )}
    </div>
  );
}

function anyCustom(s: StormSettings) {
  return s.preset === 'custom';
}
