(() => {
  'use strict';
  const defaults = Object.freeze({...ZapWeb.defaults, threats:true, skipIntros:true,
    skipOutros:true, skipRecaps:true, skipReminders:true, hideEndScreens:true,
    hidePromos:true, muteCommercials:true});
  const normalize = raw => Object.fromEntries(Object.entries(defaults).map(([k,v]) =>
    [k, typeof raw?.[k] === 'boolean' ? raw[k] : v]));
  const valid = (key,value) => Object.hasOwn(defaults,key) && typeof value === 'boolean';
  globalThis.ZapPrefs = Object.freeze({defaults,normalize,valid});
})();
