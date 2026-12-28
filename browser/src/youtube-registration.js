// Persist the two early scripts in the browser so player initialization
// does not wait for the background worker. A site pause takes effect on reload.
'use strict';
globalThis.ZapYouTube = (() => {
  const hosts = ['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com',
    'www.youtube-nocookie.com','youtube-nocookie.com'];
  const scripts = [
    {id:'zap-yt-response', js:['youtube-response.js'], world:'MAIN'},
    {id:'zap-yt-player', js:['youtube-player.js','sponsor-player.js'], world:'ISOLATED'}
  ];
  let pending = Promise.resolve();
  async function reconcile(api,paused) {
    const ids = scripts.map(s=>s.id);
    const current = await api.scripting.getRegisteredContentScripts({ids});
    const matches = hosts.filter(host=>!paused.has(host)).map(host=>'https://'+host+'/*');
    if (!matches.length) {
      if (current.length) await api.scripting.unregisterContentScripts({ids:current.map(s=>s.id)});
      return;
    }
    const next = scripts.map(s=>({...s,matches,runAt:'document_start',allFrames:true,persistAcrossSessions:true}));
    const add=[], change=[];
    for (const spec of next) {
      const old=current.find(row=>row.id===spec.id);
      if (!old) add.push(spec);
      else if (old.world!==spec.world || old.runAt!==spec.runAt || !old.allFrames ||
          old.js.join()!==spec.js.join() || old.matches.length!==matches.length ||
          !matches.every(host=>old.matches.includes(host))) change.push(spec);
    }
    if (add.length) await api.scripting.registerContentScripts(add);
    if (change.length) await api.scripting.updateContentScripts(change);
  }
  return {
    supports:host=>hosts.includes(host),
    sync(api,paused) {
      const task = pending.then(()=>reconcile(api,paused));
      pending = task.catch(()=>{});
      return task;
    }
  };
})();
