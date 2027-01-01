// Ask the injected top frame for its host rather than reading tab URLs or history.
(async () => {
  'use strict';
  const api = globalThis.browser;
  const get = id => document.getElementById(id);
  const toggle = get('articleOption'), reload = get('reload'), status = get('articleStatus');
  try {
    const [tab] = await api.tabs.query({active:true, currentWindow:true});
    if (!tab || tab.id == null) return;
    const current = async () => (await api.tabs.sendMessage(tab.id, {kind:'articleSite'}, {frameId:0}))?.site;
    const site = await current();
    if (typeof site !== 'string' || !site || site.length > 253) return;
    const key = 'articleOff:' + site;
    const enabled = async () => (await api.storage.local.get(key))[key] !== true;
    const initial = await enabled();
    function render(on) {
      toggle.setAttribute('aria-checked', String(on));
      toggle.textContent = on ? 'On' : 'Off';
      reload.hidden = on === initial;
    }
    get('site').textContent = site;
    render(initial);
    get('articlePanel').hidden = false;
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      status.textContent = '';
      try {
        if (await current() !== site) throw new Error();
        const on = await enabled();
        if (on) await api.storage.local.set({[key]:true});
        else await api.storage.local.remove(key);
        render(!on);
      } catch {
        status.textContent = 'Unable to save. Reopen the extension on this site.';
      } finally { toggle.disabled = false; }
    });
    reload.addEventListener('click', async () => {
      try {
        if (await current() !== site) throw new Error();
        await api.tabs.reload(tab.id);
        window.close();
      } catch { status.textContent = 'Reload the article tab to apply changes.'; }
    });
  } catch {
    // No content script on restricted pages or sites without a Safari grant.
  }
})();
