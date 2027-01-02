(() => {
  'use strict';
  const notice=document.createElement('p');
  notice.setAttribute('role','status');
  document.body.append(notice);
  function render(value) {
    const messages=[];
    for (const key of value?.rejected || [])
      messages.push(key==='GPC header'?'Safari supports the page privacy signal only.':key+' unavailable in Safari.');
    notice.textContent=messages.join(' ');
  }
  browser.storage.local.get('networkState').then(s=>render(s.networkState));
  browser.storage.onChanged.addListener(changes=>{
    if(changes.networkState)render(changes.networkState.newValue);
  });
})();
