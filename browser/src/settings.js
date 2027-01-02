(async () => {
  'use strict';
  const api=globalThis.browser || globalThis.chrome, manifest=api.runtime.getManifest();
  const safari=manifest.action.default_popup==='sponsor.html';
  const store=api.storage.local;
  const root=document.getElementById('controls');
  function append(host,tag,text) {
    const el=document.createElement(tag);
    if (text) el.textContent=text;
    host.append(el);return el;
  }
  const status=append(root,'p');
  status.setAttribute('role','status');
  const button=(host,text,action)=>{
    const el=append(host,'button',text);
    el.type='button';
    el.onclick=async e=>{
      if (!e.isTrusted) return;
      el.disabled=true;
      try { await action(el); }
      catch {status.textContent='Change unavailable. Check Zap and site access.';}
      finally {el.disabled=false;}
    };
    return el;
  };
  const section=name=>{
    const box=append(root,'details');
    append(box,'summary',name);
    return box;
  };
  const [tab]=await api.tabs.query({active:true,currentWindow:true});
  const send=async data=>api.tabs.sendMessage(tab.id,data,{frameId:0});
  const report=await send({kind:'zapReport'}).catch(()=>null);
  const site=report?.site;
  const saved=await store.get(['zapOptions','sharedSnapshot','networkState','webFeed']);
  let prefs=ZapPrefs.normalize(saved.zapOptions);
  const synced=saved.sharedSnapshot;
  if (site) {
    const tools=section('Pick an element');
    append(tools,'p','Click the item within 15 seconds. Escape cancels.');
    const group=append(tools,'div');group.className='buttons';
    for (const [mode,title] of Object.entries({temporary:'Until reload',item:'Always',similar:'Similar',provider:'Ad source'})) {
      if (safari && mode==='provider') continue;
      button(group,title,async()=>{
        if (!(await send({kind:'armPicker',site,mode}))?.ok) throw Error();
        window.close();
      });
    }
    for (const selector of report.rules) {
      const row=append(tools,'div');row.className='row';
      append(row,'code',selector);
      button(row,'Remove',async()=>{if((await send({kind:'pickerRemove',site,selector})).ok) row.remove();});
    }
  }
  const categories={
    'Privacy':{cookies:'Reject optional cookies',gpc:'Global Privacy Control',cleanLinks:'Clean links and redirects',
      pixels:'Tracking pixels',threats:'Known malicious sites',fingerprinting:'Fingerprinting scripts'},
    'Page cleanup':{annoyances:'Hide annoyances',banners:'Sticky banners',newsletters:'Newsletter prompts',
      prompts:'App and notification prompts',floating:'Floating widgets',social:'Sharing and recommendations',
      sponsored:'Sponsored posts and results',layout:'Collapse empty ad slots',compatibility:'Compatibility recovery'},
    'Playback':{skipIntros:'Skip intros',skipOutros:'Skip outros',skipRecaps:'Skip recaps',skipReminders:'Skip reminders',
      hideEndScreens:'Hide end screens',hidePromos:'Hide promotions',muteCommercials:'Mute detected commercials',autoplay:'Stop autoplay'}
  };
  const switches=new Map();
  function show(key) {
    const el=switches.get(key);
    el.setAttribute('aria-checked',String(prefs[key]));
    el.textContent=prefs[key]?'On':'Off';
  }
  for (const [name,options] of Object.entries(categories)) {
    const box=section(name);
    for (const [key,label] of Object.entries(options)) {
      const row=append(box,'div');row.className='row';
      append(row,'span',label);
      const el=button(row,'',async()=>{
        const value=!prefs[key];
        const result=await api.runtime.sendMessage({kind:'preference',key,value});
        if (!result?.ok) throw Error();
        prefs[key]=value;show(key);
        status.textContent=result.shared || safari ? 'Saved. Reload open tabs to apply.' : 'Saved locally. Desktop sync pending.';
      });
      el.setAttribute('role','switch');el.setAttribute('aria-label',label);
      switches.set(key,el);show(key);
    }
  }
  api.storage.onChanged.addListener((changes,area)=>{
    if (area==='local' && changes.zapOptions) {
      prefs=ZapPrefs.normalize(changes.zapOptions.newValue);
      for (const key of switches.keys()) show(key);
    }
  });
  const info=section('Activity and diagnostics');
  const stats=Object.entries(report?.actions||{});
  append(info,'p',site?'Page actions since loading · '+stats.reduce((n,[,v])=>n+v,0):'No activity available on this tab.');
  for (const [k,n] of stats) append(info,'p',k.replace(/([a-z])([A-Z])/g,'$1 $2')+' · '+n);
  append(info,'p','Extension '+manifest.version+(synced?.desktopVersion?' · Desktop '+synced.desktopVersion:''));
  if (synced?.desktopVersion && synced.desktopVersion!==manifest.version)
    status.textContent='Version mismatch. Reload Zap or install the current add-on.';
  append(info,'p',saved.networkState?'Privacy rules installed · '+saved.networkState.count:'Privacy rules pending verification');
  append(info,'p',saved.webFeed?'Threat domains · '+saved.webFeed.hosts.length:'Waiting for signed threat data');
  if (safari) append(info,'p','Picker rules and preferences are local to Safari.');
  if (!safari) {
    append(info,'p','Shared rules · '+(synced?.rows?.length || 0));
    if (synced?.cloudEnabled) append(info,'p',synced.lastSync?'Encrypted sync · '+new Date(synced.lastSync*1000).toLocaleString():'Encrypted sync pending');
    const group=append(info,'div');group.className='buttons';
    for (const key of ['save','restore']) button(group,key==='save'?'Back up rules':'Restore',async()=>{
      if (key==='restore' && !confirm('Replace shared browser rules and settings with the local backup? This also affects connected devices.')) return;
      if (!(await api.runtime.sendMessage({kind:'backup',value:key}))?.ok) throw Error();
      status.textContent=key==='save'?'Local rules and preferences backed up.':'Restored. Reload tabs to apply.';
    });
  }
})();
