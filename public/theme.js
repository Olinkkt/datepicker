// Runs before the page is drawn, so a dark-mode choice never flashes white first. Light is the default;
// dark only when picked in the profile menu (app.js setTheme).
(() => {
  let dark = false;
  try {
    dark = localStorage.getItem('kdy-na-rande:theme') === 'dark';
  } catch {}
  if (!dark) return;
  document.documentElement.dataset.theme = 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#1b1517');
})();
