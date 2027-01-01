// Top-frame cosmetic filtering. No requests, cookies, account changes or synthetic clicks.
(() => {
  'use strict';
  const articles = 'article,[role="article"],[itemprop~="articleBody"],.article-body,.article-content,.story-body,.entry-content,.post-content,[data-article-body],' +
    '[data-testid="article-body" i],[data-testid="articleBody" i],[data-component="article-body" i],[data-component="story-body" i],[itemtype$="/NewsArticle"]';
  const articleHint = articles + ',meta[property="og:type"][content="article" i]';
  const dialogs = 'dialog[open],[role="dialog"],[aria-modal="true"],[popover]';
  const hints = ['paywall','pay-wall','subscribe','subscription','metered','regwall','reader-revenue','gateway','overlay','popup','modal','membership-wall','poool','pelcro','zephr','piano-offer','access-wall','reader-offer','conversion-wall'];
  const subscribeLink = 'a[href*="/subscribe" i],a[href*="/subscription" i],a[href*="//subscribe." i]';
  const candidates = dialogs + ',' + subscribeLink + ',[data-paywall],[data-subscription-wall],iframe[title*="subscr" i],iframe[title*="paywall" i],' +
    hints.flatMap(h => ['id','class','data-testid','data-component'].map(k => '['+k+'*="'+h+'" i]')).join(',');
  const shade = '.modal-backdrop,.tp-backdrop,.modal-overlay,.overlay-backdrop,[data-backdrop],[class*="backdrop" i],[id*="backdrop" i],[class*="scrim" i]';
  const guard = 'form,input:not([type="hidden"]):not([type="radio"]),select,textarea,[contenteditable]:not([contenteditable="false"]),[role="alertdialog"],[autocomplete^="cc-"],[data-checkout]';
  const protectedName = /cookie|consent|privacy|checkout|billing|account|login|log-in|sign-in|signin|payment|password|newsletter|comment|captcha|preferences|onetrust|didomi|manage[-_ ]?subscr/i;
  const protectedText = /\b(?:accept all|reject all|cookies?|consent|privacy choices|sign in with|enter your (?:email|password)|complete (?:your )?(?:purchase|order|subscription)|cancel (?:your )?subscription|newsletter|payment method|manage subscription)\b/i;
  const strong = /pay[-_ ]?wall|(?:subscription|subscribe|meter(?:ed)?)[-_ ]?(?:wall|modal|overlay|gateway|gate|popup|drawer)|(?:membership|conversion|access)[-_ ]?wall|reader[-_ ]?(?:revenue|offer)|gateway[-_ ]?(?:content|container|modal)/i;
  const offer = /\b(?:subscri(?:be|ption)|subscribers? only|free article(?:s)? (?:remaining|limit)|reached (?:your|the) (?:monthly |free )?(?:article |reading )?limit|unlock (?:this|the) (?:article|story)|unlimited (?:digital )?access|suscr[ií]bete|suscripci[oó]n|abonnez[- ]vous|abonnement|abonnieren|assine para|assinar para|abbonati|abonneer)\b/i;
  const reading = /(?:continue|keep|finish|start) reading|(?:read|access|unlock) (?:the rest of )?(?:the |this |more |full )?(?:full )?(?:article|story|report|post)|article limit|free articles?|unlimited (?:digital |online )?access|subscribe (?:today|now|to read)|subscriber[s -]+only|suscr[ií]bete|seguir leyendo|continuer (?:à|la) li|abonnez[- ]vous|weiterlesen|abonnieren|assine para|assinar para|abbonati|abonneer/i;
  const hint = /pay[-_]?wall|subscri|metered|regwall|revenue|modal|dialog|gateway|overlay|popup|backdrop|scrim|(?:membership|conversion|access)-wall|reader-offer|piano-offer|poool|pelcro|zephr/i;
  const lock = /^(hidden|clip)$/;
  let started = false;

  function label(el) {
    return [el.id,el.className,el.getAttribute('data-testid'),el.getAttribute('data-component'),el.getAttribute('aria-label'),
      el.getAttribute('title')].join(' ').slice(0,600);
  }

  // Require already rendered paragraphs, not just an article tag around a teaser or a feed card.
  function story() {
    if (!document.body) return;
    const roots = Array.from(document.querySelectorAll(articles)).slice(0,8);
    // A page may use article tags only for its related-story cards.
    if (document.querySelector('meta[property="og:type"][content="article" i]')) {
      const main = document.querySelector('main,[role="main"]');
      if (main && !roots.includes(main)) roots.push(main);
    }
    for (const root of roots) {
      if (root.closest('nav,form,[role=feed],dialog,[role=dialog],[hidden]') || !root.getClientRects().length) continue;
      const css = getComputedStyle(root);
      if (css.visibility !== 'visible' || css.opacity === '0' || css.filter.includes('blur(')) continue;
      let chars = 0, paragraphs = 0;
      const lines = root.getElementsByTagName('p');
      for (let j=0; j<Math.min(lines.length,24); j++) {
        const line = lines[j];
        if (root.matches('main,[role="main"]') && line.closest('article,[role=article],[role=feed]')) continue;
        if (line.closest('aside,header,form,nav,footer,dialog,[role=dialog],[aria-modal=true],[hidden]') ||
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

  // Reading textContent directly joins adjacent headings and buttons into
  // strings like "readingSubscribe". Bound work even on large portal roots.
  function copy(panel) {
    const walker = document.createTreeWalker(panel,NodeFilter.SHOW_TEXT);
    let text = '';
    for (let i=0, node; i<160 && text.length<2200 && (node=walker.nextNode()); i++) {
      if (!node.parentElement.matches('script,style,noscript,template'))
        text += ' ' + node.data.slice(0,2200-text.length);
    }
    const frame = panel.matches('iframe') ? panel : panel.querySelector('iframe');
    return (text+' '+(frame?.title || '').slice(0,200)).replace(/\s+/g,' ').trim();
  }

  function protectedPanel(panel, text) {
    if (panel.matches(guard) || panel.querySelector(guard) || protectedName.test(label(panel))) return true;
    const frame = panel.matches('iframe') ? panel : panel.querySelector('iframe');
    if (frame && (protectedName.test(label(frame)) || /sign[ -]?in|log[ -]?in|register|manage\b/i.test(frame.title))) return true;
    const title = panel.querySelector('h1,h2,h3,[role=heading]')?.textContent.trim() || '';
    return /^(sign in|log in|register|create (?:an? |your )?account|manage |my subscription|payment|join our newsletter)/i.test(title) ||
      protectedText.test(text ?? copy(panel));
  }

  function overlay(el, root) {
    if (el === document.body || el === document.documentElement || el.contains(root) ||
        el.closest('header,nav,footer,form,[role=alertdialog]')) return;
    let panel;
    for (let n=el, depth=0; n && n!==document.body && depth<5; n=n.parentElement, depth++) {
      if (n.contains(root) || n.matches('main,article,[role=main],nav,header,footer')) break;
      const p = getComputedStyle(n).position;
      if (p === 'fixed' || n.matches('dialog[open],:popover-open') ||
          (p === 'absolute' && n.matches(candidates) && (n.matches(dialogs) || strong.test(label(n))))) {
        if (!visible(n)) {
          // A bottom sheet can be mounted one viewport down before its
          // entrance animation. Only anticipate explicitly labeled drawers.
          const rect = n.getBoundingClientRect();
          if (p!=='fixed' || !strong.test(label(n)) || !n.matches(dialogs) ||
              rect.height<64 || rect.width<125 || Math.abs(rect.top-innerHeight)>2 ||
              getComputedStyle(n).visibility==='hidden') break;
        }
        panel = n;
      }
    }
    if (!panel || panel.querySelector(articles)) return;
    const name = label(panel) + ' ' + label(el);
    if (protectedName.test(name)) return;
    const text = copy(panel);
    if (protectedPanel(panel,text)) return;
    const marked = strong.test(name) || panel.hasAttribute('data-paywall') || panel.hasAttribute('data-subscription-wall');
    // Some publishers present plan choices as standalone radios. Never
    // select a plan, dismiss a form or treat an unrelated survey as an offer.
    if (panel.querySelector('input[type=radio]') &&
        (!marked || !offer.test(text) || !reading.test(text) || panel.querySelector('input[form]') ||
         /\b(?:survey|poll|vote|quiz|feedback|preferences|payment|billing)\b/i.test(text))) return;
    if (!(marked && (offer.test(text) || reading.test(text) || /pay[-_ ]?wall/i.test(text)) ||
        offer.test(text) && reading.test(text))) return;
    return panel;
  }

  function start() {
    if (started || window !== window.top || !/^https?:$/.test(location.protocol)) return;
    started = true;
    const hidden = new Map(), fixed = new Map(), pending = new Set();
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
    function relock() {
      for (const [el,styles] of fixed) restore(el,styles);
      fixed.clear();
    }
    function reset() {
      for (const [el, record] of hidden) restore(el,record.styles);
      hidden.clear();
      pending.clear();
      relock();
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
    function unlock(checkedDialogs=false) {
      if (!active() || !root?.isConnected || !document.body) return;
      if (!checkedDialogs) for (const el of document.querySelectorAll(dialogs+',[role=alertdialog]'))
        if (!hidden.has(el) && visible(el)) return relock();
      // Preserve the publisher's layout. A fixed app shell can be the
      // scrollport even when html and body have no overflow restrictions.
      const targets = [document.documentElement,document.body];
      for (let n=root; n && n!==document.body; n=n.parentElement) {
        if (fixed.has(n)) { targets.push(n); continue; }
        if (n.clientHeight < innerHeight*.7 || n.clientHeight > innerHeight*1.15 ||
            n.clientWidth < innerWidth*.5 || n.scrollHeight <= n.clientHeight+8) continue;
        if (lock.test(getComputedStyle(n).overflowY)) targets.push(n);
      }
      for (const el of targets) {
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
      if (hidden.size && !active()) reset();
      if (!document.body || performance.now() < intentional) return;
      for (const [el,record] of hidden) if (!el.isConnected) {
        restore(el,record.styles);
        hidden.delete(el);
      }
      const found = new Set(), backdrops = new Set();
      function consider(el) {
        if (el.matches(shade)) backdrops.add(el);
        if (el.matches(candidates) && !el.closest('nav,header,footer')) found.add(el);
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
      if (!root) {
        // A portal may arrive before the article body. Retain only candidates
        // and retry on story insertion, without polling or rescanning the page.
        for (const el of pending) if (!el.isConnected) pending.delete(el);
        for (const el of found) if (pending.size<64) pending.add(el);
        if (!pending.size) return;
        root = story();
        if (!root) return;
        for (const el of pending) found.add(el);
        pending.clear();
      }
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
      for (const other of document.querySelectorAll(dialogs+',[role=alertdialog]'))
        if (!hidden.has(other) && visible(other)) return relock();
      for (const el of backdrops) {
        if (el.contains(root) || !visible(el) || el.textContent.trim() || el.querySelector('button,a,form,iframe,dialog') ||
            !['fixed','absolute'].includes(getComputedStyle(el).position)) continue;
        if ([...hidden].some(([n,r]) => r.panel && n.parentElement === el.parentElement)) hide(el,false);
      }
      unlock(true);
    }

    // A user following a subscription or account control should still get the site's own UI.
    window.addEventListener('click', event => {
      if (!event.isTrusted) return;
      const button = event.target.closest?.('a,button,[role=button]');
      if (button && /subscri|sign in|log in|join now|account|membership|checkout/i.test(
          label(button)+' '+button.textContent.slice(0,100))) {
        intentional = performance.now()+12000;
        if (hidden.size) reset();
      }
    },true);

    // Mutation callbacks run before the next paint. On non-articles only look for
    // an inserted story (client-side navigation), without watching style mutations.
    let watching = false;
    function watchArticle() {
      if (watching) return;
      watching = true;
      observer.observe(document,{subtree:true,childList:true,attributes:true,
        attributeFilter:['aria-modal','aria-hidden','role','open','hidden','class','id','style','title','data-testid','data-component','data-paywall','data-subscription-wall']});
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
      let locks = false, retry = false;
      for (const rec of records) {
        const el = rec.target;
        if (rec.type === 'attributes') {
          if (el === document.body || el === document.documentElement || root && el.contains(root)) {
            locks = true;
            continue;
          }
          if (pending.size && el.matches(articles)) retry = true;
          if (el.localName === 'dialog' || el.hasAttribute('aria-modal') || el.getAttribute('role') === 'dialog' ||
              el.getAttribute('role') === 'alertdialog' || hint.test(label(el)) ||
              el.hasAttribute('data-paywall') || el.hasAttribute('data-subscription-wall')) nodes.add(el);
        } else {
          if (hidden.size && rec.removedNodes.length && (!active() || !root?.isConnected ||
              [...rec.removedNodes].some(n=>n.nodeType===1 && n.matches(dialogs+',[role=alertdialog]')))) retry=true;
          if (pending.size && el.localName==='p') retry=true;
          for (const node of rec.addedNodes) {
            if (pending.size && node.localName==='p') retry=true;
            if (node.nodeType === 1 && (node.firstElementChild || node.localName === 'iframe' ||
                node.localName === 'dialog' || node.localName==='a' && node.matches(subscribeLink) ||
                hint.test(label(node)) || node.hasAttribute('role') ||
                node.hasAttribute('data-paywall') || node.hasAttribute('data-subscription-wall'))) nodes.add(node);
          }
          if (el.nodeType === 1 && el!==document.body && el!==document.documentElement && !nodes.has(el)) {
            if (hint.test(label(el)) || el.hasAttribute('aria-modal') || el.getAttribute('role') === 'dialog') nodes.add(el);
            else if (hidden.size || el.localName === 'p' || /^h[123]$/.test(el.localName)) {
              const panel = el.closest(candidates);
              if (panel) nodes.add(panel);
            }
          }
        }
        if (nodes.size>64) { nodes.clear(); nodes.add(document); break; }
      }
      if (nodes.size || retry) scan(nodes);
      else if (locks) unlock();
    });
    observer.observe(document,{subtree:true,childList:true});
    const initial = () => {
      if (watching) scan([document]);
      else if (document.querySelector(articleHint)) watchArticle();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',initial,{once:true});
    const onReveal = event => {
      const el = event.target;
      if (watching && el.nodeType===1 && !hidden.has(el) &&
          (el.matches(dialogs) || hint.test(label(el)))) scan([el]);
    };
    document.addEventListener('transitionstart',onReveal,true);
    document.addEventListener('animationstart',onReveal,true);
    document.addEventListener('transitionend',onReveal,true);
    document.addEventListener('animationend',onReveal,true);
    window.addEventListener('pageshow',e => { if (e.persisted) initial(); });
    window.addEventListener('popstate',initial);
    initial();
  }
  globalThis.ZapArticles = Object.freeze({start});
})();
