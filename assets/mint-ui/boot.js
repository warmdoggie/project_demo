(function () {
  const requested = new URLSearchParams(location.search).get('ui');
  let saved;
  try { saved = localStorage.getItem('frame.ui.version'); } catch { /* Private browsing may block storage. */ }
  const version = ['mint', 'classic'].includes(requested) ? requested : saved === 'classic' ? 'classic' : 'mint';
  if (requested === version) {
    try { localStorage.setItem('frame.ui.version', version); } catch { /* The URL still selects the version. */ }
  }
  document.documentElement.dataset.ui = version;
  if (version === 'classic') return;
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/assets/mint-ui/theme.css?v=20261111-conversation-center-1';
  document.head.append(style);
})();
