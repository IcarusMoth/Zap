// SponsorBlock API and community data © SponsorBlock contributors, CC BY-NC-SA 4.0.
// https://wiki.sponsor.ajay.app/w/API_Docs • https://sponsor.ajay.app/
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const manifest = api.runtime.getManifest();
  const origin = 'https://sponsor.ajay.app/*';
  const firefox = !!manifest.browser_specific_settings?.gecko;
  const active = new Set();
  let epoch = 0;

  function cancel() {
    epoch++;
    for (const controller of active) controller.abort();
  }
  const safari = manifest.optional_host_permissions?.includes(origin);
  const categories = new Map([['on',['sponsor']], ['selfpromo',['selfpromo']], ['both',['sponsor','selfpromo']]]);
  const empty = {desktop:'unavailable',mode:'off'};
  let effective, updating = Promise.resolve();

  // The desktop is the sole authority. Local storage is only a projection
  // for open players. A stale profile preference can never enable a fetch.
  async function update(snapshot) {
    let desktop = 'unavailable', mode = 'off', permission = '';
    try {
      const result = snapshot ?? await api.runtime.sendNativeMessage('com.zap.desktop',{v:1,sponsorOnly:true});
      if (result?.ok && (categories.has(result.sponsorMode) || ['off','unset'].includes(result.sponsorMode)))
        desktop = result.sponsorMode;
      if (categories.has(desktop)) {
        if (firefox && !await api.permissions.contains({data_collection:['browsingActivity']}))
          permission = 'activity';
        else if (!await api.permissions.contains({origins:[origin]})) permission = 'host';
        else mode = desktop;
      }
    } catch { desktop = 'unavailable'; }
    if (mode !== effective) {
      cancel();
      effective = mode;
    }
    const current = await api.storage.local.get(['sponsorMode','sponsorSkip','sponsorDesktop']);
    if (current.sponsorDesktop !== desktop || current.sponsorMode !== mode || current.sponsorSkip !== (mode !== 'off'))
      await api.storage.local.set({sponsorDesktop:desktop,sponsorMode:mode,sponsorSkip:mode !== 'off'});
    return {desktop,mode,permission};
  }
  function refresh(snapshot) {
    updating = updating.then(()=>update(snapshot)).catch(()=>{
      cancel();
      effective = 'off';
      return empty;
    });
    return updating;
  }
  globalThis.ZapSponsors = {refresh};
  function changed() { cancel(); refresh(); }
  api.permissions?.onRemoved?.addListener(changed);
  api.permissions?.onAdded?.addListener(changed);
  if (safari && api.alarms) {
    const name = 'zap-sponsor-sync';
    api.alarms.onAlarm.addListener(a=>{if (a.name === name) refresh();});
    api.alarms.get(name).then(a=>{if (!a) return api.alarms.create(name,{periodInMinutes:1});}).catch(()=>{});
    api.runtime.onStartup?.addListener(()=>{refresh();});
    api.runtime.onInstalled?.addListener(()=>{refresh();});
  }

  // Size limit applies to the decoded response too. Only numerical timing
  // triples for the current video can cross back into the isolated script.
  async function readBucket(response, controller) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = '', size = 0;
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        controller.abort();
        return [];
      }
      body += decoder.decode(value,{stream:true});
    }
    return JSON.parse(body + decoder.decode());
  }
  function extract(bucket, id, selected) {
    if (!Array.isArray(bucket)) return [];
    const items = bucket.find(row=>row?.videoID === id)?.segments;
    if (!Array.isArray(items)) return [];
    const intervals = [];
    for (const item of items.slice(0,64)) {
      if (!selected.includes(item?.category) || item.actionType !== 'skip' ||
          !Array.isArray(item.segment) || item.segment.length !== 2) continue;
      const [start,end] = item.segment;
      const duration = item.videoDuration;
      if (![start,end,duration].every(Number.isFinite) || duration <= 0 ||
          start < 0 || end <= start || end > duration+1 || end-start > 600) continue;
      intervals.push([start,end,duration]);
    }
    return intervals;
  }
  const additional = ['intro','outro','preview','interaction'];
  async function lookup(id, sender, requested, extra) {
    if (sender.id !== api.runtime.id || !sender.tab || sender.tab.incognito ||
        !/^https:\/\/(?:(?:(?:www|m|music)\.)?youtube\.com|(?:www\.)?youtube-nocookie\.com)\//.test(sender.url) ||
        typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) return [];
    const {mode} = await refresh();
    const base = categories.get(mode);
    if (!base || mode !== requested) return [];
    // Additional chapter categories can only accompany a previously approved
    // lookup. Never use caller strings to construct a request.
    const selected = Array.isArray(extra) && extra.length<=additional.length ?
      base.concat(additional.filter(kind=>extra.includes(kind))) : base;
    const version = epoch;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id)));
    const prefix = ((hash[0]<<8) | hash[1]).toString(16).padStart(4,'0');
    if (version !== epoch || active.size >= 8) return [];
    const controller = new AbortController();
    active.add(controller);
    const timer = setTimeout(()=>controller.abort(),5500);
    try {
      // No full video ID, credentials, referrer, watch history or telemetry.
      const response = await fetch('https://sponsor.ajay.app/api/skipSegments/'+prefix+
        '?category='+selected.join('&category=')+'&actionType=skip&trimUUIDs=true', {
          signal:controller.signal, cache:'no-store', credentials:'omit',
          referrerPolicy:'no-referrer', redirect:'error'
        });
      if (!response.ok) return [];
      const bucket = await readBucket(response, controller);
      return version === epoch ? extract(bucket,id,selected) : [];
    } finally {
      clearTimeout(timer);
      active.delete(controller);
    }
  }

  api.runtime.onMessage.addListener((m,sender,answer)=>{
    if (m?.kind === 'sponsorStatus' && sender.id === api.runtime.id) {
      refresh().then(answer,()=>answer(empty));
      return true;
    }
    if (m?.kind !== 'sponsorSegments') return false;
    lookup(m.id,sender,m.mode,m.extra).then(answer,()=>answer([]));
    return true;
  });
})();
