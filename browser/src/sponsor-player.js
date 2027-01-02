// Isolated world. Subscribe to playback only while desktop settings and browser grants allow it.
// There is no polling, page observer, audio analysis or saved watch history.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  if (!api?.storage?.local || api.extension?.inIncognitoContext) return;
  const mediaEvents = ['playing','timeupdate'];
  let current, mode = 'off', connected = false, navigating = false, revision = 0;
  let lastURL, lastID, extra = [];
  const extras = ()=>globalThis.ZapMedia?.optionsFor(globalThis.ZapOptions) || [];
  const enabled = ()=>mode!=='off' || !!extra.length;

  function videoID() {
    const href = location.href;
    if (href !== lastURL) {
      const url = new URL(href);
      const candidate = url.pathname === '/watch' ? url.searchParams.get('v') :
        /^\/(?:shorts|embed)\/([\w-]{11})\/?$/.exec(url.pathname)?.[1];
      lastID = /^[\w-]{11}$/.test(candidate) ? candidate : null;
      lastURL = href;
    }
    return lastID;
  }

  function eligible(video, id) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected || video.ended ||
        video.paused || video.seeking || !Number.isFinite(video.duration) || video.duration <= 0 ||
        !video.classList.contains('html5-main-video')) return false;
    const player = video.closest('#movie_player, .html5-video-player');
    if (!player || player.matches('.ad-showing,.ad-interrupting,.ytp-live,.ytp-live-dvr') ||
        video.closest('.ytp-ad-module,.video-ads,ytd-reel-video-renderer:not([is-active])')) return false;
    const owner = video.closest('ytd-watch-flexy[video-id],ytd-reel-video-renderer[video-id]');
    return !owner || owner.getAttribute('video-id') === id;
  }

  function chapterRows(id,duration) {
    if (typeof CustomEvent !== 'function' || typeof document.dispatchEvent !== 'function') return [];
    let chapters;
    function read(event) {
      if (typeof event.detail !== 'string' || event.detail.length > 65536) return;
      try {
        const data = JSON.parse(event.detail);
        if (data.id === id && Array.isArray(data.chapters)) chapters = data.chapters;
      } catch {}
    }
    document.addEventListener('zap-chapter-list', read);
    try { document.dispatchEvent(new CustomEvent('zap-read-chapters',{detail:id})); }
    finally { document.removeEventListener('zap-chapter-list',read); }
    if (!chapters || chapters.length < 3 || chapters.length > 200) return [];
    const rows = [];
    let last = -1, selected = false, kind = '';
    for (const point of chapters) {
      if (!Array.isArray(point) || point.length !== 2) return [];
      const [start,title] = point;
      if (!Number.isFinite(start) || start <= last || start < 0 || start >= duration ||
          typeof title !== 'string' || !title.trim() || title.length > 160) return [];
      if (selected) rows.push([last,start,duration]);
      kind = globalThis.ZapMedia?.labelKind(title) || '';
      selected = kind==='on' || kind==='selfpromo' ? mode==='both' || kind===mode : extra.includes(kind);
      last = start;
    }
    // Only a brief, explicitly labeled outro can use the end of the recording
    // as its own boundary. A final sponsor chapter still has no reliable end.
    if (selected && kind==='outro' && duration-last<=Math.min(180,duration*.25))
      rows.push([last,duration,duration]);
    return rows;
  }
  function rebuild(video,state) {
    const rows = [...state.chapters,...state.community];
    state.segments = plan(rows,video.duration).filter(span=>
      !state.used.some(previous=>previous.start < span.end && span.start < previous.end));
    if (!navigating && eligible(video,state.id)) apply(video,state);
  }
  function chapters(video,state) {
    try { state.chapters = chapterRows(state.id,video.duration); } catch { state.chapters = []; }
    rebuild(video,state);
  }

  function apply(video,state) {
    if (!state.segments?.length) return;
    const time = video.currentTime;
    for (const span of state.segments) {
      if (time < span.start || time >= span.end) continue;
      // Recheck the desktop before a later seek. Turning a category off
      // must take effect even before the next scheduled browser sync.
      if (mode!=='off' && Date.now() - state.checked > 3000) {
        if (state.pending) return;
        state.pending = true;
        api.runtime.sendMessage({kind:'sponsorStatus'}).then(status=>{
          if (state !== current) return;
          if ((status?.desktop ?? status?.mode) !== mode || (status?.mode === mode) !== connected) {
            configure(status); return;
          }
          state.pending = false;
          state.checked = Date.now();
          if (!navigating && state.id === videoID() && eligible(video,state.id)) apply(video,state);
        }).catch(()=>{state.segments=[];});
        return;
      }
      // Remove before seeking. A viewer can rewind to see this segment
      // and a player refusing the seek won't cause an endless retry.
      state.segments = state.segments.filter(s=>s !== span);
      if (Math.abs(video.duration - span.duration) > 1 || span.end > video.duration) return;
      state.used.push(span);
      try {
        video.currentTime = span.end;
        globalThis.ZapMedia?.undo(video,time,()=>current===state && !navigating && videoID()===state.id &&
          !video.closest('.ad-showing,.ad-interrupting,.ytp-live,.ytp-live-dvr'));
      } catch {}
      break;
    }
  }
  function plan(rows,duration) {
    if (!Array.isArray(rows)) return [];
    const valid = [];
    for (const row of rows.slice(0,64)) {
      if (!Array.isArray(row) || row.length !== 3 || !row.every(Number.isFinite)) continue;
      const [start,end,expected] = row;
      if (Math.abs(expected-duration) > 1 || start < 0 || end <= start ||
          end > duration || end-start > 600) continue;
      valid.push({start,end,duration:expected});
    }
    valid.sort((a,b)=>a.start-b.start);
    const ordered = [];
    for (const span of valid) {
      const tail = ordered.at(-1);
      if (!tail || tail.end < span.start) ordered.push(span);
      else tail.end = Math.max(tail.end,span.end);
    }
    // Reject edits that would remove most of a video or one very long chunk.
    const total = ordered.reduce((n,s)=>n+s.end-s.start,0);
    return total >= duration/2 || ordered.some(s=>s.end-s.start>600) ? [] : ordered;
  }
  function play(video) {
    if (!enabled() || navigating) return;
    const id = videoID();
    if (!id || (id === current?.id && current.segments?.length === 0)) return;
    if (!eligible(video,id)) return;
    if (id === current?.id) {
      apply(video,current);
      return;
    }
    const state = current = {id,checked:Date.now(),chapters:[],community:[],used:[]};
    chapters(video,state);
    if (!connected) return;
    const request={kind:'sponsorSegments',id,mode};
    if (extra.length) request.extra=extra;
    api.runtime.sendMessage(request).then(rows=>{
      if (mode === 'off' || current !== state || id !== videoID()) return;
      state.community = Array.isArray(rows) ? rows : [];
      rebuild(video,state);
    }).catch(()=>{});
  }
  function chapterUpdate() {
    const state = current;
    if (!state || state.chapters.length || navigating || state.id !== videoID()) return;
    for (const video of document.querySelectorAll('video.html5-main-video')) {
      if (eligible(video,state.id)) { chapters(video,state); return; }
    }
  }
  function media(event) { play(event.target); }
  function start() { navigating = true; }
  function finish() {
    navigating = false;
    if (videoID() !== current?.id) current = null;
    for (const video of document.querySelectorAll('video.html5-main-video')) play(video);
  }
  function configure(status) {
    const value = status?.desktop ?? status?.mode;
    const next = ['on','selfpromo','both'].includes(value) ? value : 'off';
    const ready = next !== 'off' && status?.mode === next;
    const selected = suspended ? [] : extras();
    if (mode === next && connected === ready && selected.join()===extra.join()) return;
    extra = selected;
    connected = ready;
    mode = next;
    current = null;
    lastURL = lastID = null;
    const method = enabled() ? 'addEventListener' : 'removeEventListener';
    for (const name of mediaEvents) document[method](name,media,true);
    document[method]('yt-navigate-start',start);
    document[method]('yt-page-data-updated',chapterUpdate);
    document[method]('yt-player-updated',chapterUpdate);
    if (enabled()) finish();
  }
  async function refresh() {
    const version = ++revision;
    try {
      const status = await api.runtime.sendMessage({kind:'sponsorStatus'});
      if (revision !== version) return;
      configure(status);
      if (enabled()) {finish(); chapterUpdate();}
    } catch { if (revision === version) configure(null); }
  }
  let suspended = false;
  api.storage.onChanged.addListener((values,area)=>{
    if (suspended || area !== 'local' || (!values.sponsorMode && !values.sponsorDesktop)) return;
    refresh();
  });
  function navigated() {
    if (!suspended && videoID()) refresh();
    else { current = null; navigating = false; }
  }
  document.addEventListener('yt-navigate-finish',navigated);
  document.addEventListener('zap-options-ready',()=>{
    if (!suspended && extras().join()!==extra.join()) refresh();
  });
  window.addEventListener('pagehide',()=>{ suspended = true; revision++; configure(null); });
  window.addEventListener('pageshow',event=>{ if (event.persisted) { suspended = false; refresh(); } });
  // Only top-level tabs receive the general content bootstrap. A registered
  // embedded player needs its own local options, after YouTube site policy.
  if (window.top && window.top!==window && globalThis.ZapMedia && !globalThis.ZapOptions) {
    api.storage.local.get('zapOptions').then(({zapOptions})=>{
      if (suspended || globalThis.ZapOptions) return;
      globalThis.ZapOptions={skipIntros:true,skipOutros:true,skipRecaps:true,skipReminders:true,
        hideEndScreens:true,hidePromos:true,muteCommercials:true,...zapOptions};
      globalThis.ZapMedia.start(globalThis.ZapOptions);
    }).catch(()=>{}).finally(()=>{if (!suspended) refresh();});
  } else refresh();
})();
