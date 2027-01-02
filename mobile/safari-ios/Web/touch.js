// Keep the next tap off the page's links, ads and controls while armed.
// The content script removes this transparent layer before hit testing.
globalThis.ZapTouchArm = cancel => {
  const host=document.createElement('div');
  host.style.cssText='all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:auto!important;cursor:crosshair!important';
  const root=host.attachShadow({mode:'closed'});
  const shield=document.createElement('div');
  shield.style.cssText='position:absolute;inset:0;cursor:crosshair;touch-action:manipulation';
  const button=document.createElement('button');
  button.textContent='Tap an item  ·  Cancel';
  button.style.cssText='position:absolute;bottom:calc(16px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);font:500 15px system-ui;white-space:nowrap;background:#111;color:#fff;border:1px solid #777;border-radius:24px;min-height:44px;padding:10px 18px;cursor:pointer';
  root.append(shield,button);
  document.documentElement.append(host);
  function check(e) {
    if (!e.isTrusted || e.target!==host) return;
    const r=button.getBoundingClientRect();
    if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    cancel();
  }
  window.addEventListener('click',check,true);
  return ()=>{host.remove();window.removeEventListener('click',check,true);};
};
