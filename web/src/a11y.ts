/** Device-local display preferences shared by UQ, Stage TV and Stage phones. */
export const TEXT_SCALES: [string, string][] = [
  ['90', 'Small'],
  ['100', 'Default'],
  ['110', 'Large'],
  ['125', 'XL'],
  ['140', 'XXL'],
];

export function textScale(): string {
  return localStorage.getItem('uq-text-scale') ?? '100';
}

/** Scales every rem-based font size (root %) and vw-based headline (--uq-text-scale). */
export function applyTextScale(v: string, save = true) {
  const n = Number(v) || 100;
  if (save) localStorage.setItem('uq-text-scale', String(n));
  const root = document.documentElement;
  root.style.fontSize = n === 100 ? '' : `${n}%`;
  root.style.setProperty('--uq-text-scale', String(n / 100));
}

export function highContrast(): boolean {
  return localStorage.getItem('uq-a11y-contrast') === '1';
}

export function applyHighContrast(on: boolean, save = true) {
  if (save) localStorage.setItem('uq-a11y-contrast', on ? '1' : '0');
  document.documentElement.classList.toggle('a11y-contrast', on);
}

/** The old "Larger text" switch becomes the Large text size. */
export function migrateLegacyTextToggle() {
  if (localStorage.getItem('uq-a11y-text') === '1' && textScale() === '100') {
    localStorage.setItem('uq-text-scale', '110');
  }
  localStorage.removeItem('uq-a11y-text');
}

/* Stage TV keeps its own display prefs so a host browser's UQ prefs survive opening the TV. */
const TV_SCALE = 'uq-tv-text-scale';
const TV_CONTRAST = 'uq-tv-a11y-contrast';

export function tvTextScale(): string {
  migrateLegacyTextToggle();
  return localStorage.getItem(TV_SCALE) ?? textScale();
}

export function tvHighContrast(): boolean {
  const v = localStorage.getItem(TV_CONTRAST);
  return v === null ? highContrast() : v === '1';
}

export function saveTvDisplay(scale: string, contrast: boolean) {
  localStorage.setItem(TV_SCALE, scale);
  localStorage.setItem(TV_CONTRAST, contrast ? '1' : '0');
}

export function restoreDeviceDisplay() {
  applyTextScale(textScale(), false);
  applyHighContrast(highContrast(), false);
}

/* Stage TV colour theme — device-local, like TV Text Size.
   'auto' follows the OS light/dark preference, falling back to time-of-day
   (light 07:00–19:00) on devices without prefers-color-scheme support. */
export type StageThemePref = 'dark' | 'light' | 'auto';
const TV_THEME = 'uq-tv-theme';

export function tvTheme(): StageThemePref {
  const v = localStorage.getItem(TV_THEME);
  return v === 'light' || v === 'auto' ? v : 'dark';
}

export function saveTvTheme(t: StageThemePref) {
  localStorage.setItem(TV_THEME, t);
}

export function resolveTvTheme(t: StageThemePref): 'dark' | 'light' {
  if (t !== 'auto') return t;
  try {
    if (window.matchMedia?.('(prefers-color-scheme: light)').matches) return 'light';
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  } catch { /* ignore */ }
  const h = new Date().getHours();
  return h >= 7 && h < 19 ? 'light' : 'dark';
}
