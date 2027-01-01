// Only the toolbar can ask which site the per-site switch will affect.
(() => {
  'use strict';
  if (window.top !== window || !/^https?:$/.test(location.protocol) || !location.hostname) return;
  const api = globalThis.browser;
  const site = location.hostname;
  api.runtime.onMessage.addListener((message, sender, answer) => {
    if (message?.kind !== 'articleSite' || sender.id !== api.runtime.id) return false;
    answer({site});
    return false;
  });
  const key = 'articleOff:' + site;
  api.storage.local.get(key).then(values => {
    if (values[key] !== true) globalThis.ZapArticles.start();
  }).catch(() => {});
})();
