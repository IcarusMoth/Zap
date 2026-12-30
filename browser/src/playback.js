// A failed optional ad probe is not a player failure. Limit this workaround
// to the known page flag. Do not touch the player, login, DRM or timeline.
(() => {
  'use strict';
  if (window !== window.top ||
      !/^https:\/\/(www\.)?(paramountplus|cbs)\.com$/.test(location.origin)) return;
  const key = 'hasAdBlocker';
  const descriptor = Object.getOwnPropertyDescriptor(window, key);
  if (descriptor && (!descriptor.configurable || typeof descriptor.value !== 'boolean')) return;
  Object.defineProperty(window, key, {
    configurable:true, enumerable:descriptor?.enumerable ?? true,
    get:()=>false,
    set(value) {
      // Yield immediately if a future player uses this name for other data.
      if (typeof value !== 'boolean') Object.defineProperty(window, key,
        {configurable:true, enumerable:true, writable:true, value});
    }
  });
})();
