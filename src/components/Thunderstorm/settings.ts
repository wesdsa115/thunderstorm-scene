export type StormPresetId = 'calm' | 'classic' | 'severe' | 'custom';

export interface StormSettings {
  preset: StormPresetId;
  /** 0–1.5 multiplier on visible rain amount/opacity. */
  rain: number;
  /** 0.2–2.2 multiplier on lightning frequency (higher = more frequent). */
  lightning: number;
  /** 0–2 wind strength multiplier (rain slant + wind audio). */
  wind: number;
  /** 0–1 master volume (mute still overrides). */
  volume: number;
  /** Restart automatically at 02:00. */
  loop: boolean;
  /** Cap flash brightness for photosensitive viewers. */
  flashSafe: boolean;
}

export const DEFAULT_SETTINGS: StormSettings = {
  preset: 'classic',
  rain: 1,
  lightning: 1,
  wind: 1,
  volume: 1,
  loop: false,
  flashSafe: false,
};

export const STORM_PRESETS: Record<Exclude<StormPresetId, 'custom'>, Omit<StormSettings, 'preset' | 'loop' | 'flashSafe'>> = {
  calm: { rain: 0.55, lightning: 0.45, wind: 0.6, volume: 0.8 },
  classic: { rain: 1, lightning: 1, wind: 1, volume: 1 },
  severe: { rain: 1.4, lightning: 1.9, wind: 1.7, volume: 1 },
};

export const SETTINGS_STORAGE_KEY = 'thunderstorm-settings-v1';

export function loadSettings(): StormSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<StormSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: StormSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode etc. — settings just won't persist.
  }
}
