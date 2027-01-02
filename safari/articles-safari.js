// Only the toolbar can ask which site the per-site switch will affect.
(() => {
  'use strict';
  if (window.top !== window || !/^https?:$/.test(location.protocol) || !location.hostname) return;
  const api = globalThis.browser;
  const site = location.hostname;
  // Page and extension worlds can start in either order in WebKit.
  function signal() {
    if (globalThis.ZapOptions?.gpc) document.dispatchEvent(new Event('zap-privacy-enabled'));
  }
  document.addEventListener('zap-options-ready',signal,{once:true});
  document.addEventListener('zap-privacy-ready',signal,{once:true});
  globalThis.ZapStart?.().catch(()=>{});
  const key = 'articleOff:' + site;
  api.runtime.onMessage.addListener((message, sender, answer) => {
    if (!api.runtime.id || sender?.id !== api.runtime.id ||
        (sender.url && sender.url !== api.runtime.getURL('sponsor.html'))) return false;
    if (message?.kind === 'articleSite') {
      answer({site});
      return false;
    }
    if (message?.site !== site || (message.kind !== 'readerStatus' && message.kind !== 'openReader')) return false;
    const open = message.kind === 'openReader';
    const reply = value => answer(open ? {opened:value} : {available:value});
    api.storage.local.get(key).then(values => {
      const reader = globalThis.ZapArticles;
      const ready = values[key] !== true && reader?.available() === true;
      reply(ready && (!open || reader.openReader() === true));
    }).catch(() => reply(false));
    return true;
  });
  api.storage.local.get(key).then(values => {
    if (values[key] !== true) globalThis.ZapArticles.start();
  }).catch(() => {});
})();
