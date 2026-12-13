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
