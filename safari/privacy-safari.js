// In the page world, expose only the one-way privacy signal, never extension
// APIs or stored settings. No page event can change Zap preferences.
(() => {
  'use strict';
  document.addEventListener('zap-privacy-enabled',()=>{
    try {
      if (navigator.globalPrivacyControl!==true)
        Object.defineProperty(navigator,'globalPrivacyControl',{get:()=>true,configurable:true});
    } catch {}
  },{once:true});
  document.dispatchEvent(new Event('zap-privacy-ready'));
})();
