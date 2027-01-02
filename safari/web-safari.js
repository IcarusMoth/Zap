// Only the installed extension can change Safari's local preferences.
(() => {
  'use strict';
  const api=globalThis.browser;
  api.runtime.onMessage.addListener((m,sender,answer)=>{
    if (m?.kind!=='preference' || sender.id!==api.runtime.id ||
        (sender.url && sender.url!==api.runtime.getURL('sponsor.html'))) return false;
    ZapNetwork.change(m.key,m.value).then(answer,()=>answer({ok:false}));
    return true;
  });
  const name='zap-web-data';
  const check=async()=>{
    const reply=await api.runtime.sendNativeMessage('com.zap.desktop',{v:1,webOnly:true}).catch(()=>null);
    await ZapNetwork.apply(reply?.ok?reply:null);
  };
  api.alarms.onAlarm.addListener(a=>{if(a.name===name) check().catch(()=>{});});
  api.alarms.get(name).then(active=>{
    if (!active) {
      api.alarms.create(name,{periodInMinutes:60});
      check().catch(()=>{});
    }
  }).catch(()=>{});
})();
