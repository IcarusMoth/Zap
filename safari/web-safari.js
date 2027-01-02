// Some WebKit versions reject custom request headers or complex expressions.
// Apply each independent family separately. Keep the picker and privacy
// controls usable even when an individual DNR feature is unavailable.
(() => {
  'use strict';
  const api=globalThis.browser, dnr=api.declarativeNetRequest, store=api.storage.local;
  const alarm='zap-web-data-v2';
  let pending=Promise.resolve();
  function enqueue(fn) {
    const result=pending.then(fn);
    pending=result.catch(()=>{});
    return result;
  }
  async function install(options,web) {
    const installed=await dnr.getDynamicRules();
    const rejected=[];
    let count=0;
    async function set(name,base,rules) {
      const removeRuleIds=installed.filter(r=>r.id>=base && r.id<base+100).map(r=>r.id);
      const addRules=rules.map((r,i)=>({...r,id:base+i}));
      if (!addRules.length && !removeRuleIds.length) return;
      try {
        await dnr.updateDynamicRules({removeRuleIds,addRules});
        count+=addRules.length;
      } catch (error) {
        if (removeRuleIds.length) await dnr.updateDynamicRules({removeRuleIds,addRules:[]});
        rejected.push(name);
      }
    }
    const header={priority:1,action:{type:'modifyHeaders',
      requestHeaders:[{header:'Sec-GPC',operation:'set',value:'1'}]},
      condition:{urlFilter:'|http',resourceTypes:['main_frame','sub_frame','xmlhttprequest','script','image','media','stylesheet','font','other']}};
    await set('GPC header',800000,options.gpc?[header]:[]);
    await set('Tracking',800100,ZapWeb.networkRules({...options,gpc:false})
      .filter(r=>r.condition.urlFilter).map(r=>({...r,condition:{...r.condition,
        resourceTypes:r.condition.resourceTypes.filter(t=>t!=='ping')}})));
    const threats=[];
    if (options.threats && web) {
      for(let i=0;i<web.hosts.length;i+=400) threats.push({priority:5,action:{type:'block'},
        condition:{requestDomains:web.hosts.slice(i,i+400),
          resourceTypes:['main_frame','sub_frame','script','xmlhttprequest','image','other']}});
    }
    await set('Threats',800200,threats);
    await store.set({networkState:{count,rejected}});
  }
  async function update(change,refresh=false) {
    const state=await store.get(['zapOptions','webFeed','networkState']);
    let web=state.webFeed;
    if (refresh) {
      try {
        const result=await api.runtime.sendNativeMessage('com.zap.desktop',{v:1,webOnly:true});
        if (result?.ok) web=result.web;
      } catch {}
    }
    const age=Date.now()/1000-Number(web?.version);
    if (!(age>=-3600 && age<=864000 && Array.isArray(web?.hosts) && web.hosts.length<=8000 &&
      web.hosts.every(h=>ZapPolicy.learnableSite(h)) && Array.isArray(web.markers) && web.markers.length<=48 &&
      web.markers.every(m=>typeof m==='string' && /^[a-z0-9-]{6,64}$/.test(m)))) web=null;
    const options=ZapPrefs.normalize({...state.zapOptions,...change});
    const changed=web?.version!==state.webFeed?.version;
    if (changed || change || !state.networkState?.rejected || !refresh) {
      try {await install(options,web);}
      catch {
        if (change && ['pixels','gpc','threats','fingerprinting'].some(k=>k in change)) throw Error('Network');
        await store.set({networkState:{count:0,rejected:['Network rules']}});
      }
    }
    if (!web && state.webFeed) await store.remove(['webFeed','readerMarkers']);
    const writes={};
    if (web && changed) Object.assign(writes,{webFeed:web,readerMarkers:web.markers});
    if (change || !state.zapOptions) writes.zapOptions=options;
    if (Object.keys(writes).length) await store.set(writes);
    return {ok:true};
  }
  api.runtime.onMessage.addListener((m,sender,answer)=>{
    if (m?.kind!=='preference' || sender.id!==api.runtime.id ||
        (sender.url && sender.url!==api.runtime.getURL('sponsor.html')) || !ZapPrefs.valid(m.key,m.value)) return false;
    enqueue(()=>update({[m.key]:m.value})).then(answer,()=>answer({ok:false}));
    return true;
  });
  const check=()=>enqueue(()=>update(null,true));
  api.alarms.onAlarm.addListener(a=>{if(a.name===alarm) check();});
  api.runtime.onInstalled?.addListener(()=>{check();});
  api.runtime.onStartup?.addListener(()=>{enqueue(()=>update(null));});
  api.alarms.get(alarm).then(active=>{
    if (!active) {
      api.alarms.create(alarm,{periodInMinutes:60});
      check();
    }
  }).catch(()=>{});
})();
