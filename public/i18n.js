// The app is English only (the text lives in data-en attributes and in t('…', 'English')), and this
// file also runs the light / dark theme switch. Loaded with `defer` before the page scripts.
(() => {
  window.LANG = 'en';
  document.documentElement.lang = 'en';
  // The server reads this cookie to pick the language of its error messages.
  document.cookie = 'ou_lang=en; path=/; max-age=31536000; samesite=lax';
  localStorage.removeItem('oneupload.lang');

  /** t('മലയാളം', 'English') → the English text. */
  window.t = (ml, en) => en;

  document.querySelectorAll('[data-en]').forEach((el) => (el.innerHTML = el.dataset.en));
  document.querySelectorAll('[data-en-ph]').forEach((el) => (el.placeholder = el.dataset.enPh));

  // Theme: "light" (default) or "dark", remembered on this device.
  const KEY = 'oneupload.theme';
  const mark = () => {
    const now = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    document.querySelectorAll('[data-theme-set]').forEach((b) => b.classList.toggle('on', b.dataset.themeSet === now));
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', now === 'dark' ? '#0b1220' : '#ffffff');
  };
  window.setTheme = (next) => {
    const theme = next === 'dark' ? 'dark' : 'light';
    localStorage.setItem(KEY, theme);
    document.documentElement.dataset.theme = theme;
    mark();
    window.dispatchEvent(new CustomEvent('themechange', { detail: theme }));
  };
  document.querySelectorAll('[data-theme-set]').forEach((b) => b.addEventListener('click', () => window.setTheme(b.dataset.themeSet)));
  mark();
})();
