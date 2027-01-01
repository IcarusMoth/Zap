'use strict';
const api = globalThis.browser || globalThis.chrome;
const get = id => document.getElementById(id);
const reader = get('openReader');
let site, tabId, paused;
let generation = 0;
async function readerCommand(kind) {
  const [tab] = await api.tabs.query({active:true,currentWindow:true});
  if (tabId == null || tab?.id !== tabId || globalThis.ZapPolicy.host(tab.url) !== site) return;
  return api.tabs.sendMessage(tabId, {kind,site}, {frameId:0});
}
reader.addEventListener('click', async () => {
  if (reader.hidden || reader.disabled || paused) return;
  setBusy(true);
  try {
    if ((await readerCommand('openReader'))?.opened === true) return window.close();
  } catch {}
  finally { setBusy(false); }
  reader.hidden = true;
  get('message').textContent = 'Reader unavailable. Reopen Zap on this article.';
});
function setBusy(busy) {
  for (const button of document.querySelectorAll('#panel button')) button.disabled = busy;
}
async function request(values) {
  const revision = ++generation;
  reader.hidden = true;
  setBusy(true);
  try {
    const state = await api.runtime.sendMessage({...values, site});
    if (!state?.ok || state.site !== site) throw new Error();
    paused = state.paused;
    get('message').textContent = '';
    get('site').textContent = site;
    get('syncStatus').textContent = state.syncStatus || '';
    const player = /^(www\.)?(paramountplus|cbs)\.com$/.test(site) ? 'Playback' : 'YouTube';
    get('status').textContent = paused ? 'Paused here' :
      state.playerReady === true ? player + ' filters ready' : 'Browser filtering on';
    if (state.playerReady === false) {
      get('message').textContent = player + ' filters unavailable. Check site access, then reload Zap and this tab.';
    }
    get('toggle').textContent = paused ? 'Resume on this site' : 'Pause on this site';
    get('articleRow').hidden = paused;
    get('articleOption').textContent = state.articles ? 'On' : 'Off';
    get('articleOption').setAttribute('aria-checked',String(state.articles));
    if (state.articles === true && paused === false) {
      readerCommand('readerStatus').then(result => {
        if (revision === generation && result?.available === true) reader.hidden = false;
      }).catch(() => {});
    }
    const list = get('rules');
    list.replaceChildren();
    for (const selector of state.rules) {
      const row = document.createElement('div');
      const label = document.createElement('code');
      const remove = document.createElement('button');
      row.className = 'row';
      label.textContent = selector;
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + selector);
      remove.addEventListener('click', () => request({kind:'remove',selector}));
      row.append(label,remove);
      list.append(row);
    }
    const roles = {image:'Image', sub_frame:'Frame', media:'Media', script:'Script'};
    for (const [kind, entries] of [['disable', state.learned], ['restore', state.skipped]]) {
      for (const src of entries) {
        const row = document.createElement('div');
        const label = document.createElement('code');
        const action = document.createElement('button');
        row.className = 'row';
        label.textContent = roles[src.role] + ' · ' + src.scheme + '://' + src.host + src.prefix;
        action.textContent = kind === 'disable' ? 'Disable' : 'Restore';
        action.setAttribute('aria-label', action.textContent + ' ' + label.textContent);
        action.addEventListener('click', () => request({kind, src}));
        row.append(label, action);
        list.append(row);
      }
    }
    if (!state.rules.length && !state.learned.length && !state.skipped.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Ad sources are learned automatically. Right-click an item and choose Zap ad to save a rule.';
      list.appendChild(empty);
    }
    if (values.kind !== 'state') get('reload').hidden = false;
    get('panel').hidden = false;
  } catch {
    get('status').textContent = 'Unavailable';
    get('message').textContent = 'Check site permissions and reopen Zap.';
  } finally { setBusy(false); }
}
get('toggle').addEventListener('click', () => request({kind:'pause',value:!paused}));
get('articleOption').addEventListener('click', () =>
  request({kind:'articles',value:get('articleOption').getAttribute('aria-checked')!=='true'}));
get('reload').addEventListener('click', async () => {
  if (globalThis.ZapPolicy.host((await api.tabs.get(tabId)).url) === site) await api.tabs.reload(tabId);
  window.close();
});
(async () => {
  const [tab] = await api.tabs.query({active:true, currentWindow:true});
  site = globalThis.ZapPolicy.host(tab?.url);
  if (!site) {
    get('status').textContent = 'Unavailable here';
    get('message').textContent = 'Open an HTTP or HTTPS site to manage browser rules.';
    return;
  }
  tabId = tab.id;
  await request({kind:'state'});
})();
