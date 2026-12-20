/**
 * Shared theme for the landing pages — one source of truth.
 * - Applies saved choice, else follows the OS (prefers-color-scheme)
 * - Follows OS changes LIVE until the user picks a side themselves
 * - Keeps every theme icon + drawer label in sync (nav + drawer)
 * - Optional hook: set window.uqThemeHook before/after load to react (e.g. waves)
 */
(function () {
  const KEY = 'uq-theme';
  const root = document.documentElement;
  const mq = matchMedia('(prefers-color-scheme: light)');
  const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

  const apply = t => {
    root.setAttribute('data-theme', t);
    document.querySelectorAll('.theme-btn i, .d-theme i').forEach(i =>
      i.className = t === 'light' ? 'bi bi-sun-fill' : 'bi bi-moon-fill');
    document.querySelectorAll('.d-theme span').forEach(s =>
      s.textContent = t === 'light' ? 'Light mode' : 'Dark mode');
    if (window.uqThemeHook) { try { window.uqThemeHook(t); } catch { /* ignore */ } }
  };
  window.uqApplyTheme = apply;
  window.uqToggleTheme = () => {
    const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
    apply(next);
  };

  apply(saved() || (mq.matches ? 'light' : 'dark'));
  mq.addEventListener('change', e => { if (!saved()) apply(e.matches ? 'light' : 'dark'); });
  document.addEventListener('click', e => {
    if (e.target.closest('.theme-btn, .d-theme')) window.uqToggleTheme();
  });
})();
