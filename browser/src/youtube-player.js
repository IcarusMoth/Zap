// Isolated world. An ad that made it through the player-response filter can
// share a media element with the program. Never seek it or change its speed.
(() => {
  'use strict';
  if (!/^(?:(?:www|m|music)\.)?youtube\.com$|^(?:www\.)?youtube-nocookie\.com$/.test(location.hostname)) return;
  const playerSelector = '#movie_player, .html5-video-player';
  const skipSelector = ['ytp-skip-ad-button', 'ytp-ad-skip-button', 'ytp-ad-skip-button-modern']
    .flatMap(cls => ['button.' + cls, 'div[role="button"].' + cls]).join(',');
  const players = new Map();
  let away = false;

  function marked(player) {
    return player.isConnected && player.matches(playerSelector) &&
      (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
  }
  function skip(player, ad) {
    if (document.hidden) return;
    for (const button of player.querySelectorAll(skipSelector)) {
      if (button.closest(playerSelector) !== player ||
          button.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[disabled],a,form') ||
          button.matches(':disabled') || !button.checkVisibility({opacityProperty:true, visibilityProperty:true}) ||
          getComputedStyle(button).pointerEvents === 'none') continue;
      if (ad.clicked === button) return;
      const {left,top,width,height} = button.getBoundingClientRect();
      if (width < 8 || height < 8) continue;
      const hit = document.elementFromPoint(left + width/2, top + height/2);
      if (!hit || !button.contains(hit)) continue;
      if (!marked(player)) return;
      ad.clicked = button;
      button.click();
      return;
    }
    // A second ad in the same break can reuse a previously hidden button.
    ad.clicked = null;
  }

  function hide(video, adOnly) {
    const {style} = video;
    let ownsMute = !video.muted && globalThis.ZapOptions?.muteCommercials!==false;
    const speed = video.playbackRate;
    let sped = false;
    if (adOnly && speed === 1) {
      try { video.playbackRate = 8; sped = true; } catch {}
    }
    const opacity = style.getPropertyValue('opacity');
    const priority = style.getPropertyPriority('opacity');
    // If the viewer unmutes during this break, leave subsequent choices alone.
    function changed() { if (!video.muted) ownsMute = false; }
    video.addEventListener('volumechange', changed);
    if (ownsMute) video.muted = true;
    style.setProperty('opacity', '0', 'important');
    return () => {
      video.removeEventListener('volumechange', changed);
      if (ownsMute && video.muted) video.muted = false;
      if (sped && video.playbackRate === 8) {
        try { video.playbackRate = speed; } catch {}
      }
      if (style.getPropertyValue('opacity') === '0' && style.getPropertyPriority('opacity') === 'important') {
        if (opacity) style.setProperty('opacity', opacity, priority);
        else style.removeProperty('opacity');
      }
    };
  }
  function release(state) {
    state.expired = false;
    if (!state.ad) return;
    clearTimeout(state.timer);
    for (const restore of state.ad.videos.values()) restore();
    state.ad = null;
  }
  function forget(player, state) {
    state.observer.disconnect();
    release(state);
    players.delete(player);
  }
  function update(player, state) {
    if (players.get(player) !== state) return;
    if (!player.isConnected || away) return forget(player, state);
    if (!marked(player)) return release(state);
    if (state.expired) return;
    const ad = state.ad ??= {videos:new Map(), clicked:null, since:performance.now()};
    // A stale player class must not leave the program silent indefinitely.
    if (performance.now() - ad.since >= 35000) {
      release(state);
      state.expired = true;
      return;
    }
    const media = [...player.querySelectorAll('video')].filter(v => v.closest(playerSelector) === player);
    const hasMain = media.some(v => v.classList.contains('html5-main-video'));
    const distinct = hasMain ? media.filter(v => {
      const module = v.closest('.ytp-ad-module, .video-ads, .ytp-ad-player');
      return !v.classList.contains('html5-main-video') && module && player.contains(module);
    }) : [];
    const targets = distinct.length ? distinct : media;
    for (const [video, restore] of ad.videos) {
      if (!targets.includes(video)) {
        restore();
        ad.videos.delete(video);
      }
    }
    for (const video of targets) {
      if (!ad.videos.has(video)) ad.videos.set(video, hide(video, distinct.length > 0));
    }
    // Retry only in a marked ad break, including when the Skip button is
    // enabled solely by a CSS transition. Ordinary playback has no timer.
    clearTimeout(state.timer);
    state.timer = setTimeout(() => update(player, state), 200);
    skip(player, ad);
  }
  function watch(player) {
    if (away || !player?.isConnected) return;
    let state = players.get(player);
    if (!state) {
      for (const [old, snapshot] of players) {
        if (!old.isConnected) forget(old, snapshot);
      }
      const observer = new MutationObserver(() => update(player, state));
      state = {observer};
      players.set(player, state);
      observer.observe(player, {attributeFilter:['class']});
    }
    update(player, state);
  }
  function discover(event) {
    if (away) return;
    const current = event?.target?.closest?.(playerSelector);
    if (current) watch(current);
    else document.querySelectorAll(playerSelector).forEach(watch);
  }
  function media(event) {
    if (event.target instanceof HTMLVideoElement) watch(event.target.closest(playerSelector));
  }
  function reset() {
    for (const [player, state] of players) forget(player, state);
  }
  for (const name of ['loadstart','loadedmetadata','play','playing']) document.addEventListener(name, media, true);
  document.addEventListener('DOMContentLoaded', discover, {once:true});
  document.addEventListener('yt-navigate-start', reset);
  document.addEventListener('yt-navigate-finish', discover);
  document.addEventListener('yt-player-updated', discover);
  window.addEventListener('pagehide', () => {away = true; reset();});
  window.addEventListener('pageshow', () => {away = false; discover();});
  discover();
})();
