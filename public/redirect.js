// Old invite links pointed at the site root (/#/p/CODE); the app now lives at app.html.
const toApp = () => {
  if (/^#\/(p\/|kod)/.test(location.hash)) location.replace(`app.html${location.hash}`);
};
toApp();
addEventListener('hashchange', toApp);
