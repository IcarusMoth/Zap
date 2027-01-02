// Small, independently managed range. Changes are submitted in one DNR transaction.
(() => {
  'use strict';
  const api=globalThis.browser || globalThis.chrome, dnr=api.declarativeNetRequest;
  const store=api.storage.local, first=800000, last=800400, rescue=810000, max=16;
  const native='com.zap.desktop', alarm='zap-media-retry-';
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const owned=r=>r.id>=first && r.id<last;
  const temporary=r=>r.id>=rescue && r.id<rescue+max;
  let chain=Promise.resolve();
  function serialized(fn) {
    const done=chain.then(fn);
    chain=done.catch(()=>{});
    return done;
  }
  function rules(options,feed) {
    const out=ZapWeb.networkRules(options);
    if (options.threats && Array.isArray(feed?.hosts) && feed.hosts.length<=8000 &&
        feed.hosts.every(h=>ZapPolicy.learnableSite(h))) {
      for (let i=0;i<feed.hosts.length;i+=400) {
        out.push({priority:5, action:{type:'block'}, condition:{
          requestDomains:feed.hosts.slice(i,i+400),
          resourceTypes:['main_frame','sub_frame','script','xmlhttprequest','image','object','other']}});
      }
    }
    return out.map((r,i)=>({...r,id:first+i}));
  }
  async function install(options,web,stored,existing) {
    const signature=[api.runtime.getManifest().version,options.pixels,options.gpc,
      options.fingerprinting,options.threats,web?.version||''];
    const old=(existing || await dnr.getDynamicRules()).filter(owned);
    const current=stored.networkState;
    if (same(current?.signature,signature) && old.length===current.count &&
        old.every(r=>r.id-first<current.count)) return;
    const addRules=rules(options,web);
    await dnr.updateDynamicRules({removeRuleIds:old.map(r=>r.id),addRules});
    await store.set({networkState:{signature,count:addRules.length}});
  }
  function current(feed) {
    const age=Date.now()/1000-Number(feed?.version);
    return age>=-3600 && age<=864000 ? feed : null;
  }
  async function apply(data) {
    const stored=await store.get(['networkState','zapOptions','pendingPrefs','webFeed']);
    const feed=data?.web || stored.webFeed;
    const web=current(feed);
    const pending=stored.pendingPrefs || {};
    const write={};
    if (data && Object.keys(pending).length) {
      const result=await api.runtime.sendNativeMessage(native,{v:1,preferences:pending});
      if (!result?.ok) throw Error('Pending settings');
      data.preferences=result.preferences;
      write.pendingPrefs={};
    }
    const options=ZapPrefs.normalize(data?.preferences || stored.zapOptions);
    await install(options,web,stored);
    if (feed && !web) await store.remove(['webFeed','readerMarkers']);
    if (stored.zapOptions?.compatibility && !options.compatibility && dnr.getSessionRules) await expire(null);
    if (!same(stored.zapOptions,options)) write.zapOptions=options;
    if (data?.web && web && stored.webFeed?.version!==web.version) {
      write.webFeed=web;
      write.readerMarkers=web.markers;
    }
    if (Object.keys(write).length) await store.set(write);
  }
  async function change(key,value) {
    if (!ZapPrefs.valid(key,value)) throw Error('Setting');
    const stored=await store.get(['networkState','zapOptions','pendingPrefs','webFeed']);
    const options=ZapPrefs.normalize({...stored.zapOptions,[key]:value});
    const web=current(stored.webFeed);
    await install(options,web,stored);
    if (stored.webFeed && !web) await store.remove(['webFeed','readerMarkers']);
    if (api.runtime.getManifest().action?.default_popup==='sponsor.html') {
      await store.set({zapOptions:options});
      return {ok:true};
    }
    const pending={...stored.pendingPrefs,[key]:value};
    await store.set({zapOptions:options,pendingPrefs:pending});
    const result=await api.runtime.sendNativeMessage(native,{v:1,preferences:pending}).catch(()=>null);
    if (result?.ok) await store.remove('pendingPrefs');
    if (!options.compatibility) await expire(null);
    return {ok:true,shared:!!result?.ok};
  }
  async function backup(value) {
    if (!['save','restore'].includes(value)) throw Error('Backup');
    const result=await api.runtime.sendNativeMessage(native,{v:1,backup:value});
    if (!result?.ok) throw Error('Backup');
    if (value==='restore') await store.remove('pendingPrefs');
    return {ok:true};
  }
  async function expire(id,tab) {
    const cut=(await dnr.getSessionRules()).filter(r=>temporary(r) &&
      (id===null || r.id===id || (tab!=null && r.condition.tabIds?.includes(tab))));
    if (cut.length) await dnr.updateSessionRules({removeRuleIds:cut.map(r=>r.id)});
  }
  // No broad bypass. Retry only a learned media rule on the initiating tab.
  async function recover(site,item,tab,sources) {
    if (item?.reason!=='player-error' || item.type!=='media' || !Number.isInteger(tab) ||
        tab<0 || !sources || !ZapPolicy.learnableSite(item.host)) return {ok:false};
    const entry=[...sources.values()].find(({src})=>src.host===item.host &&
      src.role==='media' && src.prefix==='' && ZapPolicy.validSource(site,src));
    if (!entry || (await store.get('zapOptions')).zapOptions?.compatibility===false) return {ok:false};
    const all=await dnr.getSessionRules();
    if (all.some(r=>temporary(r) && r.condition.tabIds?.includes(tab))) return {ok:false};
    let id=rescue;
    while (all.some(r=>r.id===id)) id++;
    if (id>=rescue+max) return {ok:false};
    const rule=ZapPolicy.sourceRule(site,entry.src,id);
    rule.condition.tabIds=[tab];
    rule.priority=4; rule.action.type='allow';
    await api.alarms.create(alarm+id,{when:Date.now()+120000});
    await dnr.updateSessionRules({addRules:[rule]});
    return {ok:true};
  }
  if (dnr.getSessionRules) {
    api.alarms.onAlarm.addListener(a=>{
      if (a.name.startsWith(alarm)) serialized(()=>expire(Number(a.name.slice(alarm.length))));
    });
    api.tabs?.onRemoved?.addListener(id=>serialized(()=>expire(undefined,id)));
  }
  globalThis.ZapNetwork=Object.freeze({apply:data=>serialized(()=>apply(data)),
    change:(...args)=>serialized(()=>change(...args)),backup:value=>serialized(()=>backup(value)),
    recover:(...args)=>serialized(()=>recover(...args))});
  for (const event of [api.runtime.onInstalled,api.runtime.onStartup]) event?.addListener(()=>ZapNetwork.apply());
})();
