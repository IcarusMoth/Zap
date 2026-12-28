// The extension reports the desktop policy and can request a missing browser
// grant. Only Zap's desktop controls can change which categories are active.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const panel = document.getElementById('sponsors');
  const heading = document.createElement('h2');
  heading.textContent = 'YouTube skips';
  const paid = document.createElement('p'), creator = document.createElement('p');
  paid.id='paidStatus';
  creator.id='creatorStatus';
  const status = document.createElement('p');
  status.setAttribute('role','status');
  const grant = document.createElement('button');
  grant.id = 'sponsorGrant';
  grant.hidden = true;
  grant.textContent = 'Allow SponsorBlock';
  panel.append(heading,paid,creator,status,grant);
  let request;
  async function refresh() {
    grant.hidden = true;
    let result;
    try { result = await api.runtime.sendMessage({kind:'sponsorStatus'}); } catch {}
    const {desktop,mode,permission} = result || {};
    const active = (key)=>mode === 'both' || mode === key ? 'On' :
      desktop === 'both' || desktop === key ? 'Chapters only' : 'Off';
    paid.textContent = 'Paid sponsorships · '+active('on');
    creator.textContent = 'Creator promotions · '+active('selfpromo');
    if (!desktop || desktop === 'unavailable') {
      status.textContent = 'Open the updated Zap desktop app to connect.';
    } else if (permission) {
      request = permission === 'activity' ? {data_collection:['browsingActivity']} :
        {origins:['https://sponsor.ajay.app/*']};
      status.textContent = 'Chapter skipping works locally. For more timestamps, SponsorBlock receives your IP and a four-character video hash prefix.';
      grant.hidden = false;
      grant.disabled = false;
    } else {
      status.textContent = 'Managed in Zap. Uses labeled chapters and SponsorBlock timestamps.';
    }
  }
  grant.addEventListener('click',async()=>{
    grant.disabled = true;
    try {
      const accepted = await api.permissions.request(request);
      await refresh();
      if (!accepted) status.textContent = 'Permission declined. Only labeled chapters can be skipped.';
    } catch {
      grant.disabled = false;
      status.textContent = 'Check the extension’s website and data permissions in this browser.';
    }
  });
  api.storage.onChanged.addListener((values,area)=>{
    if (area === 'local' && (values.sponsorMode || values.sponsorDesktop)) refresh();
  });
  refresh();
})();
