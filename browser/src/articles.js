// Top-frame cosmetic filtering. No requests, cookies, account changes or synthetic clicks.
(() => {
  'use strict';
  const articles = 'article,[role="article"],[itemprop~="articleBody"],.article-body,.article-content,.story-body,.entry-content,.post-content,[data-article-body]';
  const articleHint = articles + ',meta[property="og:type"][content="article" i]';
  const dialogs = 'dialog[open],[role="dialog"],[aria-modal="true"],[popover]';
  const hints = ['paywall','pay-wall','subscribe','subscription','metered','regwall','reader-revenue','gateway','overlay','popup','modal','membership-wall','poool','pelcro','zephr'];
  const candidates = dialogs + ',[data-paywall],[data-subscription-wall],iframe[title*="subscr" i],' +
    hints.flatMap(h => ['[id*="'+h+'" i]','[class*="'+h+'" i]','[data-testid*="'+h+'" i]']).join(',');
  const shade = '.modal-backdrop,.tp-backdrop,.modal-overlay,.overlay-backdrop,[data-backdrop],[class*="backdrop" i],[id*="backdrop" i],[class*="scrim" i]';
  const guard = 'form,input,select,textarea,[contenteditable]:not([contenteditable="false"]),[role="alertdialog"],[autocomplete^="cc-"],[data-checkout]';
  const protectedName = /cookie|consent|privacy|checkout|billing|account|login|log-in|sign-in|signin|payment|password|newsletter|comment|captcha|preferences|onetrust|didomi|manage[-_ ]?subscr/i;
  const protectedText = /\b(?:accept all|reject all|cookies?|consent|privacy choices|sign in with|enter your (?:email|password)|complete (?:your )?(?:purchase|order|subscription)|cancel (?:your )?subscription|newsletter|payment method|manage subscription)\b/i;
  const strong = /pay[-_ ]?wall|subscription[-_ ]?(?:wall|modal|overlay|gateway|gate|popup)|subscribe[-_ ]?(?:popup|modal|overlay|wall)|meter(?:ed)?[-_ ]?(?:wall|gate|modal)/i;
  const offer = /\b(?:subscri(?:be|ption)|subscribers? only|free article(?:s)? (?:remaining|limit)|reached (?:your|the) (?:monthly |free )?(?:article |reading )?limit|unlock (?:this|the) (?:article|story)|unlimited (?:digital )?access|suscr[ií]bete|suscripci[oó]n|abonnez[- ]vous|abonnement|abonnieren|assine para|assinar para|abbonati|abonneer)\b/i;
  const reading = /(?:continue|keep|finish|start) reading|(?:read|access) (?:the |this |more |full )?(?:full )?(?:article|story|report|post)|article limit|free articles?|unlimited (?:digital )?access|subscribe (?:today|now|to read)|subscriber[s -]+only|suscr[ií]bete|seguir leyendo|continuer (?:à|la) li|abonnez[- ]vous|weiterlesen|abonnieren|assine para|assinar para|abbonati|abonneer/i;
  const hint = /pay[-_]?wall|subscri|metered|regwall|revenue|modal|dialog|gateway|overlay|popup|backdrop|scrim|membership-wall|poool|pelcro|zephr/i;
  const lock = /^(hidden|clip)$/;
  let started = false;

  function label(el) {
    return [el.id,el.className,el.getAttribute('data-testid'),el.getAttribute('aria-label'),
      el.getAttribute('title')].join(' ').slice(0,600);
  }

  // Require already rendered paragraphs, not just an article tag around a teaser or a feed card.
  function story() {
    if (!document.body) return;
    let roots = document.querySelectorAll(articles);
    if (!roots.length && document.querySelector('meta[property="og:type"][content="article" i]'))
      roots = document.querySelectorAll('main,[role="main"]');
    for (let i=0; i<Math.min(roots.length,8); i++) {
      const root = roots[i];
      if (root.closest('nav,form,[role=feed],dialog,[role=dialog],[hidden]') || !root.getClientRects().length) continue;
      const css = getComputedStyle(root);
      if (css.visibility !== 'visible' || css.opacity === '0' || css.filter.includes('blur(')) continue;
      let chars = 0, paragraphs = 0;
      const lines = root.getElementsByTagName('p');
      for (let j=0; j<Math.min(lines.length,24); j++) {
        const line = lines[j];
        if (line.closest('aside,form,nav,footer,dialog,[role=dialog],[aria-modal=true],[hidden]') ||
            !line.getClientRects().length) continue;
        const style = getComputedStyle(line);
        if (style.visibility !== 'visible' || style.opacity === '0' || style.filter.includes('blur(')) continue;
        const length = line.textContent.trim().length;
        if (length < 35) continue;
        chars += length;
        if ((++paragraphs >= 2 && chars >= 280) || chars >= 850) return root;
      }
    }
  }

  function visible(el) {
    const rect = el.getBoundingClientRect();
    return rect.width >= 125 && rect.height >= 64 && rect.top < innerHeight && rect.bottom > 0 &&
      rect.left < innerWidth && rect.right > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  function protectedPanel(panel) {
    if (panel.matches(guard) || panel.querySelector(guard) || protectedName.test(label(panel))) return true;
    const title = panel.querySelector('h1,h2,h3,[role=heading]')?.textContent.trim() || '';
    return /^(sign in|log in|register|create (?:an? |your )?account|manage |my subscription|payment|join our newsletter)/i.test(title) ||
      protectedText.test(panel.textContent.slice(0,2200).replace(/\s+/g,' '));
  }

  function overlay(el, root) {
    if (el === document.body || el === document.documentElement || el.contains(root) ||
        el.closest('header,nav,footer,form,[role=alertdialog]') || !visible(el)) return;
    let panel;
    for (let n=el, depth=0; n && n!==document.body && depth<5; n=n.parentElement, depth++) {
      if (n.contains(root) || n.matches('main,article,[role=main],nav,header,footer')) break;
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || n.matches('dialog[open],:popover-open') ||
          (p === 'absolute' && n.matches(candidates) && (n.matches(dialogs) || strong.test(label(n))))) {
        if (!visible(n)) break;
        panel = n;
      }
    }
    if (!panel || panel.querySelector(articles) || protectedPanel(panel)) return;
    const name = label(panel) + ' ' + label(el);
    if (protectedName.test(name)) return;
    const text = (panel.textContent.slice(0,2200) + ' ' + (panel.querySelector('iframe')?.title || '')).replace(/\s+/g,' ');
    const marked = strong.test(name) || panel.hasAttribute('data-paywall') || panel.hasAttribute('data-subscription-wall');
    if (!(marked && (offer.test(text) || reading.test(text) || /pay[-_ ]?wall/i.test(name)) ||
        offer.test(text) && reading.test(text))) return;
    return panel;
  }

  function start() {
    if (started || window !== window.top || !/^https?:$/.test(location.protocol)) return;
    started = true;
    const hidden = new Map(), fixed = new Map();
    let root, page = location.pathname, intentional = 0;
    const active = () => [...hidden.keys()].some(el => el.isConnected && hidden.get(el).panel);

    function replace(node, property, value, changes) {
      if (node.style.getPropertyValue(property) === value && node.style.getPropertyPriority(property) === 'important') return;
      if (!changes.has(property)) changes.set(property,[node.style.getPropertyValue(property),node.style.getPropertyPriority(property),value]);
      node.style.setProperty(property,value,'important');
    }
    function restore(node, changes) {
      for (const [property,[value,priority,ours]] of changes) {
        if (node.style.getPropertyPriority(property) === 'important' && node.style.getPropertyValue(property) === ours)
          node.style.setProperty(property,value,priority);
      }
    }
    function reset() {
      for (const [el, record] of hidden) if (el.isConnected) restore(el,record.styles);
      hidden.clear();
      for (const [el,styles] of fixed) restore(el,styles);
      fixed.clear();
      root = null;
      page = location.pathname;
    }
    function hide(node, panel) {
      if (!hidden.has(node)) {
        if (hidden.size >= 24) return;
        hidden.set(node,{panel,styles:new Map()});
      }
      // A native modal keeps the rest of the document inert even with display:none.
      if (node.matches('dialog[open]')) node.close();
      if (node.matches(':popover-open')) node.hidePopover();
      replace(node,'display','none',hidden.get(node).styles);
    }
    function unlock() {
      if (!active() || !document.body) return;
      for (const el of document.querySelectorAll('dialog[open],[aria-modal=true],[role=dialog],[role=alertdialog]'))
        if (!hidden.has(el) && visible(el)) return;
      for (const el of [document.documentElement,document.body]) {
        const style = getComputedStyle(el);
        const changes = fixed.get(el) || new Map();
        const stuck = style.position === 'fixed' && el === document.body;
        const offset = stuck ? -parseFloat(style.top) : 0;
        if (lock.test(style.overflowY)) replace(el,'overflow-y',el===document.body ? 'visible' : 'auto',changes);
        if (style.touchAction === 'none') replace(el,'touch-action','auto',changes);
        if (style.pointerEvents === 'none') replace(el,'pointer-events','auto',changes);
        if (stuck) {
          replace(el,'position','static',changes);
          if (offset>0) window.scrollTo(0,offset);
        }
        if (changes.size) fixed.set(el,changes);
      }
    }
    function scan(nodes) {
      if (page !== location.pathname || root && !root.isConnected) reset();
      if (!document.body || performance.now() < intentional) return;
      for (const el of hidden.keys()) if (!el.isConnected) hidden.delete(el);
      if (hidden.size && !active()) reset();
      const found = new Set(), backdrops = new Set();
      function consider(el) {
        if (el.matches(shade)) backdrops.add(el);
        if (el.matches(candidates)) found.add(el);
      }
      for (const n of nodes) {
        if (!n.isConnected) continue;
        if (n !== document) consider(n);
        if (n.firstElementChild) {
          for (const el of n.querySelectorAll(candidates+','+shade)) {
            consider(el);
            if (found.size >= 64) break;
          }
        }
      }
      if (found.size && !root) root = story();
      if (!root) return;
      // Dialog frameworks can reuse the same element when the user starts a different flow.
      for (const [el,r] of hidden) {
        if (r.panel && protectedPanel(el)) { reset(); return; }
      }
      for (const el of found) {
        if (hidden.has(el) && !el.getClientRects().length) continue;
        const panel = overlay(el,root);
        if (!panel) continue;
        hide(panel,true);
        // Only consider a sibling backdrop associated with this popup.
        if (panel.parentElement) for (const e of panel.parentElement.children) {
          if (e !== panel && e.matches(shade)) backdrops.add(e);
        }
      }
      if (!active()) return;
      for (const other of document.querySelectorAll(dialogs))
        if (!hidden.has(other) && visible(other)) return;
      for (const el of backdrops) {
        if (el.contains(root) || !visible(el) || el.textContent.trim() || el.querySelector('button,a,form,iframe,dialog') ||
            !['fixed','absolute'].includes(getComputedStyle(el).position)) continue;
        if ([...hidden].some(([n,r]) => r.panel && n.parentElement === el.parentElement)) hide(el,false);
      }
      unlock();
    }

    // A user following a subscription or account control should still get the site's own UI.
    window.addEventListener('click', event => {
      if (!event.isTrusted) return;
      const button = event.target.closest?.('a,button,[role=button]');
      if (button && /subscri|sign in|log in|join now|account|membership|checkout/i.test(
          label(button)+' '+button.textContent.slice(0,100))) intentional = performance.now()+12000;
    },true);

    // Mutation callbacks run before the next paint. On non-articles only look for
    // an inserted story (client-side navigation), without watching style mutations.
    let watching = false;
    function watchArticle() {
      if (watching) return;
      watching = true;
      observer.observe(document,{subtree:true,childList:true,attributes:true,
        attributeFilter:['aria-modal','aria-hidden','role','open','hidden','class','id','style','data-paywall','data-subscription-wall']});
      scan([document]);
    }
    const observer = new MutationObserver(records => {
      if (!watching) {
        for (const rec of records) for (const node of rec.addedNodes) {
          if (node.nodeType === 1 && (node.matches(articleHint) || node.firstElementChild && node.querySelector(articleHint))) {
            watchArticle();
            return;
          }
        }
        return;
      }
      const nodes = new Set();
      let locks = false;
      for (const rec of records) {
        const el = rec.target;
        if (rec.type === 'attributes') {
          if (el === document.body || el === document.documentElement) { locks = true; continue; }
          if (el.localName === 'dialog' || el.hasAttribute('aria-modal') || el.getAttribute('role') === 'dialog' ||
              hint.test(label(el)) || el.hasAttribute('data-paywall')) nodes.add(el);
        } else {
          for (const node of rec.addedNodes) {
            if (node.nodeType === 1 && (node.firstElementChild || node.localName === 'iframe' ||
                node.localName === 'dialog' || hint.test(label(node)) || node.hasAttribute('role') ||
                node.hasAttribute('data-paywall'))) nodes.add(node);
          }
          if (el.nodeType === 1 && el!==document.body && el!==document.documentElement && !nodes.has(el)) {
            if (hint.test(label(el)) || el.hasAttribute('aria-modal') || el.getAttribute('role') === 'dialog') nodes.add(el);
            else if (hidden.size || el.localName === 'p' || /^h[123]$/.test(el.localName)) {
              const panel = el.closest(dialogs);
              if (panel) nodes.add(panel);
            }
          }
        }
        if (nodes.size>64) { nodes.clear(); nodes.add(document); break; }
      }
      if (nodes.size) scan(nodes);
      if (locks && !nodes.size) unlock();
    });
    observer.observe(document,{subtree:true,childList:true});
    const initial = () => {
      if (watching) scan([document]);
      else if (document.querySelector(articleHint)) watchArticle();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',initial,{once:true});
    window.addEventListener('pageshow',e => { if (e.persisted) initial(); });
    window.addEventListener('popstate',initial);
    initial();
  }
  globalThis.ZapArticles = Object.freeze({start});
})();
