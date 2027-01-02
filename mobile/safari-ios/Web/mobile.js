// Local opt-in. Chapter recognition works without a SponsorBlock request.
(async () => {
  'use strict';
  const store=browser.storage.local;
  const keys=['paid','creator','community'];
  const get=id=>document.getElementById(id);
  const status=get('sponsorStatus');
  const state=(await store.get('mobileSkips')).mobileSkips || {};
  const report=await store.get('webFeed');
  if (report.webFeed?.notice) {
    get('credits').textContent=report.webFeed.notice;
    get('license').hidden=false;
  }
  function render() {
    for (const key of keys) {
      const on=state[key]===true;
      const el=get(key);
      el.setAttribute('aria-checked',String(on));
      el.textContent=on?'On':'Off';
      el.disabled=false;
    }
  }
  for (const key of keys) {
    get(key).addEventListener('click',async e=>{
      if (!e.isTrusted) return;
      const next={...state,[key]:!state[key]};
      for (const k of keys) get(k).disabled=true;
      try {
        if (key==='community' && next.community &&
            !await browser.permissions.request({origins:['https://sponsor.ajay.app/*']}))
          throw Error();
        await store.set({mobileSkips:next});
        Object.assign(state,next);
        const result=await browser.runtime.sendMessage({kind:'sponsorStatus'});
        status.textContent=result?.permission==='host'?'Allow Safari access to sponsor.ajay.app for community timestamps.':
          state.community && !(state.paid || state.creator)?'Select a category to use community timestamps.':'Saved on this device.';
      } catch {
        status.textContent='Check Safari permissions and reopen Zap Web.';
      } finally { render(); }
    });
  }
  render();
})();
