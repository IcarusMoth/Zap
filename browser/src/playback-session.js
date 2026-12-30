// Top-level player tabs only. A closed or frozen document cannot keep
// temporary access alive. No content, video ID or page address is sent.
(() => {
  'use strict';
  if (window !== window.top || !/^https:\/\/(www\.)?(paramountplus|cbs)\.com$/.test(location.origin)) return;
  const api = globalThis.browser || globalThis.chrome;
  let timer, generation=0;
  function stop() {
    generation++;
    clearTimeout(timer);
  }
  async function renew(retry=true) {
    const current=generation;
    let active=false;
    try {
      const result=await api.runtime.sendMessage({kind:'playerActive'});
      active=result?.ok===true;
    } catch { /* The previous permission will expire on its own. */ }
    if (current!==generation) return;
    // On a cold navigation the browser may still report the previous tab
    // URL. Retry once, then stop if desktop playback access isn't enabled.
    if (active) timer=setTimeout(renew,45000);
    else if (retry) timer=setTimeout(()=>renew(false),1500);
  }
  window.addEventListener('pagehide',stop);
  window.addEventListener('pageshow',event=>{if (event.persisted) {stop(); renew();}});
  renew();
})();
