// Install local rules immediately. Slow or failed feed downloads never hold up user changes.
(() => {
  'use strict';
  const store=browser.storage.local, dnr=browser.declarativeNetRequest;
  const alarm='zap-mobile-feed',base=800000;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  let work=Promise.resolve(),checking;
  async function update(change,download) {
    const state=await store.get(['zapOptions','networkState','webFeed']);
    const options=ZapPrefs.normalize({...state.zapOptions,...change});
    const prior=state.webFeed;
    const web=download && ZapFeed.current(download) && (!ZapFeed.current(prior) || +download.version>+prior.version)
      ? download : ZapFeed.current(prior)?prior:null;
    const signature=[browser.runtime.getManifest().version,options.gpc,options.pixels,options.fingerprinting,
      options.threats,web?.version || ''];
    const writes={};
    const old=(await dnr.getDynamicRules()).filter(r=>r.id>=base && r.id<base+100);
    if (!same(signature,state.networkState?.signature) || old.length!==state.networkState?.count ||
        old.some(rule=>rule.id-base>=old.length)) {
      const rules=ZapWeb.networkRules(options);
      if (options.threats && web)
        for (let i=0;i<web.hosts.length;i+=400) rules.push({priority:5,action:{type:'block'},
          condition:{requestDomains:web.hosts.slice(i,i+400),resourceTypes:[
            'main_frame','sub_frame','script','xmlhttprequest','image','object','other']}});
      await dnr.updateDynamicRules({removeRuleIds:old.map(r=>r.id),
        addRules:rules.map((r,i)=>({...r,id:base+i}))});
      writes.networkState={signature,count:rules.length};
    }
    if (!same(options,state.zapOptions)) writes.zapOptions=options;
    if (web && web.version!==prior?.version) Object.assign(writes,{webFeed:web,readerMarkers:web.markers});
    if (!web && prior) await store.remove(['webFeed','readerMarkers']);
    if (Object.keys(writes).length) await store.set(writes);
    return {ok:true};
  }
  function enqueue(...args) {
    const result=work.then(()=>update(...args));
    work=result.catch(()=>{});
    return result;
  }
  async function refresh() {
    await enqueue();
    const now=Date.now(),last=(await store.get('mobileFeedCheck')).mobileFeedCheck || 0;
    if (last<=now && now-last<12*3600000) return;
    await store.set({mobileFeedCheck:now});
    const feed=await ZapFeed.download();
    await enqueue(null,feed);
  }
  function check() {
    if (!checking) checking=refresh().catch(()=>{}).finally(()=>{checking=null;});
    return checking;
  }
  browser.runtime.onMessage.addListener((m,sender)=>{
    if (m?.kind!=='preference' || sender.id!==browser.runtime.id ||
        sender.url!==browser.runtime.getURL('sponsor.html') || !ZapPrefs.valid(m.key,m.value)) return false;
    return enqueue({[m.key]:m.value}).catch(()=>({ok:false}));
  });
  browser.alarms.onAlarm.addListener(a=>{if (a.name===alarm) check();});
  browser.runtime.onInstalled.addListener(check);
  browser.runtime.onStartup.addListener(check);
  browser.alarms.get(alarm).then(active=>{
    // Waking the event page to answer a video message should not read the
    // cached feed or enumerate its thousands of domains.
    if (!active) {
      browser.alarms.create(alarm,{periodInMinutes:720});
      check();
    }
  });
})();
