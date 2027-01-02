'use strict';
if (typeof importScripts === 'function') importScripts('policy.js','web-protection.js','preferences.js','network.js','youtube-registration.js','sponsor-background.js','playback-background.js','sharing.js');
const api = globalThis.browser || globalThis.chrome;
const policy = globalThis.ZapPolicy;
const dnr = api.declarativeNetRequest;
const menuId = 'zap-choose';
const menu = api.contextMenus || api.menus;
const key = host => 'hidden:' + host;
const skipKey = host => 'ignored:' + host;
// Chromium can delay a message to a cold service worker until after an
// article has changed. Mirror only explicit site pauses, never page visits.
const readerPauses = 'readerPausesV1';
// Modern Chrome also exposes the browser namespace. Use the actual
// background type from the package, not the name of the API object.
const mirrorPauses = !!api.runtime.getManifest?.().background?.service_worker;
let indexedPauses = false;
async function cachePauses(pauses) {
  const sites = [...pauses.keys()].sort();
  const prior = (await api.storage.local.get(readerPauses))[readerPauses];
  if (JSON.stringify(prior) !== JSON.stringify(sites)) {
    await api.storage.local.set({[readerPauses]:sites});
  }
  indexedPauses = true;
}
async function articlesEnabled(site) {
  const key = 'articleOff:' + site;
  return (await api.storage.local.get(key))[key] !== true;
}

// Recreate on install or browser startup, never for each worker wake.
async function updatePlayerScripts() {
  if (globalThis.ZapYouTube) await ZapYouTube.sync(api,(await indexRules()).pauses);
}
async function registerMenu() {
  await updatePlayerScripts().catch(()=>{});
  await menu.removeAll();
  menu.create({id: menuId, title: 'Zap ad', contexts: ['all'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']});
}
api.runtime.onInstalled.addListener(registerMenu);
api.runtime.onStartup.addListener(registerMenu);
menu.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== menuId || tab?.id == null) return;
  const choice = {kind:'choose', frame:!!info.frameId};
  if (choice.frame) choice.frameHost = policy.host(info.frameUrl);
  api.tabs.sendMessage(tab.id, choice, {frameId:0}).catch(() => {});
});

// Reconstruct site settings and learned sources from the persistent DNR
// rules on worker startup. Mutations below share one serialized queue.
let catalog, baked;
const sharing = globalThis.ZapSharing?.create(api,policy,()=>{catalog=null;});
function indexRules() {
  if (!catalog) {
    catalog = dnr.getDynamicRules().then(async rules => {
      const pauses = new Map(), sources = new Map(), used = new Set();
      for (const entry of rules) {
        used.add(entry.id);
        const src = policy.ruleSource(entry);
        if (src) {
          const site = entry.condition.initiatorDomains[0];
          if (!sources.has(site)) sources.set(site, new Map());
          sources.get(site).set(policy.sourceKey(src), {src, id:entry.id});
          continue;
        }
        const match = /^\|https?:\/\/([a-z0-9.-]+)\^$/.exec(entry.condition.urlFilter || '');
        if (!match || entry.action.type !== 'allowAllRequests') continue;
        if (!pauses.has(match[1])) pauses.set(match[1], []);
        pauses.get(match[1]).push(entry.id);
      }
      if (mirrorPauses && !indexedPauses) await cachePauses(pauses).catch(()=>{});
      return {pauses, sources, used};
    }).catch(error => { catalog = null; throw error; });
  }
  return catalog;
}
async function change(removeRuleIds, addRules) {
  await dnr.updateDynamicRules({removeRuleIds, addRules});
  catalog = null;
}
async function fixes(site) {
  const k = key(site);
  const result = (await api.storage.local.get(k))[k];
  return Array.isArray(result) ? [...new Set(result.filter(policy.validSelector))].slice(0, 256) : [];
}
async function ignored(site) {
  const k = skipKey(site);
  const result = (await api.storage.local.get(k))[k];
  return Array.isArray(result) ? result.filter(src => policy.validSource(site, src)) : [];
}
async function storeList(k, list) {
  if (list.length) await api.storage.local.set({[k]:list});
  else await api.storage.local.remove(k);
}
async function state(site) {
  const {pauses, sources} = await indexRules();
  let playerReady;
  if (!pauses.has(site) && globalThis.ZapYouTube?.supports(site)) {
    try {
      await updatePlayerScripts();
      playerReady = await api.permissions.contains({origins:['https://' + site + '/*']});
    } catch { playerReady = false; }
  }
  return {ok:true, site, syncStatus:sharing?.status(), paused:pauses.has(site), playerReady,
    articles:await articlesEnabled(site), rules:await fixes(site),
    learned:[...(sources.get(site)?.values() || [])].map(row => row.src),
    skipped:await ignored(site)};
}
async function setPause(site, pause) {
  if (typeof pause !== 'boolean') throw new Error('Invalid setting');
  const {pauses, used} = await indexRules();
  const removeRuleIds = pauses.get(site) || [];
  const prior = removeRuleIds.length ? (await dnr.getDynamicRules()).filter(r=>removeRuleIds.includes(r.id)) : [];
  let id = 1;
  while (used.has(id) || used.has(id + 1)) id += 2;
  const addRules = pause ? policy.allowRules(site, id) : [];
  // Invalidate before editing DNR. An interruption or failed write must leave
  // content scripts waiting for the authoritative background decision.
  if (mirrorPauses) await api.storage.local.remove(readerPauses);
  try {
    await change(removeRuleIds, addRules);
    if (globalThis.ZapYouTube?.supports(site)) {
      try { await updatePlayerScripts(); }
      catch (error) {
        await change(addRules.map(rule=>rule.id), prior);
        await updatePlayerScripts().catch(()=>{});
        throw error;
      }
    }
  } finally {
    if (mirrorPauses) {
      indexedPauses=false;
      catalog=null;
      await indexRules().catch(()=>{});
    }
  }
}
async function learn(site, candidates, restore=false) {
  if (!Array.isArray(candidates) || candidates.length > 16) throw new Error('Invalid source list');
  if (!candidates.length) return [];
  if (!baked) {
    // Packaged data only. Do not store redundant per-site copies of built-in
    // exact rules, even when a slot's src was blocked before it could load.
    baked = fetch(api.runtime.getURL('known.txt')).then(r => r.text())
      .then(text => new Set(text.split('\n'))).catch(error => { baked = null; throw error; });
  }
  const builtIn = await baked;
  const shared = sharing ? (await api.storage.local.get('sharedSnapshot')).sharedSnapshot : null;
  const {sources, used} = await indexRules();
  const present = sources.get(site) || new Map();
  let skipped;
  const next = new Map();
  let id = 100000;
  // Bound the impact of a single untrusted publisher on browser quotas.
  const limit = (dnr.MAX_NUMBER_OF_DYNAMIC_RULES || 5000) - 100;
  for (const src of candidates) {
    if (!policy.validSource(site, src) ||
        (builtIn.has(src.host) && !shared?.filters?.removedExact?.includes(src.host))) continue;
    const until = shared?.allowed?.[src.host];
    if (until === 0 || until*1000 > Date.now()) continue;
    const k = policy.sourceKey(src);
    if (present.has(k) || next.has(k)) continue;
    if (present.size + next.size >= 96 || used.size + next.size >= limit) break;
    if (!restore) {
      skipped ??= new Set((await ignored(site)).map(policy.sourceKey));
      if (skipped.has(k)) continue;
    }
    while (used.has(id)) id++;
    next.set(k, policy.sourceRule(site, src, id++));
  }
  if (!next.size) return [];
  // Mutations are serialized. Extend the live index only after the browser
  // has committed this batch, avoiding a full rules read for the next one.
  await dnr.updateDynamicRules({removeRuleIds:[],addRules:[...next.values()]});
  if (sharing) {
    const saved = new Map((await dnr.getDynamicRules()).map(r=>[r.id,r]));
    for (const [k,rule] of next) {
      const found = saved.get(rule.id);
      const src = found && policy.ruleSource(found);
      if (!src || found.condition.initiatorDomains[0] !== site || policy.sourceKey(src)!==k) {
        catalog = null;
        throw Error('Unverified network rule');
      }
    }
  }
  const learned = [];
  for (const [k, rule] of next) {
    const src = policy.ruleSource(rule);
    present.set(k,{src,id:rule.id});
    used.add(rule.id);
    learned.push(src);
  }
  sources.set(site,present);
  return learned;
}
async function disableSources(site, sources) {
  const existing = (await indexRules()).sources.get(site);
  if (!existing) return;
  const cut = new Map();
  for (const src of sources) {
    if (!policy.validSource(site, src)) continue;
    const k = policy.sourceKey(src);
    if (existing.has(k)) cut.set(k, existing.get(k));
  }
  if (!cut.size) return;
  const before = await ignored(site);
  const items = [...cut.values()];
  // Suppress automatic re-learning after a user disables a source.
  await storeList(skipKey(site), [...before, ...items.map(row => row.src)]);
  try { await change(items.map(row => row.id), []); }
  catch (e) { await storeList(skipKey(site), before); throw e; }
}
async function restoreSource(site, src) {
  if (!policy.validSource(site, src)) throw new Error('Unsupported source');
  const before = await ignored(site);
  const other = before.filter(item => policy.sourceKey(item) !== policy.sourceKey(src));
  if (other.length === before.length) throw new Error('Unknown source');
  const added = await learn(site, [src], true);
  if (!added.length && !(await indexRules()).sources.get(site)?.has(policy.sourceKey(src)) &&
      !(await baked).has(src.host)) throw new Error('Rule limit reached');
  await storeList(skipKey(site), other);
}
async function removeSelector(site, selector) {
  if (!policy.validSelector(selector)) throw new Error('Invalid rule');
  const saved = await fixes(site);
  if (!saved.includes(selector)) return;
  await sharing?.removed(site,selector);
  await storeList(key(site), saved.filter(s => s !== selector));
}

async function applyCSS(sender, css, undo=false) {
  // Bind to this navigation, not a future page which reuses the tab.
  const target = {tabId:sender.tab.id};
  if (sender.documentId && !globalThis.browser) {
    target.documentIds = [sender.documentId];
  } else {
    if (policy.host((await api.tabs.get(sender.tab.id)).url) !== policy.host(sender.url)) return;
    target.frameIds = [0];
  }
  const args = {target, css, origin:'USER'};
  if (undo) await api.scripting.removeCSS(args);
  else await api.scripting.insertCSS(args);
}
async function dispatch(m, sender) {
  if (sender.id !== api.runtime.id || !m) throw new Error('Invalid sender');
  const popup = sender.url === api.runtime.getURL('popup.html');
  if (popup) {
    if (m.kind==='preference') return ZapNetwork.change(m.key,m.value);
    if (m.kind==='backup') {
      const saved=await ZapNetwork.backup(m.value);
      if (sharing && m.value==='restore') await sharing.check(updatePlayerScripts);
      return saved;
    }
    const site = m.site;
    if (!policy.validHost(site)) throw new Error('Invalid site');
    if (m.kind === 'pause') await setPause(site, m.value);
    if (m.kind === 'articles' && typeof m.value === 'boolean') {
      const key = 'articleOff:' + site;
      if (m.value) await api.storage.local.remove(key);
      else await api.storage.local.set({[key]:true});
    }
    if (m.kind === 'remove') await removeSelector(site, m.selector);
    if (m.kind === 'disable') await disableSources(site, [m.src]);
    if (m.kind === 'restore') await restoreSource(site, m.src);
    return state(site);
  }

  const site = policy.host(sender.url);
  if (!site || sender.tab?.id == null || sender.frameId !== 0) throw new Error('Unsupported page');
  if (m.kind === 'undo') {
    if (m.sources?.length) await disableSources(site, m.sources);
    if (m.selector) {
      await removeSelector(site, m.selector);
      try { await applyCSS(sender, m.selector + '{display:none!important}', true); }
      catch { return {ok:true, reload:true}; }
    }
    return {ok:true};
  }
  if ((await indexRules()).pauses.has(site)) return {ok:false, paused:true};
  if (m.kind==='recover') return ZapNetwork.recover(site,m.item,sender.tab.id,(await indexRules()).sources.get(site));
  if (m.kind === 'load') {
    const [selectors, articles] = await Promise.all([fixes(site), articlesEnabled(site)]);
    // An unavailable stylesheet in a loading tab must not disable independent
    // article filtering. The site pause and article preference still apply.
    try { await applyCSS(sender, policy.appearance(site, selectors)); }
    catch { return {ok:true, articles, css:false}; }
    return {ok:true, articles};
  } else if (m.kind === 'detect') {
    return {ok:true, added:(await learn(site, m.sources)).length};
  } else if (m.kind === 'save') {
    const rules = await fixes(site);
    if (m.selector != null && !policy.validSelector(m.selector)) throw new Error('Invalid rule');
    const result = {ok:true, sources:[], selector:null};
    if (m.selector && !rules.includes(m.selector) && rules.length < 256) {
      await storeList(key(site), [...rules, m.selector]);
      result.selector = m.selector;
      try { await applyCSS(sender, m.selector + '{display:none!important}'); }
      catch { result.reload = true; }
    }
    try { result.sources = await learn(site, m.sources || []); }
    catch { result.networkError = true; }
    result.ok = !!result.selector || result.sources.length > 0;
    return result;
  } else if (m.kind !== 'canChoose') throw new Error('Unsupported request');
  return {ok:true};
}
let edits = Promise.resolve();
api.runtime.onMessage.addListener((message, sender, answer) => {
  if (message?.kind === 'playerActive' || message?.kind === 'sponsorSegments' || message?.kind === 'sponsorStatus') return false;
  const run = async () => {
    const panel = sender.id===api.runtime.id && sender.url===api.runtime.getURL('popup.html');
    if (panel && message?.kind==='state' && sharing) await sharing.check(updatePlayerScripts);
    const result = await dispatch(message, sender);
    if (sharing && result?.ok && (message.kind==='detect' ? result.added>0 :
        ['save','remove','disable','restore','undo'].includes(message.kind))) {
      await sharing.check(updatePlayerScripts);
      if (panel) return state(message.site);
    }
    return result;
  };
  let task;
  if (['preference','backup','recover','detect','save','pause','articles','remove','disable','restore','undo','state'].includes(message?.kind)) {
    task = edits.then(run);
    edits = task.catch(() => {});
  } else task = run();
  task.then(answer, () => answer({ok:false}));
  return true;
});
// Repair missing registrations after an unpacked extension reload or an
// interrupted update, even when the browser does not emit onInstalled.
updatePlayerScripts().catch(()=>{});
if (mirrorPauses) indexRules().catch(()=>{});

sharing?.start(() => {
  edits = edits.then(()=>sharing.check(updatePlayerScripts)).catch(()=>{});
});
