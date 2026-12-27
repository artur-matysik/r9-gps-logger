export interface DisplayOptions {
  lapsByColor: boolean;
  removePitTime: boolean;
  autoAlignSessionDrift: boolean; // Rigidly align cross-day GPS drift between session & reference line
  minMovingSpeedKmH: number;
  lineWidth: number;          // User trajectory line width (px)
  refLineWidth: number;       // Reference line width (px)
  refLineOpacity: number;     // Reference line opacity (0.1 - 1.0)
  refLineStyle: 'solid' | 'dashed'; // Reference line stroke style
  refLineColor: string;       // Reference line color (hex, default #ffffff)
}

export const DEFAULT_DISPLAY_OPTIONS: DisplayOptions = {
  lapsByColor: false,
  removePitTime: true,
  autoAlignSessionDrift: true,
  minMovingSpeedKmH: 10,
  lineWidth: 4,
  refLineWidth: 3,
  refLineOpacity: 0.9,
  refLineStyle: 'dashed',
  refLineColor: '#ffffff',
};

const STORAGE_KEY = 'r9_display_options';

export function loadDisplayOptions(): DisplayOptions {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      return {
        lapsByColor: parsed.lapsByColor ?? DEFAULT_DISPLAY_OPTIONS.lapsByColor,
        removePitTime: parsed.removePitTime ?? DEFAULT_DISPLAY_OPTIONS.removePitTime,
        autoAlignSessionDrift: parsed.autoAlignSessionDrift ?? DEFAULT_DISPLAY_OPTIONS.autoAlignSessionDrift,
        minMovingSpeedKmH: parsed.minMovingSpeedKmH ?? DEFAULT_DISPLAY_OPTIONS.minMovingSpeedKmH,
        lineWidth: parsed.lineWidth ?? DEFAULT_DISPLAY_OPTIONS.lineWidth,
        refLineWidth: parsed.refLineWidth ?? DEFAULT_DISPLAY_OPTIONS.refLineWidth,
        refLineOpacity: parsed.refLineOpacity ?? DEFAULT_DISPLAY_OPTIONS.refLineOpacity,
        refLineStyle: parsed.refLineStyle === 'solid' ? 'solid' : DEFAULT_DISPLAY_OPTIONS.refLineStyle,
        refLineColor: parsed.refLineColor ?? DEFAULT_DISPLAY_OPTIONS.refLineColor,
      };
    }
  } catch (e) {
    console.error('Failed to load display options from localStorage', e);
  }
  return { ...DEFAULT_DISPLAY_OPTIONS };
}

export function saveDisplayOptions(options: DisplayOptions): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(options));
  } catch (e) {
    console.error('Failed to save display options to localStorage', e);
  }
}
