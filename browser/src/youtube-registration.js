// Register early enough to run before player initialization. Reconcile the
// two sets independently so a pause on one service cannot disable the other.
'use strict';
globalThis.ZapYouTube = (() => {
  const youtube = ['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com',
    'www.youtube-nocookie.com','youtube-nocookie.com'];
  const streaming = ['www.paramountplus.com','paramountplus.com','www.cbs.com','cbs.com'];
  const scripts = [
    {id:'zap-yt-response', js:['youtube-response.js'], world:'MAIN', hosts:youtube},
    {id:'zap-yt-player', js:['media-player.js','youtube-player.js','sponsor-player.js'], world:'ISOLATED', hosts:youtube},
    {id:'zap-streaming', js:['playback.js'], world:'MAIN', hosts:streaming}
  ];
  let pending = Promise.resolve();
  async function reconcile(api,paused) {
    const ids = scripts.map(s=>s.id);
    const current = await api.scripting.getRegisteredContentScripts({ids});
    const add=[], change=[], remove=[];
    for (const {hosts,...script} of scripts) {
      const matches = hosts.filter(host=>!paused.has(host)).map(host=>'https://'+host+'/*');
      const old=current.find(row=>row.id===script.id);
      if (!matches.length) {
        if (old) remove.push(script.id);
        continue;
      }
      const spec={...script,matches,runAt:'document_start',allFrames:hosts===youtube,persistAcrossSessions:true};
      if (!old) add.push(spec);
      else if (old.world!==spec.world || old.runAt!==spec.runAt || !!old.allFrames!==spec.allFrames ||
          old.js.join()!==spec.js.join() || old.matches.length!==matches.length ||
          !matches.every(host=>old.matches.includes(host))) change.push(spec);
    }
    if (remove.length) await api.scripting.unregisterContentScripts({ids:remove});
    if (add.length) await api.scripting.registerContentScripts(add);
    if (change.length) await api.scripting.updateContentScripts(change);
  }
  return {
    supports:host=>youtube.includes(host) || streaming.includes(host),
    sync(api,paused) {
      const task = pending.then(()=>reconcile(api,paused));
      pending = task.catch(()=>{});
      return task;
    }
  };
})();
