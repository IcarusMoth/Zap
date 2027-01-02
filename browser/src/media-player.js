// Shared by the isolated YouTube scripts and the permitted top-level page.
// Defining these helpers has no side effects until site policy allows playback.
(() => {
  'use strict';
  if (globalThis.ZapMedia) return;
  const categories = Object.freeze({intro:'skipIntros',outro:'skipOutros',
    preview:'skipRecaps',interaction:'skipReminders'});
  function optionsFor(input) {
    return Object.keys(categories).filter(kind=>input?.[categories[kind]]===true);
  }

  // Match the chapter heading itself. A discussion of advertising or a product
  // name on its own does not establish either a boundary or a category.
  function labelKind(title) {
    if (typeof title!=='string' || title.length>160) return '';
    const label = title.normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'")
      .replace(/^[^\p{L}\p{N}]+/u,'').replace(/[\s.!。！\])]+$/,'').replace(/\s+/g,' ');
    const topic = label.split(/\s+[-–—|•]\s+|[:(\[]/)[0].trim();
    if (/^(?:intro|introduction|opening (?:titles|credits)|introducción|introdução|einleitung|introduzione|イントロ|オープニング|片头|片頭|인트로)$/.test(topic)) return 'intro';
    if (/^(?:outro|end (?:titles|credits|cards?)|closing credits|créditos finales|créditos finais|générique de fin|abspann|titoli di coda|エンディング|片尾|아웃트로)$/.test(topic)) return 'outro';
    if (/^(?:recap|previously|last (?:time|episode) recap|previous episode recap|en el episodio anterior|précédemment|bisher geschah|no episódio anterior|前回のあらすじ|前情提要|지난 이야기)$/.test(topic)) return 'preview';
    if (/^(?:like (?:and|&) subscribe|please subscribe|subscribe(?: reminder)?|like,? comment (?:and|&) subscribe|suscríbete|abonnez[- ]vous|kanal abonnieren|inscreva-se|チャンネル登録|구독과 좋아요)$/.test(topic)) return 'interaction';
    if (/^(?:self[- ]?promo(?:tion)?|(?:my|our|channel) (?:merch(?:andise)?|products?|store|shop|course|patreon|newsletter|book|membership)(?: (?:plug|promo|launch|drop))?|merch (?:drop|plug|promo)|channel (?:plug|promotion)|autopromoción|autopromotion|eigenwerbung|autopromoção|autopromozione|самореклама|自社宣伝|자체 광고)$/.test(topic)) return 'selfpromo';
    if (/^(?:(?:a |our |today's |this video's )?(?:sponsor|sponsorship|ad|advert|advertisement|commercial)(?: (?:break|read|spot|segment|message|time))?|paid (?:promotion|partnership|sponsorship|ad)|sponsored (?:segment|message|break|spot)|(?:a )?(?:word|message) from (?:our |the )?sponsor|thanks to (?:our |the )?sponsor)$/.test(topic) ||
        /^(?:(?:this video is |video )?sponsored by |paid partnership with |(?:a )?word from our sponsor |thanks to (?:our |today's )?sponsor )[\p{L}\p{N}]/u.test(label)) return 'on';
    if (/^(?:patrocinador|patrocinio|publicidad|anuncio patrocinado|publicité|pause pub|partenariat rémunéré|sponsorisé|werbung|werbepause|bezahlte partnerschaft|werbeblock|pubblicità|sponsorizzazione|patrocínio|publicidade|intervalo comercial|reclame|advertentie|gesponsord|reklama|reklam arası|реклама|рекламная интеграция|спонсор|広告|スポンサー|提供|スポンサー紹介|广告|廣告|赞助|贊助|광고|유료 광고|협찬|إعلان|برعاية|विज्ञापन)$/.test(topic) ||
        /^(?:patrocinad[oa] por|sponsorisé(?:e)? par|gesponsert von|gesponsord door|sponsorizzato da|спонсор выпуска|برعاية) [\p{L}\p{N}]/u.test(label)) return 'on';
    return '';
  }

  let clearUndo = ()=>{};
  function undo(media, time, sameItem) {
    clearUndo();
    if (!document.documentElement || document.hidden) return;
    const host=document.createElement('div');
    host.setAttribute('data-zap-undo-skip','');
    host.style.cssText='all:initial!important;position:fixed!important;bottom:76px!important;right:16px!important;z-index:2147483647!important;pointer-events:auto!important';
    const button=document.createElement('button');
    button.type='button';
    button.textContent='Undo skip';
    button.style.cssText='appearance:none;border:1px solid #67676a;background:#121214f7;color:#fff;font:600 13px system-ui;padding:9px 16px;border-radius:22px;box-shadow:0 3px 14px #0004;cursor:pointer';
    host.attachShadow({mode:'closed'}).append(button);
    const parent=document.fullscreenElement;
    (parent && parent!==media ? parent : document.documentElement).append(host);
    const source=media.currentSrc;
    const timer=setTimeout(close,7000);
    function close() {
      clearTimeout(timer);
      host.remove();
      window.removeEventListener('pagehide',close);
      media.removeEventListener('emptied',close);
      if (clearUndo===close) clearUndo=()=>{};
    }
    clearUndo=close;
    window.addEventListener('pagehide',close);
    media.addEventListener('emptied',close);
    button.addEventListener('click',event=>{
      if (!event.isTrusted || !host.isConnected) return;
      event.stopPropagation();
      close();
      if (!media.isConnected || media.currentSrc!==source || !sameItem()) return;
      try {
        const ended=media.ended;
        media.currentTime=time;
        if (ended) media.play().catch(()=>{});
      } catch {}
    });
  }

  const commercial='.vjs-ad-playing,.jw-flag-ads,.ad-interrupting,.ad-showing,[data-ad-playing="true"],[data-commercial-active="true"]';
  const active=new Map(), retries=new WeakMap(), skipped=new WeakMap();
  let options, started=false, style, youtube=false;
  function decorate() {
    if (style || !document.documentElement) return;
    const selectors=[];
    if (options.hideEndScreens===true) selectors.push(
      '.html5-video-player .ytp-ce-element','.html5-video-player .ytp-endscreen-content',
      '.html5-video-player .ytp-videowall-still','.jwplayer .jw-flag-related-open .jw-related-shelf',
      '.video-js .vjs-endscreen-recommendations','[data-video-player] [data-end-screen-recommendations]');
    if (options.hidePromos===true) selectors.push(
      '.html5-video-player .ytp-cards-teaser','.html5-video-player .ytp-promo',
      '.html5-video-player .ytp-ad-overlay-container','.jwplayer .jw-promo-overlay',
      '.video-js .vjs-promo-overlay','[data-video-player] [data-promo-overlay]');
    if (!selectors.length) return;
    style=document.createElement('style');
    style.textContent=selectors.join(',')+'{display:none!important}';
    document.documentElement.append(style);
  }
  // Retain ownership only if we muted a previously audible player. Don't
  // override the viewer's volume choices or repeatedly mute a stale marker.
  function commercials(el) {
    let own=false, marked=false, timer;
    const changed=()=>{if (!el.muted) own=false;};
    function restore() {
      clearTimeout(timer);
      el.removeEventListener('volumechange',changed);
      if (own && el.muted) el.muted=false;
      own=false;
    }
    function sync() {
      const ad=el.isConnected && !!el.closest(commercial);
      if (marked===ad) return;
      marked=ad;
      if (!ad) { restore(); return; }
      if (el.muted) return;
      own=true;
      el.addEventListener('volumechange',changed);
      el.muted=true;
      timer=setTimeout(restore,90000);
    }
    const observer=new MutationObserver(sync);
    for (let node=el,i=0;node && node!==document.body && i<7;node=node.parentElement,i++) {
      observer.observe(node,{attributeFilter:['class','data-ad-playing','data-commercial-active']});
    }
    sync();
    return ()=>{observer.disconnect();restore();};
  }
  function allowed(kind,mode) {
    if (kind==='on' || kind==='selfpromo') return mode==='both' || mode===kind;
    return Object.hasOwn(categories,kind) && options[categories[kind]]===true;
  }

  // Existing HTML chapter cues only. Never enable a disabled track, fetch
  // transcripts, or contact the community service about non-YouTube media.
  function watchTrack(el,state,track) {
    if (track.kind!=='chapters' || state.tracks.size>=4 || state.tracks.has(track)) return;
    function cue() {
      if (!el.isConnected || el.paused || el.ended || el.seeking || el.closest(commercial) ||
          active.get(el)!==state || !Number.isFinite(el.duration) || el.duration<12) return;
      const list=track.activeCues;
      if (list?.length!==1) return;
      const point=list[0], kind=labelKind(point.text);
      const start=point.startTime, end=point.endTime;
      if (!kind || !Number.isFinite(start) || !Number.isFinite(end) || start<0 ||
          end<=start || end>el.duration || end-start>600 || end-start>=el.duration/2) return;
      let used=skipped.get(el);
      if (!used || used.source!==el.currentSrc) {
        used={source:el.currentSrc,seconds:0,starts:new Set()};
        skipped.set(el,used);
      }
      function seek(mode) {
        if (active.get(el)!==state || el.currentSrc!==used.source || el.paused || el.seeking ||
            !el.isConnected || el.closest(commercial) || !allowed(kind,mode) ||
            el.currentTime<start || el.currentTime>=end || track.activeCues?.[0]!==point ||
            used.starts.size>=64 || used.starts.has(start) || used.seconds+end-start>=el.duration/2) return;
        used.starts.add(start);
        used.seconds+=end-start;
        const time=el.currentTime;
        try {
          el.currentTime=end;
          undo(el,time,()=>skipped.get(el)===used && !el.closest(commercial));
        } catch {}
      }
      if (used.starts.has(start)) return;
      if (kind==='on' || kind==='selfpromo') {
        const api=globalThis.browser || globalThis.chrome;
        if (!api?.runtime?.sendMessage) return;
        api.runtime.sendMessage({kind:'sponsorStatus'}).then(status=>seek(status?.desktop)).catch(()=>{});
      } else seek();
    }
    track.addEventListener('cuechange',cue);
    state.tracks.set(track,cue);
    cue();
  }
  function release(el) {
    const state=active.get(el);
    if (!state) return;
    active.delete(el);
    state.unwatch?.();
    for (const [track,fn] of state.tracks) track.removeEventListener('cuechange',fn);
    el.textTracks?.removeEventListener('addtrack',state.add);
  }

  // A network failure during an existing same-origin, finite recording can
  // be retried once. Never replay a signed URL, ad, DRM or live session.
  function retry(el) {
    if (!options.compatibility || el.error?.code!==2 || el.paused || !el.isConnected ||
        !el.hasAttribute('src') || el.srcObject || el.mediaKeys || el.closest(commercial) ||
        !Number.isFinite(el.duration) || el.currentTime<=0 || el.currentTime>=el.duration ||
        el.currentSrc!==el.src || retries.get(el)===el.currentSrc) return;
    const url=new URL(el.currentSrc,location.href);
    if (url.protocol!=='https:' || url.origin!==location.origin || url.username || url.password ||
        url.search || url.hash || !/\.(?:m4[av]|mp[34]|webm|ogg|oga|ogv|wav)$/i.test(url.pathname)) return;
    const src=el.currentSrc, time=el.currentTime;
    retries.set(el,src);
    const cancel=()=>{
      el.removeEventListener('loadedmetadata',resume);
      el.removeEventListener('error',cancel);
      window.removeEventListener('pagehide',cancel);
      clearTimeout(timeout);
    };
    function resume() {
      cancel();
      if (!el.isConnected || el.currentSrc!==src || el.src!==src || el.mediaKeys ||
          !Number.isFinite(el.duration) || time>=el.duration || el.closest(commercial)) return;
      try { el.currentTime=time; el.play().catch(()=>{}); } catch {}
    }
    const timeout=setTimeout(cancel,10000);
    el.addEventListener('loadedmetadata',resume);
    el.addEventListener('error',cancel);
    window.addEventListener('pagehide',cancel);
    try { el.load(); } catch { cancel(); }
  }
  function playing(el) {
    if (!(el instanceof HTMLMediaElement) || !el.isConnected || el.paused || el.ended) return;
    decorate();
    if (youtube || active.has(el)) return;
    for (const other of active.keys()) if (!other.isConnected) release(other);
    if (active.size>=8) return;
    const state={tracks:new Map()};
    active.set(el,state);
    if (options.muteCommercials===true) state.unwatch=commercials(el);
    state.add=event=>watchTrack(el,state,event.track);
    el.textTracks?.addEventListener('addtrack',state.add);
    for (let i=0;i<Math.min(el.textTracks?.length||0,16);i++) watchTrack(el,state,el.textTracks[i]);
  }
  function handle(event) {
    const el=event.target;
    if (!(el instanceof HTMLMediaElement)) return;
    if (event.type==='playing') return playing(el);
    if (event.type==='error' && active.has(el)) retry(el);
    if (event.type==='emptied') skipped.delete(el);
    release(el);
  }
  function scan() {
    for (const el of document.querySelectorAll('video,audio')) if (!el.paused) playing(el);
  }
  function clear() {
    clearUndo();
    for (const el of active.keys()) release(el);
  }
  function start(settings) {
    if (!settings || (globalThis.browser || globalThis.chrome)?.extension?.inIncognitoContext) return;
    options=settings;
    if (started) {
      clear();
      style?.remove();
      style=null;
      scan();
      return;
    }
    started=true;
    youtube=/^(?:(?:www|m|music)\.)?youtube\.com$|^(?:www\.)?youtube-nocookie\.com$/.test(location.hostname);
    for (const name of ['playing','pause','ended','emptied','error']) document.addEventListener(name,handle,true);
    window.addEventListener('pagehide',clear);
    window.addEventListener('pageshow',event=>{if(event.persisted)scan();});
    if (document.readyState!=='loading') scan();
    else document.addEventListener('DOMContentLoaded',scan,{once:true});
  }
  globalThis.ZapMedia=Object.freeze({start,optionsFor,labelKind,undo});
})();
