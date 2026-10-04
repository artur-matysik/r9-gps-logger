/**
 * Utility for dynamically generating random distinct colors for per-lap telemetry visualization.
 */

/**
 * Converts HSL color values to a hex color string (#rrggbb).
 * @param h Hue in degrees (0 - 360)
 * @param s Saturation percentage (0 - 100)
 * @param l Lightness percentage (0 - 100)
 */
export function hslToHex(h: number, s: number, l: number): string {
  l /= 100;
  const a = (s * Math.min(l, 1 - l)) / 100;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

// In-memory cache for generated lap colors
const lapColorCache = new Map<number, string>();

/**
 * Returns a dynamically calculated distinct, vibrant color for any lap number or lap type.
 * Uses golden angle distribution (137.508°) across the 360° color wheel to ensure
 * consecutive laps are maximally distinct, vibrant on dark backgrounds, and never clash.
 * Pre-laps and Post-laps receive clean distinctive slate/silver tones.
 */
export function getLapColor(lapNumber: number, lapType?: 'regular' | 'pre-lap' | 'post-lap'): string {
  if (lapType === 'pre-lap' || lapNumber === 0 || (lapNumber < 0 && Math.abs(lapNumber) % 2 === 0)) {
    return '#94a3b8'; // Slate 400 (bright silvery slate for out/pre-laps)
  }
  if (lapType === 'post-lap' || (lapNumber < 0 && Math.abs(lapNumber) % 2 === 1)) {
    return '#64748b'; // Slate 500 (sleek darker slate for in/post-laps)
  }

  const num = Math.max(1, Math.round(lapNumber || 1));
  if (lapColorCache.has(num)) {
    return lapColorCache.get(num)!;
  }

  // Golden angle distribution for optimal hue dispersion across consecutive laps
  const hue = Math.round((num * 137.50776405 + 35) % 360);
  const saturation = 85;
  // Vary lightness slightly between consecutive laps for enhanced contrast
  const lightness = 54 + ((num % 3) * 6); // 54%, 60%, 66%
  const hex = hslToHex(hue, saturation, lightness);

  lapColorCache.set(num, hex);
  return hex;
}

/**
 * Converts a hex color string to rgba format with the specified opacity.
 */
export function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.replace('#', '');
  const r = parseInt(cleaned.substring(0, 2), 16) || 0;
  const g = parseInt(cleaned.substring(2, 4), 16) || 0;
  const b = parseInt(cleaned.substring(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
