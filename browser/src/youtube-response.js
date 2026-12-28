// Runs at document_start in the page world, exclusively on YouTube. Remove
// only ad instructions from player payloads. Do not block /player, replace
// media streams, modify request credentials or retain the response.
(() => {
  'use strict';
  const hosts = new Set(['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com',
    'www.youtube-nocookie.com','youtube-nocookie.com']);
  if (location.protocol !== 'https:' || !hosts.has(location.hostname)) return;

  const descriptor = Object.getOwnPropertyDescriptor;
  const define = Object.defineProperty;
  const parse = JSON.parse, stringify = JSON.stringify;
  const keys = ['adPlacements','adSlots','playerAds'];
  const hint = /"(?:adPlacements|adSlots|playerAds)"\s*:/;
  const endpoint = /^\/(?:youtubei\/v1\/(?:player|get_watch|next|navigation\/resolve_url|reel\/reel_item_watch)|watch|playlist)\/?$/;
  function eligible(url) {
    if (typeof url !== 'string' || !url.startsWith('https://')) return false;
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && (hosts.has(u.hostname) || u.hostname === 'youtubei.googleapis.com') &&
        endpoint.test(u.pathname);
    } catch { return false; }
  }
  // Only data properties are read. Never invoke a page-defined getter or walk
  // recommendations, account responses, captions or an arbitrary object graph.
  function data(obj,key) {
    return obj && typeof obj === 'object' ? descriptor(obj,key)?.value : undefined;
  }
  function prune(obj, known) {
    if (!obj || typeof obj !== 'object') return false;
    if (!known && !['videoDetails','streamingData','playabilityStatus','playerConfig']
        .some(key => data(obj,key) != null)) return false;
    let changed = false;
    for (const key of keys) {
      const d = descriptor(obj,key);
      if (d?.configurable && d.value && typeof d.value === 'object') {
        changed = Reflect.deleteProperty(obj,key) || changed;
      }
    }
    return changed;
  }
  function clean(value, known=false) {
    if (!value || typeof value !== 'object') return false;
    let changed = false;
    const rows = Array.isArray(value) ? value : [value];
    for (let i=0; i < Math.min(64,rows.length); i++) {
      const row = data(rows,i);
      changed = prune(row,known) || changed;
      for (const key of ['playerResponse','raw_player_response']) {
        changed = prune(data(row,key),true) || changed;
      }
      const args = data(row,'args') || data(data(row,'config'),'args');
      changed = prune(data(args,'raw_player_response'),true) || changed;
      changed = prune(data(data(row,'response'),'playerResponse'),true) || changed;
      const watch = data(data(row,'endpoint'),'watchEndpoint') || data(row,'watchEndpoint');
      const prefetch = data(watch,'unserializedPrefetchData');
      changed = prune(data(prefetch,'playerResponse'),true) || changed;
      changed = prune(data(data(row,'reelWatchEndpoint'),'playerResponse'),true) || changed;
    }
    return changed;
  }
  function filter(value, known) {
    try { clean(value,known); } catch {}
    return value;
  }
  function filterText(text) {
    if (typeof text !== 'string' || text.length > 16*1024*1024 || !hint.test(text)) return text;
    try {
      const start = text.match(/^\s*(?:\)\]\}'[^\r\n]*\r?\n)?\s*/)[0];
      const value = parse(text.slice(start.length));
      if (clean(value,true)) return start+stringify(value);
    } catch {}
    return text;
  }

  // Inline bootstrap data is assigned before the player starts. Retain the
  // original object itself so subsequent mutations and reads stay coherent.
  const initialReaders = new WeakSet();
  function interceptInitial(key, known) {
    const d = descriptor(window,key);
    if (d && (!d.configurable || !d.writable)) {
      filter(d.value,known);
      return;
    }
    let current = filter(d?.value,known);
    const read = () => current;
    initialReaders.add(read);
    define(window,key,{
      enumerable:d?.enumerable ?? true, configurable:true,
      get:read,
      set(value) { current = filter(value,known); }
    });
  }
  for (const key of ['ytInitialPlayerResponse','ytInitialData']) {
    try { interceptInitial(key,key === 'ytInitialPlayerResponse'); } catch {}
  }

  // Read creator chapters only on a synchronous request from the isolated
  // player. Never keep a chapter list, scan page text or invoke page getters.
  function initial(key) {
    const d = descriptor(window,key);
    return initialReaders.has(d?.get) ? d.get() : d?.value;
  }
  function path(obj,...keys) {
    for (const key of keys) obj = data(obj,key);
    return obj;
  }
  function count(items,max) {
    const n = Array.isArray(items) && data(items,'length');
    return n > 0 && n <= max ? n : 0;
  }
  function chapterTitle(title) {
    const text = typeof title === 'string' ? title : data(title,'simpleText') ?? data(title,'content');
    if (typeof text === 'string') return text.length <= 160 ? text : '';
    const runs = data(title,'runs');
    let result = '';
    for (let i=0, n=count(runs,16); i<n; i++) {
      const part = path(runs,i,'text');
      if (typeof part !== 'string' || part.length + result.length > 160) return '';
      result += part;
    }
    return result;
  }
  function chapterRows(items,id,panel=false) {
    const result = [];
    for (let i=0, n=count(items,200); i<n; i++) {
      const row = path(items,i,panel ? 'macroMarkersListItemRenderer' : 'chapterRenderer');
      const endpoint = path(row,'onTap','watchEndpoint');
      const target = data(endpoint,'videoId');
      if (target !== undefined && target !== id) return;
      const value = panel ? data(endpoint,'startTimeSeconds') : data(row,'timeRangeStartMillis');
      const time = typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : value;
      if (!Number.isSafeInteger(time) || time < 0) return;
      const seconds = panel ? time : time/1000;
      const title = chapterTitle(data(row,'title')).trim();
      // Dropping a malformed row could extend a skip across the next chapter.
      if (!title || (i && seconds <= result[i-1][0])) return;
      result.push([seconds,title]);
    }
    if (result.length >= 3) return result;
  }
  function creatorChapters(root,id,fallback) {
    if (!root) return;
    const owners = [path(root,'currentVideoEndpoint','watchEndpoint','videoId'),
      path(root,'videoDetails','videoId'),data(root,'videoId')].filter(v=>v!==undefined);
    if (owners.length ? owners.some(v=>v!==id) : fallback !== id) return;
    const overlay = path(root,'playerOverlays','playerOverlayRenderer');
    const wrapper = data(overlay,'decoratedPlayerBarRenderer');
    const bar = data(data(wrapper,'decoratedPlayerBarRenderer') ?? wrapper,'playerBar') ?? data(overlay,'playerBar');
    const markers = path(bar,'multiMarkersPlayerBarRenderer','markersMap');
    for (let i=0, n=count(markers,16); i<n; i++) {
      const marker = data(markers,i);
      if (data(marker,'key') !== 'DESCRIPTION_CHAPTERS') continue;
      const rows = chapterRows(path(marker,'value','chapters'),id);
      if (rows) return rows;
    }
    const panels = data(root,'engagementPanels');
    for (let i=0, n=count(panels,32); i<n; i++) {
      const panel = path(panels,i,'engagementPanelSectionListRenderer');
      if (data(panel,'panelIdentifier') === 'engagement-panel-macro-markers-description-chapters') {
        return chapterRows(path(panel,'content','macroMarkersListRenderer','contents'),id,true);
      }
    }
  }
  if (typeof document !== 'undefined') {
    let firstPage = true;
    document.addEventListener('yt-navigate-start',()=>{firstPage=false;},{once:true});
    document.addEventListener('zap-read-chapters',event=>{
      try {
        const id = event.detail;
        if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) return;
        const url = new URL(location.href);
        if (url.pathname !== '/watch' || url.searchParams.get('v') !== id) return;
        const watch = document.querySelector?.('ytd-watch-flexy[video-id="'+id+'"]');
        const page = path(watch,'__data','data') ?? data(watch,'data');
        const bootstrap = initial('ytInitialPlayerResponse');
        const chapters = creatorChapters(page,id) ||
          creatorChapters(path(document.querySelector?.('ytd-app'),'__data','data','response'),id) ||
          creatorChapters(initial('ytInitialData'),id,firstPage ? path(bootstrap,'videoDetails','videoId') : undefined) ||
          creatorChapters(bootstrap,id);
        if (!chapters) return;
        const detail = stringify({id,chapters});
        if (detail.length <= 65536) document.dispatchEvent(new CustomEvent('zap-chapter-list',{detail}));
      } catch {}
    });
  }

  // Also handle player JSON decoded by the page from an already received
  // stream. Limit this path to structured player responses, with no reviver.
  function wrap(where, key, apply) {
    const d = descriptor(where,key);
    if (d?.configurable && typeof d.value === 'function') {
      define(where,key,{...d,value:new Proxy(d.value,{apply})});
    }
  }
  try {
    wrap(JSON,'parse',(fn,receiver,args) => {
      const result = Reflect.apply(fn,receiver,args);
      // On a large parsed object, check the few known player locations
      // directly instead of scanning the entire input string a second time.
      if (typeof args[0] === 'string' && typeof args[1] !== 'function' &&
          (args[0].length > 8192 || hint.test(args[0]))) {
        return filter(result,false);
      }
      return result;
    });
  } catch {}
  // Filter only completed reads. Calling the original reader preserves
  // one-shot body consumption, aborts, cloning, response headers and URL.
  for (const method of ['json','text']) {
    try {
      wrap(Response.prototype,method,(fn,receiver,args) => {
        const pending = Reflect.apply(fn,receiver,args);
        if (!eligible(receiver.url)) return pending;
        return pending.then(method==='text' ? filterText : value=>filter(value,true));
      });
    } catch {}
  }
  for (const property of ['response','responseText']) {
    try {
      const proto = XMLHttpRequest.prototype;
      const d = descriptor(proto,property);
      if (!d?.configurable || typeof d.get !== 'function') continue;
      define(proto,property,{...d,get() {
        const result = Reflect.apply(d.get,this,[]);
        if (this.readyState!==4 || !eligible(this.responseURL)) return result;
        if (this.responseType==='json') return filter(result,true);
        return typeof result === 'string' ? filterText(result) : result;
      }});
    } catch {}
  }
})();
