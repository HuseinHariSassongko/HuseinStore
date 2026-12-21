(function () {
  try {
    var stored = null;
    try {
      stored = window.localStorage.getItem('lg-theme');
    } catch (e) {
      stored = null;
    }
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = stored === 'dark' || stored === 'light' ? stored : prefersDark ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#080808' : '#F5F5F2');
  } catch (e) {
    document.documentElement.dataset.theme = 'light';
  }
})();
