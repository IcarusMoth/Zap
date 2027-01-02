(() => {
  'use strict';
  if (window!==window.top) return;
  const api=globalThis.browser || globalThis.chrome, site=location.hostname;
  const safari=api.runtime.getManifest().action?.default_popup==='sponsor.html';
  const popup=api.runtime.getURL(safari?'sponsor.html':'popup.html');
  const store=api.storage.local, key='picker:'+site;
  const actions=Object.create(null);
  let started=false, stop=()=>{}, stylesheet;
  const count=k=>{actions[k]=(actions[k] || 0)+1;};
  const fixes=async()=>[...new Set((await store.get(key))[key] || [])].filter(ZapPolicy.validSelector).slice(0,256);
  async function paint() {
    const rules=await fixes();
    if (stylesheet) stylesheet.remove();
    if (rules.length && document.documentElement) {
      stylesheet=document.createElement('style');
      stylesheet.textContent=rules.join(',')+'{display:none!important}';
      document.documentElement.append(stylesheet);
    }
  }
  globalThis.ZapStart=async () => {
    if (started) return;
    started=true;
    const {zapOptions,readerMarkers}=await store.get(['zapOptions','readerMarkers']);
    const options=globalThis.ZapOptions=ZapPrefs.normalize(zapOptions);
    globalThis.ZapArticles?.configure?.(readerMarkers);
    document.dispatchEvent(new Event('zap-options-ready'));
    globalThis.ZapMedia?.start(options);
    ZapWeb.start({...options,onAction:count,
      onBreakage:safari?null:item=>api.runtime.sendMessage({kind:'recover',item}).catch(()=>null)});
    if (safari) {
      if (document.documentElement) await paint();
      else document.addEventListener('DOMContentLoaded',()=>paint(),{once:true});
    }
  };
  function valid(el) {
    if (!(el instanceof HTMLElement) || !el.isConnected || !ZapPolicy.tag.test(el.localName) ||
        el.getRootNode()!==document || el.closest('form,dialog,nav,[contenteditable],main[role="application"]') ||
        el.querySelector('input,form,textarea,select,dialog,[contenteditable]')) return false;
    const r=el.getBoundingClientRect();
    return r.width>=5 && r.height>=5 && r.width*r.height<innerWidth*innerHeight*0.7;
  }
  function target(el,similar) {
    const classes=[...el.classList].filter(ZapPolicy.validToken).slice(0,5);
    const pieces=classes.map(n=>'.'+n);
    if (classes.length>=2) pieces.unshift('.'+classes.slice(0,2).join('.'));
    if (!similar && ZapPolicy.validToken(el.id)) pieces.unshift('#'+el.id);
    for (const piece of pieces) {
      const selector=el.localName+piece;
      if (!ZapPolicy.validSelector(selector)) continue;
      const list=[...document.querySelectorAll(selector)];
      if (similar ? list.length>=2 && list.length<=24 && list.every(valid) : list.length===1)
        return {selector,list};
    }
    return {};
  }
  async function choose(el,mode) {
    if (!valid(el)) return alert('Choose a smaller item outside forms and navigation.');
    if (mode==='temporary') {
      const old=el.style.getPropertyValue('display'), prior=el.style.getPropertyPriority('display');
      el.style.setProperty('display','none','important');
      return undo('Item hidden until reload',()=>el.style.setProperty('display',old,prior));
    }
    if (!safari && mode==='provider') return globalThis.ZapProvider?.(el);
    const {selector,list}=target(el,mode==='similar');
    if (!selector) return alert('No reliable match. Try a different container or hide it until reload.');
    if (!confirm('Hide '+list.length+' matching item'+(list.length===1?'':'s')+' on '+site+'?\n'+selector)) return;
    if (!list.every(valid)) return;
    if (safari) {
      const previous=await fixes();
      if (previous.includes(selector) || previous.length>=256) return;
      await store.set({[key]:[...previous,selector]});
      await paint();
      undo('Rule saved',()=>remove(selector));
    } else {
      const result=await api.runtime.sendMessage({kind:'save',selector,sources:[]});
      if (result?.selector) undo('Rule saved',()=>api.runtime.sendMessage({kind:'undo',selector,sources:[]}));
    }
  }
  async function remove(selector) {
    await store.set({[key]:(await fixes()).filter(s=>s!==selector)});
    await paint();
  }
  function undo(text,action) {
    const host=document.createElement('div');
    host.style.cssText='all:initial!important;position:fixed!important;right:18px!important;bottom:18px!important;z-index:2147483647!important';
    const button=document.createElement('button');
    button.textContent=text+'  ·  Undo';
    button.style.cssText='font:500 14px system-ui;background:#111;color:#fff;border:1px solid #777;border-radius:24px;padding:11px 18px;cursor:pointer';
    button.addEventListener('click',e=>{if(e.isTrusted){host.remove();action();}});
    host.attachShadow({mode:'closed'}).append(button);
    document.documentElement.append(host);
    setTimeout(()=>host.remove(),10000);
  }
  function arm(mode) {
    stop();
    const style=document.createElement('style');
    style.textContent='html,html *{cursor:crosshair!important} iframe,object,embed{pointer-events:none!important}';
    document.documentElement.append(style);
    const pick=e=>{
      if (!e.isTrusted) return;
      e.preventDefault();e.stopImmediatePropagation();
      stop();
      const item=document.elementFromPoint(e.clientX,e.clientY);
      choose(item,mode).catch(()=>{});
    };
    const cancel=e=>{if(e.key==='Escape') stop();};
    const timer=setTimeout(()=>stop(),15000);
    stop=()=>{
      clearTimeout(timer);style.remove();
      window.removeEventListener('click',pick,true);
      window.removeEventListener('keydown',cancel,true);
      window.removeEventListener('pagehide',stop);
    };
    window.addEventListener('click',pick,true);
    window.addEventListener('keydown',cancel,true);
    window.addEventListener('pagehide',stop);
  }
  api.runtime.onMessage.addListener((m,sender,reply)=>{
    if (!started || !api.runtime.id || sender?.id!==api.runtime.id || (sender.url && sender.url!==popup) ||
        (m?.site && m.site!==site)) return false;
    if (m?.kind==='zapReport') {
      (safari?fixes():Promise.resolve([])).then(rules=>reply({site,actions,rules}));
      return true;
    }
    if (m?.kind==='pickerRemove' && safari && ZapPolicy.validSelector(m.selector)) {
      remove(m.selector).then(()=>reply({ok:true}));return true;
    }
    if (m?.kind==='armPicker' && ['temporary','similar','item','provider'].includes(m.mode)) {
      arm(m.mode);reply({ok:true});
    }
    return false;
  });
})();
