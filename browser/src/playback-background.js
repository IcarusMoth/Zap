// Never let a page choose DNS names, duration or filesystem paths. The
// desktop checks its own opt-in preference before issuing a short lease.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  let pending, lastSuccess=0;
  const supported = /^https:\/\/(www\.)?(paramountplus|cbs)\.com\//;
  async function request(sender) {
    if (sender.id!==api.runtime.id || sender.tab?.id==null || sender.tab.incognito ||
        sender.frameId!==0 || !supported.test(sender.url)) return false;
    if (sender.tab.url && new URL(sender.url).origin!==new URL(sender.tab.url).origin) return false;
    if (api.declarativeNetRequest && typeof indexRules==='function' &&
        (await indexRules()).pauses.has(new URL(sender.url).hostname)) return false;
    const age=Date.now()-lastSuccess;
    if (age>=0 && age<25000) return true;
    if (!pending) pending=api.runtime.sendNativeMessage('com.zap.desktop',{v:1,playback:true})
      .then(reply=>{
        if (reply?.ok!==true) return false;
        lastSuccess=Date.now();
        return true;
      }).finally(()=>{pending=null;});
    return pending;
  }
  api.runtime.onMessage.addListener((message,sender,answer)=>{
    if (message?.kind!=='playerActive') return false;
    request(sender).then(ok=>answer({ok}),()=>answer({ok:false}));
    return true;
  });
})();
