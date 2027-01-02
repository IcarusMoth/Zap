// Top-level player tabs only. A closed or frozen document cannot keep
// temporary access alive. No content, video ID or page address is sent.
(() => {
  'use strict';
  if (window !== window.top || !/^https:\/\/(www\.)?(paramountplus|cbs)\.com$/.test(location.origin)) return;
  const api = globalThis.browser || globalThis.chrome;
  let timer, generation=0, suspended=false, lastRetry=-Infinity;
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
  // A sleeping browser may miss a renewal. If playback actually stalls on
  // return, recheck the same bounded lease instead of making a new exception.
  function stalled(event) {
    if (suspended || globalThis.ZapOptions?.compatibility===false || !event.isTrusted ||
        !(event.target instanceof HTMLMediaElement) || !event.target.isConnected ||
        event.target.ended || event.target.paused || event.target.seeking ||
        (event.type==='error' ? event.target.error?.code!==2 : event.target.readyState>=3)) return;
    const now=Date.now();
    if (now-lastRetry<30000) return;
    lastRetry=now;
    stop();
    renew(false);
  }
  window.addEventListener('stalled',stalled,true);
  window.addEventListener('error',stalled,true);
  window.addEventListener('pagehide',()=>{suspended=true;stop();});
  window.addEventListener('pageshow',event=>{if (event.persisted) {suspended=false;stop();renew();}});
  renew();
})();
