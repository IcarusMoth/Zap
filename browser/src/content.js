(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const policy = globalThis.ZapPolicy;
  let recent, dismiss = () => {};
  const site = location.hostname;
  const media = 'img[src],img[srcset],iframe[src],video[src],video[poster],audio[src],video source[src],audio source[src],picture source[srcset],script[src]';
  const resourceTags = new Set(['img','iframe','script','video','audio','source']);
  const slots = policy.slotSelector(site);
  // Start the page protections and reader independently of the browser worker when we
  // already know the user's pause and site settings. start() is idempotent.
  if (api.runtime.getManifest?.().background?.service_worker) {
    const key = 'articleOff:' + site;
    api.storage.local.get(['readerPausesV1',key]).then(settings => {
      const paused = settings.readerPausesV1;
      if (Array.isArray(paused) && !paused.includes(site)) {
        globalThis.ZapStart?.().catch(()=>{});
        if (settings[key] !== true) globalThis.ZapArticles?.start();
      }
    }).catch(()=>{});
  }
  api.runtime.sendMessage({kind:'load'}).then(status => {
    if (status?.ok) globalThis.ZapStart?.().catch(()=>{});
    if (status?.ok && status.articles !== false) globalThis.ZapArticles?.start();
    if (status?.ok && policy.learnableSite(site)) observeSlots();
  }).catch(() => {});

  // Read URLs only after verifying slot ancestry or on explicit Zap.
  function addSource(el, output, limit) {
    function add(raw,role) {
      if (!raw || output.size >= limit) return;
      const src = policy.source(site, raw, role);
      if (src) output.set(policy.sourceKey(src), src);
    }
    const tag = el.localName;
    if (tag === 'img' || (tag === 'source' && el.parentElement?.localName === 'picture')) {
      add(el.currentSrc || el.src, 'image');
      // Hidden responsive slots may never be selected for a first load.
      // Take only an explicit network candidate, never a data URL or descriptor.
      if (!el.currentSrc && el.srcset) add(/^\s*(https?:\/\/[^\s,]+)/i.exec(el.srcset)?.[1], 'image');
    } else if (tag === 'iframe') add(el.src, 'sub_frame');
    else if (tag === 'script') add(el.src, 'script');
    else if (tag === 'video' || tag === 'audio' || tag === 'source') {
      add(el.currentSrc || el.src, 'media');
      if (tag === 'video') add(el.poster, 'image');
    }
  }
  function collect(node, output, limit=16) {
    if (node.matches(media)) addSource(node, output, limit);
    for (const el of node.querySelectorAll(media)) {
      if (output.size >= limit) break;
      addSource(el, output, limit);
    }
  }

  // CSS hides slots immediately. Learning only examines new resource-bearing
  // subtrees. A feed or live chat can add hundreds of text nodes at a time.
  function observeSlots() {
    const seen = new Set(), pending = new Set();
    let timer;
    function queue(node, attr) {
      if (!(node instanceof HTMLElement)) return;
      const resource = resourceTags.has(node.localName);
      if (attr === 'src' || attr === 'srcset' || attr === 'poster') {
        if (!resource) return;
      } else {
        if (!resource && !node.firstElementChild) return;
        // Sites change classes frequently on ordinary containers. Reject
        // those cheaply before querying descendants or scheduling work.
        if (attr === 'class' && !/ad|gpt-|dfp-|trc_|google-auto-/.test(node.className)) return;
        if (attr === 'id' && !/ad|aswift_|taboola-/.test(node.id)) return;
        if (attr && !node.matches(slots)) return;
      }
      pending.add(node);
    }
    const observer = new MutationObserver(records => {
      if (pending.has(document)) return;
      for (const record of records) {
        if (record.type === 'attributes') queue(record.target,record.attributeName);
        else for (const node of record.addedNodes) {
          queue(node);
          if (pending.size >= 2048) break;
        }
        // Keep retained nodes bounded during unusually large DOM replacements.
        if (pending.size >= 2048) {
          pending.clear();
          pending.add(document);
          break;
        }
      }
      if (pending.size && !timer) timer = setTimeout(scan, 250);
    });
    function scan() {
      timer = null;
      const found = new Map();
      function consider(el) {
        if (el.closest(slots)) addSource(el, found, 96);
      }
      for (const node of pending) {
        if (node !== document) {
          if (!node.isConnected) continue;
          // A queued ancestor already covers this subtree.
          let parent = node.parentElement;
          while (parent && !pending.has(parent)) parent = parent.parentElement;
          if (parent) continue;
          if (resourceTags.has(node.localName) && node.matches(media)) consider(node);
        }
        if (node === document || node.firstElementChild) {
          for (const el of node.querySelectorAll(media)) {
            consider(el);
            if (found.size >= 96) break;
          }
        }
        if (found.size >= 96) break;
      }
      pending.clear();
      const fresh = [];
      for (const [k, src] of found) {
        if (seen.has(k)) continue;
        seen.add(k);
        fresh.push(src);
        if (seen.size >= 96) { observer.disconnect(); break; }
      }
      while (fresh.length) {
        api.runtime.sendMessage({kind:'detect', sources:fresh.splice(0,16)})
          .then(reply => { if (reply?.paused) observer.disconnect(); })
          .catch(() => observer.disconnect());
      }
    }
    const start = () => {
      observer.observe(document, {subtree:true, childList:true, attributes:true,
        attributeFilter:['src','srcset','poster','id','class','data-ad-slot','data-ad-unit',
          'data-ad-unit-id','data-advertisement-id','data-ad-client','data-widget-type',
          'data-advertising-id','data-google-query-id','data-mode','data-native-ad-id',
          'data-ad-zone','data-ad-placement','data-dfp-slot','data-advertisement-slot',
          'data-ad-slot-id','data-ad-unit-path','data-ad-format']});
      pending.add(document);
      scan();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once:true});
    else start();
  }

  // Chromium does not supply a target element in its context-menu event.
  // Hold only a weak reference. Inspect it only on the explicit Zap command.
  window.addEventListener('contextmenu', event => {
    if (!event.isTrusted) return;
    recent = {element: new WeakRef(event.target), time: performance.now()};
  }, true);

  function unique(selector, element) {
    if (!policy.validSelector(selector)) return false;
    const found = document.querySelectorAll(selector);
    return found.length === 1 && found[0] === element;
  }
  function allowed(element) {
    if (!(element instanceof HTMLElement) || !element.isConnected || element.isContentEditable ||
        element.getRootNode() !== document || !policy.tag.test(element.localName)) return false;
    if (element.closest('form,[contenteditable],dialog,nav,main[role="application"]') ||
        element.querySelector('form,input,textarea,[contenteditable],dialog')) return false;
    const rect = element.getBoundingClientRect();
    return rect.width >= 6 && rect.height >= 6 &&
      rect.width * rect.height < innerWidth * innerHeight * 0.70;
  }
  function selectorFor(element) {
    if (!allowed(element)) return null;
    let suffix = '';
    for (let node = element, depth = 0; node && depth < 4; node = node.parentElement, depth++) {
      const tag = node.localName;
      if (!policy.tag.test(tag)) break;
      const classes = Array.from(node.classList).filter(policy.validToken).slice(0, 6);
      const pieces = [];
      if (policy.validToken(node.id)) pieces.push('#' + node.id);
      for (const cls of classes) pieces.push('.' + cls);
      if (classes.length >= 2) pieces.push('.' + classes[0] + '.' + classes[1]);
      for (const part of pieces) {
        const candidate = tag + part + suffix;
        if (unique(candidate, element)) return candidate;
      }
      suffix = ' > ' + tag + (classes[0] ? '.' + classes[0] : '') + suffix;
    }
    return null;
  }

  // Brief, isolated status with a trusted-click Undo. Do not move focus or
  // inject any page-provided markup.
  function notice(message, undo) {
    dismiss();
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
    const shadow = host.attachShadow({mode:'closed'});
    function make(tag, text, style, parent) {
      const el = document.createElement(tag);
      el.textContent = text;
      el.style.cssText = style;
      parent.appendChild(el);
      return el;
    }
    const box = make('section', '', 'font:13px/1.45 system-ui;color:#fafafa;background:linear-gradient(145deg,#242424,#090909);border:1px solid #505050;border-radius:20px;padding:13px 15px;position:fixed;right:16px;bottom:16px;max-width:min(345px,calc(100vw - 64px));pointer-events:auto;box-shadow:0 10px 40px #0006;overflow-wrap:anywhere;display:flex;align-items:center;gap:10px', shadow);
    box.setAttribute('role','status');
    make('span', message, 'color:#eee', box);
    function button(label, run) {
      const el = make('button', label, 'cursor:pointer;border-radius:18px;border:1px solid #555;padding:6px 11px;font:600 13px system-ui;background:white;color:black', box);
      el.type = 'button';
      el.addEventListener('click', async e => {
        e.stopPropagation();
        if (!e.isTrusted || !host.isConnected || el.disabled) return;
        el.disabled = true;
        await run();
      });
    }
    const close = () => dismiss();
    const escape = e => { if (e.key === 'Escape') close(); };
    const timer = setTimeout(close, 10000);
    dismiss = () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('pagehide', close);
      host.remove();
      dismiss = () => {};
    };
    if (undo) button('Undo', async () => {
      try {
        const restored = await undo();
        if (!host.isConnected) return;
        if (!restored?.ok) throw new Error('Unsupported');
        if (restored.reload) notice('Rule removed. Reload this tab to restore the item.');
        else close();
      } catch {
        if (host.isConnected) notice('Unable to undo here. Open Zap in the toolbar to review rules.');
      }
    });
    else button('Close', close);
    document.documentElement.appendChild(host);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('pagehide', close);
  }
  function frameFor(host) {
    if (!host) return null;
    const frames = [...document.querySelectorAll('iframe[src]')].filter(el => policy.host(el.src) === host);
    return frames.length === 1 ? frames[0] : null;
  }
  globalThis.ZapProvider=async element=>{
    if (!allowed(element)) return;
    const sources=new Map();
    collect(element,sources);
    const list=[...sources.values()];
    if (!list.length) return notice('No verified ad source. Choose an element rule instead.');
    const claims=[...new Set(list.map(src=>src.host+src.prefix))].join('\n');
    if (!confirm('Block these ad sources on '+site+'?\n'+claims)) return;
    const reply=await api.runtime.sendMessage({kind:'save',selector:null,sources:list});
    if (reply?.sources?.length) notice('Source saved. Reload to apply.',
      ()=>api.runtime.sendMessage({kind:'undo',sources:reply.sources}));
    else notice('No new source saved.');
  };
  async function zap(element) {
    const response = await api.runtime.sendMessage({kind:'canChoose'});
    if (!response?.ok) {
      notice(response?.paused ? 'Resume browser filtering here to add a rule.' : 'This page is unavailable.');
      return;
    }
    if (!allowed(element)) {
      notice('No supported target. Right-click the outer ad container.');
      return;
    }
    const selector = selectorFor(element);
    const candidates = new Map();
    collect(element, candidates);
    if (!selector && !candidates.size) {
      notice('No stable selector or ad source found. Try the outer container.');
      return;
    }
    const reply = await api.runtime.sendMessage({kind:'save', selector, sources:[...candidates.values()]});
    if (!reply?.ok) {
      notice('No new rule saved. Check existing rules in the toolbar.');
      return;
    }
    let restore = () => {};
    // A unique selector may be unavailable for a rotating ad frame. Hide
    // this instance while the new source rule handles future requests.
    if (!reply.selector && element.isConnected) {
      const old = element.style.getPropertyValue('display');
      const priority = element.style.getPropertyPriority('display');
      element.style.setProperty('display', 'none', 'important');
      restore = () => element.style.setProperty('display', old, priority);
    }
    const copy = reply.reload ? 'Rule saved. Reload to apply.' :
      reply.networkError ? 'Element hidden. Source rule unavailable.' :
      reply.sources.length ? (reply.selector ? 'Element hidden. Source rule verified.' : 'Source rule verified.') :
      'Element hidden on this site.';
    notice(copy, async () => {
      const result = await api.runtime.sendMessage({kind:'undo', selector:reply.selector, sources:reply.sources});
      if (result?.ok) restore();
      return result;
    });
  }
  api.runtime.onMessage.addListener((message, sender, answer) => {
    if (!api.runtime.id || sender?.id !== api.runtime.id) return;
    if (message?.kind === 'readerStatus' || message?.kind === 'openReader') {
      if (window.top !== window || !site || message.site !== site || policy.host(location.href) !== site ||
          (sender.url && sender.url !== api.runtime.getURL('popup.html'))) return;
      const open = message.kind === 'openReader';
      const key = 'articleOff:' + site;
      const reply = value => answer(open ? {opened:value} : {available:value});
      // Recheck the live site pause and opt-out even if the tab has not reloaded.
      Promise.all([api.runtime.sendMessage({kind:'canChoose'}), api.storage.local.get(key)])
        .then(([state,values]) => {
          const reader = globalThis.ZapArticles;
          const ready = state?.ok === true && !state.paused && values[key] !== true &&
            reader?.available() === true;
          reply(ready && (!open || reader.openReader() === true));
        }).catch(() => reply(false));
      return true;
    }
    if (message?.kind !== 'choose') return;
    const element = message.frame ? frameFor(message.frameHost) :
      recent && performance.now() - recent.time < 30000 ? recent.element.deref() : null;
    recent = null;
    zap(element).catch(() => notice('Unable to apply the rule. Reload this tab and try again.'));
  });
})();
