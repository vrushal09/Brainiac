// Apply theme and density before first paint to avoid a flash. External file so the
// Content-Security-Policy can forbid inline scripts.
(function () {
  try {
    var t = localStorage.getItem('brainiac.theme') || 'system';
    var dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#111214' : '#ffffff');
    document.documentElement.dataset.density = localStorage.getItem('brainiac.density') || 'compact';
  } catch {
    // Storage unavailable (private mode): fall back to CSS defaults.
  }
})();
