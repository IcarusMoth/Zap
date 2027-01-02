// Each profile submits only its own site-scoped edits. Signed filter data
// flows in the other direction, after verification by the desktop.
'use strict';
globalThis.ZapSharing = (() => {
  const hostName = 'com.zap.desktop';
  const high = 1000000;
  const alarm = 'zap-reconcile', expiry = 'zap-expiry';
  const sharedKey = 'sharedSnapshot', removedKey = 'pendingRemovals';
  const row = (kind, site, src) => [kind, site, src.scheme, src.host, src.role, src.prefix].join('\t');
  const hide = (site, selector) => ['hide',site,selector].join('\t');
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const group = (object, key, value) => (object[key] ??= []).push(value);
  const identity = r => {
    const c = r.condition;
    return [r.action.type,r.priority,c.urlFilter,c.initiatorDomains?.join(),c.resourceTypes?.join(),
            c.excludedResourceTypes?.join(),c.domainType,c.requestDomains?.slice().sort().join()].join('|');
  };
  const delivery = {rulesetId:'delivery'};
  const fields = ['exact','suffix','removedExact','removedSuffix'];
  const protectedDomain = /(?:^|\.)(?:github\.com|githubusercontent\.com|githubassets\.com|github\.io|github\.dev|githubapp\.com|windowsupdate\.com|windows\.com|microsoft\.com|apple\.com|icloud\.com|mozilla\.org|mozilla\.com|chrome\.com|ajay\.app|youtube\.com|curseforge\.com|overwolf\.com|forgecdn\.net)$/;
  const invalidRoot = /(?:^|\.)(?:local|localhost|localdomain|corp|home|lan|internal|invalid|onion|intranet|arpa|test|private|example)$/;
  // Network updates are data, never arbitrary rules, selectors or URLs.
  function validFilters(value,policy) {
    if (!value || typeof value.version!=='string' || !/^[1-9][0-9]{0,9}$/.test(value.version) ||
        Object.keys(value).length!==5) return false;
    let count=0;
    for (const key of fields) {
      const list=value[key];
      if (!Array.isArray(list) || (count+=list.length)>4096 || new Set(list).size!==list.length) return false;
      for (const host of list) {
        if (!policy.validHost(host) || !/\.[a-z]{2,63}$/.test(host) ||
            invalidRoot.test(host) || protectedDomain.test(host)) return false;
        if (key==='suffix' && /(?:^|\.)(?:google\.com|googleapis\.com|googleusercontent\.com|amazonaws\.com|cloudfront\.net|cloudflare\.com|akamai\.net|vercel\.app|co\.uk|com\.au|co\.in)$/.test(host)) return false;
      }
    }
    const exact=new Set(value.exact), roots=new Set(value.suffix);
    return !value.removedExact.some(h=>exact.has(h)) && !value.removedSuffix.some(h=>roots.has(h));
  }
  const automatic = c => ({priority:1,action:{type:'block'},condition:{...c,excludedResourceTypes:['main_frame']}});
  const thirdParty = requestDomains => automatic({requestDomains,domainType:'thirdParty'});
  async function filtersPlan(api,filters) {
    const rules=[], disable=new Set();
    if (!filters) return {rules,disable};
    for (const host of filters.exact) {
      for (const scheme of ['http','https']) rules.push(automatic({urlFilter:'|'+scheme+'://'+host+'^'}));
    }
    for (let i=0;i<filters.suffix.length;i+=128) rules.push(thirdParty(filters.suffix.slice(i,i+128)));
    if (filters.removedExact.length) {
      const drop=new Set(filters.removedExact);
      const hosts=await (await fetch(api.runtime.getURL('known.txt'))).text();
      // The build and package tests guarantee two consecutive static IDs
      // per exact host, starting at 1. Never suppress a separate path rule.
      hosts.split('\n').forEach((host,i)=>{
        if (drop.has(host)) {disable.add(i*2+1);disable.add(i*2+2);}
      });
    }
    if (filters.removedSuffix.length) {
      const drop=new Set(filters.removedSuffix);
      const groups=await (await fetch(api.runtime.getURL('filter-map.json'))).json();
      // The packaged map omits browser-specific and reviewed rules. Restore
      // every sibling in a replaced group before disabling its static ID.
      for (const [id,names] of groups) {
        if (!names.some(host=>drop.has(host))) continue;
        const keep=names.filter(host=>!drop.has(host));
        if (keep.length) rules.push(thirdParty(keep));
        disable.add(id);
      }
    }
    return {rules,disable};
  }
  function create(api,policy,invalidate) {
    const store = api.storage.local, dnr = api.declarativeNetRequest;
    let status = 'Checking shared rules…', cached;
    const eligible = site => policy.learnableSite(site) && !site.endsWith('.intranet');
    async function removed(site,selector) {
      if (!eligible(site)) return;
      const pending = (await store.get(removedKey))[removedKey] || [];
      const record = ['remove',site,selector].join('\t');
      if (!pending.includes(record)) await store.set({[removedKey]:[...pending,record]});
    }
    function exportRows(stored,rules) {
      const current = new Set();
      for (const [k,items] of Object.entries(stored)) {
        if (!Array.isArray(items)) continue;
        const [kind,site] = k.split(':');
        if (!eligible(site)) continue;
        if (kind === 'hidden') {
          for (const sel of items) if (policy.validSelector(sel)) current.add(hide(site,sel));
        } else if (kind === 'ignored') {
          for (const src of items) if (policy.validSource(site,src)) current.add(row('ignore',site,src));
        }
      }
      for (const r of rules) {
        const src = policy.ruleSource(r);
        if (src && eligible(r.condition.initiatorDomains[0])) current.add(row('block',r.condition.initiatorDomains[0],src));
      }
      return current;
    }
    async function apply(data,stored,rules) {
      if (!data.ok || !Array.isArray(data.rows) || !Array.isArray(data.blocked) ||
          !data.allowed || data.rows.length>4096 || data.blocked.length>4096) throw Error('Snapshot');
      const now = Date.now(), desired = new Map(), updates = Object.create(null);
      let nextExpiry = Infinity, partial = !!data.partial;
      const old = new Map(), used = new Set();
      const managed = r => r.id >= high || (policy.ruleSource(r) && eligible(r.condition.initiatorDomains[0]));
      for (const r of rules) {
        used.add(r.id);
        if (managed(r)) old.set(identity(r), r.id);
      }
      const capacity = (dnr.MAX_NUMBER_OF_DYNAMIC_RULES || 5000) - 100 - (used.size-old.size);
      function want(r) {
        const k = identity(r);
        if (desired.size >= capacity) { partial = true; return; }
        desired.set(k,r);
      }
      const exceptions = new Set();
      // Exact scheme + hostname + separator. requestDomains alone would
      // accidentally allow *all* subdomains of the exception as well.
      for (const [host,until] of Object.entries(data.allowed)) {
        if (!policy.validHost(host) || !Number.isSafeInteger(until) || until<0) throw Error('Exception');
        if (until && until*1000 <= now) continue;
        if (until) nextExpiry = Math.min(nextExpiry,until*1000);
        exceptions.add(host);
        for (const scheme of ['https','http']) want({priority:200,action:{type:'allow'},
          condition:{urlFilter:'|'+scheme+'://'+host+'^',excludedResourceTypes:['main_frame']}});
      }
      for (const item of data.rows) {
        const [kind,site,scheme,host,role,prefix,...extra] = item.split('\t');
        if (!eligible(site) || extra.length) throw Error('Invalid site');
        if (kind==='hide' && !host && policy.validSelector(scheme)) {
          group(updates,'hidden:'+site,scheme);
        } else {
          const src={scheme,host,role,prefix};
          if (!policy.validSource(site,src)) throw Error('Invalid source');
          if (kind==='ignore') group(updates,'ignored:'+site,src);
          else if (kind==='block') want(policy.sourceRule(site,src,0));
          else throw Error('Invalid rule');
        }
      }
      for (const host of data.blocked) {
        if (!policy.validHost(host) || exceptions.has(host)) continue;
        for (const scheme of ['https','http']) want({priority:3,action:{type:'block'},
          condition:{urlFilter:'|'+scheme+'://'+host+'^',excludedResourceTypes:['main_frame']}});
      }
      // Reserve capacity for pauses, exceptions, individual Zap rules and
      // learned sources first. Never truncate a group of sibling domains.
      if (!cached || !same(cached.filters,data.filters)) {
        cached = {filters:data.filters,...await filtersPlan(api,data.filters)};
      }
      const canDisable = !!dnr.updateStaticRules && !!dnr.getDisabledRuleIds;
      const disabled = new Set(canDisable ? await dnr.getDisabledRuleIds(delivery) : []);
      let disable = cached.disable;
      if (desired.size+cached.rules.length>capacity ||
          disable.size>(canDisable ? (dnr.MAX_NUMBER_OF_DISABLED_STATIC_RULES || 5000) : 0)) {
        disable=new Set();
        data={...data,filters:null};
        partial=true;
      } else {
        for (const rule of cached.rules) want(rule);
      }
      // Re-enable original blocks before removing their dynamic replacements.
      const enableRuleIds=[...disabled].filter(id=>!disable.has(id));
      const disableRuleIds=[...disable].filter(id=>!disabled.has(id));
      if (enableRuleIds.length) await dnr.updateStaticRules({...delivery,enableRuleIds});
      let id = high;
      const keep = new Set(), addRules = [];
      for (const [key,r] of desired) {
        if (old.has(key)) { keep.add(old.get(key)); continue; }
        while (used.has(id)) id++;
        addRules.push({...r,id:id++});
      }
      const removeRuleIds = rules.filter(r=>managed(r) && !keep.has(r.id)).map(r=>r.id);
      if (addRules.length || removeRuleIds.length) {
        await dnr.updateDynamicRules({removeRuleIds,addRules});
        invalidate();
        const saved = await dnr.getDynamicRules();
        const actual = new Set(saved.filter(managed).map(identity));
        if (actual.size !== desired.size || [...desired.keys()].some(k=>!actual.has(k))) throw Error('Commit');
      }
      if (disableRuleIds.length) await dnr.updateStaticRules({...delivery,disableRuleIds});
      if (disableRuleIds.length || enableRuleIds.length) {
        const saved = await dnr.getDisabledRuleIds(delivery);
        if (saved.length!==disable.size || saved.some(id=>!disable.has(id))) throw Error('Static commit');
      }
      for (const k of Object.keys(stored)) {
        if (/^(hidden|ignored):/.test(k) && eligible(k.split(':')[1]) && !updates[k]) updates[k]=[];
      }
      const changed = {};
      for (const [k,v] of Object.entries(updates)) if (!same(stored[k],v)) changed[k]=v;
      if (!same(stored[sharedKey],data)) changed[sharedKey]=data;
      if (stored[removedKey]?.length) changed[removedKey]=[];
      if (Object.keys(changed).length) await store.set(changed);
      if (Number.isFinite(nextExpiry)) await api.alarms.create(expiry,{when:nextExpiry});
      return partial;
    }
    async function sync() {
      const [stored,rules] = await Promise.all([store.get(null), dnr.getDynamicRules()]);
      invalidate();
      const previous = stored[sharedKey], prior = new Set(previous?.rows || []);
      const current = exportRows(stored,rules);
      const edits = (stored[removedKey]||[]).filter(k=>!current.has('hide'+k.slice(6)));
      for (const k of current) if (!prior.has(k)) edits.push(k);
      const filters = validFilters(previous?.filters,policy) ? previous.filters : null;
      const request={v:1,edits};
      if (filters) request.filterVersion=filters.version;
      if (stored.webFeed?.version) request.webVersion=stored.webFeed.version;
      let data;
      try {
        data = await api.runtime.sendNativeMessage(hostName,request);
        if (!data?.ok) throw Error('Bridge');
      } catch {
        await globalThis.ZapNetwork?.apply();
        await globalThis.ZapSponsors?.refresh({ok:false});
        status='Sync unavailable · Open Zap';
        // Expire previously applied temporary exceptions even if the desktop
        // installation has been moved. Keep pending local edits intact.
        if (previous && Object.values(previous.allowed).some(t=>t && t*1000<=Date.now())) {
          const expired = new Set(Object.keys(previous.allowed).filter(h=>previous.allowed[h] && previous.allowed[h]*1000<=Date.now()));
          const cut=rules.filter(r=>r.id>=high && r.action.type==='allow' &&
            expired.has(/^\|https?:\/\/([a-z0-9.-]+)\^$/.exec(r.condition.urlFilter)?.[1]));
          if (cut.length) {await dnr.updateDynamicRules({removeRuleIds:cut.map(r=>r.id),addRules:[]});invalidate();}
        }
        return;
      }
      if (data.filters?.unchanged===true) {
        // Go encodes the four unused slices as null on a version hit.
        if (!filters || filters.version!==data.filters.version || Object.keys(data.filters).some(
            key=>key!=='version' && key!=='unchanged' && (!fields.includes(key) || data.filters[key]!==null))) {
          throw Error('Missing filter snapshot');
        }
        data={...data,filters};
      } else if (data.filters!=null && !validFilters(data.filters,policy)) {
        throw Error('Invalid filter data');
      }
      if (globalThis.ZapNetwork) {
        await ZapNetwork.apply(data);
        if (data.web) {const {web,...snapshot}=data; data=snapshot;}
      }
      await globalThis.ZapSponsors?.refresh(data);
      status = await apply(data,stored,rules) ? 'Some rules exceed browser limits' : 'Shared rules synced';
    }
    // In unpacked Chromium builds a stored enabled flag can survive a stale
    // ruleset. Exercise the compiled matcher on a synthetic subresource.
    async function deliveryHealthy() {
      const enabled = await dnr.getEnabledRulesets();
      if (!enabled.includes('delivery') || !enabled.includes('playback')) return false;
      if (globalThis.browser || !dnr.testMatchOutcome) return true;
      const probe = await dnr.testMatchOutcome({url:'https://blocked.zap.invalid/slot',
        type:'image',initiator:'https://fixture.zap.invalid'});
      return probe.matchedRules.some(rule=>rule.rulesetId==='delivery');
    }
    async function check(player) {
      try {
        if (!await deliveryHealthy()) {
          const version=api.runtime.getManifest().version;
          const retryKey='lastDeliveryRepair';
          const previous=(await store.get(retryKey))[retryKey];
          if (previous && previous.version===version && Date.now()-previous.time<300000) throw Error('Repair deferred');
          await store.set({[retryKey]:{time:Date.now(),version}});
          await dnr.updateEnabledRulesets({enableRulesetIds:['delivery','playback']});
          if (!await deliveryHealthy()) {
            // One bounded reload for a stale unpacked extension, with a
            // persisted cooldown so a broken installation cannot spin.
            api.runtime.reload();
            return;
          }
        }
        await player();
        await sync();
        await api.action.setBadgeText({text:status==='Shared rules synced' ? '' : '!'});
      } catch {
        status='Check filtering · Retrying';
        await api.action.setBadgeText({text:'!'}).catch(()=>{});
      }
    }
    function start(run) {
      api.alarms.onAlarm.addListener(a=>{if ([alarm,expiry].includes(a.name)) run();});
      api.alarms.get(alarm).then(a=>{if (!a) return api.alarms.create(alarm,{periodInMinutes:1});}).catch(()=>{});
      api.runtime.onStartup.addListener(run);
      api.runtime.onInstalled.addListener(run);
      // A service worker can wake for every page. Only reconcile here after
      // an interrupted install, not for each browser navigation.
      store.get(sharedKey).then(data=>{if (!data[sharedKey]) run();}).catch(()=>{});
    }
    return {check,removed,start,status:()=>status};
  }
  return {create};
})();
