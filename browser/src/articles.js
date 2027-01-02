// Top-frame cosmetic filtering. No requests, cookies, account changes or synthetic clicks.
(() => {
  'use strict';
  const articles = 'article,[role="article"],[itemprop~="articleBody"],.article-body,.article-content,.story-body,.entry-content,.post-content,[data-article-body],' +
    '[data-testid="article-body" i],[data-testid="articleBody" i],[data-component="article-body" i],[data-component="story-body" i],[itemtype$="/NewsArticle"]';
  const articleHint = articles + ',meta[property="og:type"][content="article" i]';
  const dialogs = 'dialog[open],[role="dialog"],[aria-modal="true"],[popover]';
  const hints = ['paywall','pay-wall','subscribe','subscription','metered','regwall','reader-revenue','gateway','overlay','popup','modal','membership-wall','poool','pelcro','zephr','piano-offer','access-wall','reader-offer','conversion-wall'];
  const subscribeLink = 'a[href*="/subscribe" i],a[href*="/subscription" i],a[href*="//subscribe." i]';
  let candidates = dialogs + ',' + subscribeLink + ',[data-paywall],[data-subscription-wall],iframe[title*="subscr" i],iframe[title*="paywall" i],' +
    hints.flatMap(h => ['id','class','data-testid','data-component'].map(k => '['+k+'*="'+h+'" i]')).join(',');
  const shade = '.modal-backdrop,.tp-backdrop,.modal-overlay,.overlay-backdrop,[data-backdrop],[class*="backdrop" i],[id*="backdrop" i],[class*="scrim" i]';
  const guard = 'form,input:not([type="hidden"]):not([type="radio"]),select,textarea,[contenteditable]:not([contenteditable="false"]),[role="alertdialog"],[autocomplete^="cc-"],[data-checkout]';
  const protectedName = /cookie|consent|privacy|checkout|billing|account|login|log-in|sign-in|signin|payment|password|newsletter|comment|captcha|preferences|onetrust|didomi|manage[-_ ]?subscr/i;
  const protectedText = /\b(?:accept all|reject all|cookies?|consent|privacy choices|sign in with|enter your (?:email|password)|complete (?:your )?(?:purchase|order|subscription)|cancel (?:your )?subscription|newsletter|payment method|manage subscription)\b/i;
  let strong = /pay[-_ ]?wall|(?:subscription|subscribe|meter(?:ed)?)[-_ ]?(?:wall|modal|overlay|gateway|gate|popup|drawer)|(?:membership|conversion|access)[-_ ]?wall|reader[-_ ]?(?:revenue|offer)|gateway[-_ ]?(?:content|container|modal)/i;
  const offer = /\b(?:subscri(?:be|ption)|subscribers? only|free article(?:s)? (?:remaining|limit)|reached (?:your|the) (?:monthly |free )?(?:article |reading )?limit|unlock (?:this|the) (?:article|story)|unlimited (?:digital )?access|suscr[ií]bete|suscripci[oó]n|abonnez[- ]vous|abonnement|abonnieren|assine para|assinar para|abbonati|abonneer)\b/i;
  const reading = /(?:continue|keep|finish|start) reading|(?:read|access|unlock) (?:the rest of )?(?:the |this |more |full )?(?:full )?(?:article|story|report|post)|article limit|free articles?|unlimited (?:digital |online )?access|subscribe (?:today|now|to read)|subscriber[s -]+only|suscr[ií]bete|seguir leyendo|continuer (?:à|la) li|abonnez[- ]vous|weiterlesen|abonnieren|assine para|assinar para|abbonati|abonneer/i;
  let hint = /pay[-_]?wall|subscri|metered|regwall|revenue|modal|dialog|gateway|overlay|popup|backdrop|scrim|(?:membership|conversion|access)-wall|reader-offer|piano-offer|poool|pelcro|zephr/i;
  const lock = /^(hidden|clip)$/;
  const wallLabel = /pay[-_ ]?wall|(?:subscription|subscribe|meter(?:ed)?)[-_ ]?(?:wall|gate)|(?:membership|conversion|access)[-_ ]?wall/i;
  const barrier = /(?:subscribe|subscription required|subscribers? only|article limit|unlock)\b.{0,65}\b(?:read|reading|access|continue|article|story)|(?:continue|keep|finish) reading.{0,65}\bsubscri|(?:only|exclusively) (?:available )?(?:to|for) subscribers/i;
  let started = false, controls;

  function label(el) {
    return [el.id,el.className,el.getAttribute('data-testid'),el.getAttribute('data-component'),el.getAttribute('aria-label'),
      el.getAttribute('title')].join(' ').slice(0,600);
  }

  // Require already rendered paragraphs, not just an article tag around a teaser or a feed card.
  function story(matchesSaved) {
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
      // A preview needn't pass the initial article-length test a second time.
      // It must still identify the same story, including after a DOM remount.
      if (matchesSaved?.(root)) return root;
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

  // A single group of priced subscription periods is different from a
  // payment picker, a preference form or a survey. Disclosures often mention
  // billing, cancellation and newsletter benefits below the actual controls.
  function planOffer(panel, text) {
    if (!panel.matches(dialogs) || !strong.test(label(panel)) ||
        !offer.test(text) || !reading.test(text) ||
        !/[$£€¥₹]\s*\d|\d\s*[$£€¥₹]|\b(?:USD|EUR|GBP)\b/i.test(text) ||
        !/\b(?:weeks?|weekly|months?|monthly|years?|yearly|annual(?:ly)?)\b/i.test(text)) return false;
    const picks=panel.querySelectorAll('input[type=radio]');
    return picks.length>=2 && picks.length<=6 &&
      [...picks].every(p=>p.name===picks[0].name && !p.form && !p.hasAttribute('form'));
  }

  function protectedPanel(panel, text=copy(panel), plans=planOffer(panel,text)) {
    if (panel.matches(guard) || panel.querySelector(guard) || protectedName.test(label(panel))) return true;
    const frame = panel.matches('iframe') ? panel : panel.querySelector('iframe');
    if (frame && (protectedName.test(label(frame)) || /sign[ -]?in|log[ -]?in|register|manage\b/i.test(frame.title))) return true;
    const title = panel.querySelector('h1,h2,h3,[role=heading]')?.textContent.trim() || '';
    if (/^(sign in|log in|register|create (?:an? |your )?account|manage |my subscription|payment|join our newsletter)/i.test(title)) return true;
    if (!plans) return protectedText.test(text);
    if (/\b(?:accept all|reject all|privacy choices|payment method|enter your (?:email|password)|complete (?:your )?(?:purchase|order|subscription))\b/i.test(text)) return true;
    for (const el of panel.querySelectorAll('h1,h2,h3,h4,legend,[role=heading],button,[role=button],label,[role=radio]')) {
      const step=(el.getAttribute('aria-label') || el.textContent).trim().replace(/\s+/g,' ');
      if (/\b(?:survey|poll|vote|quiz|billing address|card number|credit card|bank account|checkout|pay now|place order|submit payment|cancel (?:your )?subscription|manage (?:my |your )?subscription|cookie (?:settings|preferences))\b/i.test(step))
        return true;
    }
    return false;
  }

  function articleLocked(root) {
    for (let el=root; el && el!==document.body; el=el.parentElement) {
      if (el.inert) return true;
      if (el.clientHeight<innerHeight*.7 || el.scrollHeight<=el.clientHeight+8) continue;
      const s=getComputedStyle(el);
      if (s.position==='fixed' && lock.test(s.overflowY)) return true;
    }
    return false;
  }

  function overlay(el, root) {
    if (el === document.body || el === document.documentElement || el.contains(root) ||
        el.closest('header,nav,footer,form,[role=alertdialog]')) return;
    let panel;
    for (let n=el, depth=0; n && n!==document.body && depth<5; n=n.parentElement, depth++) {
      if (n.contains(root) || n.matches('main,article,[role=main],nav,header,footer')) break;
      const p = getComputedStyle(n).position;
      // A page can freeze the article and put the subscription dialog in
      // ordinary document flow. Position alone does not identify the dialog.
      if (n.matches(dialogs) && strong.test(label(n)) && visible(n) && articleLocked(root)) {
        panel=n;
        break;
      }
      // An explicit in-flow gate can block the continuation of a story
      // below the fold. A normal inline subscription link isn't a gate.
      if ((p==='static' || p==='relative' || p==='sticky') && !n.matches(dialogs) &&
          (wallLabel.test(label(n)) || n.matches('[data-paywall],[data-subscription-wall]')) &&
          !n.closest('aside') && !n.querySelector(articles) && n.getClientRects().length &&
          getComputedStyle(n).visibility==='visible' && barrier.test(copy(n))) {
        panel=n;
        break;
      }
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
    const plans=planOffer(panel,text);
    if (protectedPanel(panel,text,plans)) return;
    const marked = strong.test(name) || panel.hasAttribute('data-paywall') || panel.hasAttribute('data-subscription-wall');
    // Some publishers present plan choices as standalone radios. Never
    // select a plan, dismiss a form or treat an unrelated survey as an offer.
    if (!plans && panel.querySelector('input[type=radio]') &&
        (!marked || !offer.test(text) || !reading.test(text) || panel.querySelector('input[form]') ||
         /\b(?:survey|poll|vote|quiz|feedback|preferences|payment|billing)\b/i.test(text))) return;
    const subscriberLink = strong.test(name) && panel.querySelector(subscribeLink) && /\bsubscrib/i.test(text);
    if (!(subscriberLink || marked && (offer.test(text) || reading.test(text) || /pay[-_ ]?wall/i.test(text)) ||
        offer.test(text) && reading.test(text))) return;
    return panel;
  }

  // Some subscription walls also offer an email option. When the wall is
  // explicit and a separate subscription link is present, offer reading
  // without ever hiding the form or reading an input value.
  function mixedWall(el) {
    if (!el.matches(dialogs) || !wallLabel.test(label(el)) || !visible(el) ||
        el.contains(document.activeElement) || !el.querySelector(subscribeLink) ||
        !el.querySelector('input[type=email]') ||
        el.querySelector('form,iframe,input:not([type=email]):not([type=hidden]),textarea,select,[data-checkout]')) return false;
    const text=copy(el);
    return offer.test(text) && reading.test(text) &&
      !/cookie|consent|privacy choices|checkout|billing|payment|newsletter|captcha|password|preferences|manage subscription/i.test(label(el)+' '+text) &&
      !/^(sign in|log in|register|create (?:an? |your )?account)/i.test(el.querySelector('h1,h2,h3')?.textContent.trim() || '');
  }

  // One text-only copy for this document. Never parse scripts, structured
  // metadata or hidden markup, and never put page content in extension storage.
  function articleReader(onReturn, canAutoOpen, hasWall) {
    const skip = 'aside,nav,footer,form,dialog,template,[role=dialog],[role=feed],[aria-modal=true],' +
      '[contenteditable]:not([contenteditable=false]),[hidden],[inert],[aria-hidden=true],' +
      '[data-ad-slot],[data-ad-unit],[data-paywall],[data-subscription-wall],.comments,[role=comment]';
    let saved, reader, frame, dismissed=false;
    let source, check;
    // Isolate the reader from article-wide scroll locks. The browser still
    // performs its own scrolling, selection and keyboard default actions.
    const scrolling=['wheel','touchmove','keydown'];
    function isolate(event) {
      if (!reader?.open || !event.target?.nodeType || !reader.contains(event.target)) return;
      if (event.type==='keydown' && (event.metaKey || event.ctrlKey || event.altKey ||
          !['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' ','Escape'].includes(event.key))) return;
      event.stopPropagation();
    }
    function close() {
      const current=reader;
      reader=null;
      for (const type of scrolling) window.removeEventListener(type,isolate,true);
      if (current?.open) current.close();
      current?.remove();
    }
    function discard() {
      if (frame) cancelAnimationFrame(frame);
      clearTimeout(check);
      check=source=null;
      frame=0;
      saved=null;
      dismissed=false;
      close();
    }
    function rendered(el) {
      if (el.closest(skip) || !el.getClientRects().length) return false;
      if (el.checkVisibility && !el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
      const style=getComputedStyle(el);
      return style.visibility==='visible' && style.opacity!=='0' && !style.filter.includes('blur(');
    }
    function collect(root) {
      if (!root || !rendered(root) || articleLocked(root) || root.querySelector('textarea:focus,[contenteditable=true]:focus')) return;
      if (root.matches('main,[role=main]') && root.querySelectorAll('article').length>1) return;
      // Keep only rendered reading blocks, never a detached publisher subtree.
      // Prefer the longer version across progressive rendering of the same story.
      const paragraphs=root.getElementsByTagName('p');
      if (paragraphs.length<2 || paragraphs.length>3000 || saved && paragraphs.length<=saved.total) return;
      const blocks=[], sample=[];
      let heading, last;
      let count=0, size=0;
      for (const el of root.querySelectorAll('h1,h2,h3,h4,p,li,blockquote')) {
        if (el.matches('li,blockquote') && el.querySelector('p,li,blockquote') ||
            el.closest('header') && el.localName!=='h1' ||
            root.matches('article') && el.closest('article')!==root ||
            el.querySelector('input,textarea,select,button,[contenteditable=true]') ||
            !rendered(el)) continue;
        const text=el.innerText?.trim();
        if (!text) continue;
        size+=text.length;
        if (size>512000 || blocks.length>=3000) return;
        blocks.push([el.localName,text]);
        if (!heading && el.localName==='h1') heading=text;
        if (el.localName==='p' && text.length>=35) {
          count++;
          last=el;
          if (sample.length<5) sample.push(text.slice(0,100));
        }
      }
      if (count<2 || size<280 || saved && count<=saved.count) return;
      heading ||= root.closest('article,main,[role=main]')?.querySelector('h1')?.innerText?.trim();
      saved={blocks,count,sample,total:paragraphs.length,heading};
      saved.last=new WeakRef(last);
      source=new WeakRef(root);
    }
    function schedule() {
      if (dismissed || reader || frame || document.hidden) return;
      frame=requestAnimationFrame(()=>{
        frame=0;
        if (document.hidden || reader || dismissed) return;
        collect(story());
        // A wall may already have been hidden at document start, before a
        // usable body existed or while the publisher kept its shell inert.
        const wall=saved && hasWall();
        if (wall) openForWall(wall);
      });
    }
    function matchesSaved(root) {
      if (!saved || reader || dismissed || !root?.isConnected) return false;
      const heading=(root.querySelector('h1') || root.closest('article,main,[role=main]')?.querySelector('h1'))?.innerText?.trim();
      if (heading && saved.heading) return heading===saved.heading;
      const remaining=root.getElementsByTagName('p');
      for (let i=0; i<Math.min(24,remaining.length); i++) {
        if (saved.sample.includes(remaining[i].innerText?.trim().slice(0,100))) return true;
      }
      return false;
    }
    function currentRoot() {
      const origin=source?.deref();
      if (origin?.isConnected) return matchesSaved(origin) ? origin : null;
      if (!saved || reader || dismissed) return null;
      const replacement=story(matchesSaved);
      return matchesSaved(replacement) ? replacement : null;
    }
    function clipped(el, root) {
      const end=el.getBoundingClientRect().bottom;
      for (let n=el;n && n!==document.body;n=n.parentElement) {
        const style=getComputedStyle(n);
        if (style.filter.includes('blur(') ||
            lock.test(style.overflowY) && n.scrollHeight>n.clientHeight+8 &&
            (n===el || end>n.getBoundingClientRect().bottom+8)) return true;
        if (n===root) break;
      }
      return false;
    }
    function shortened(root) {
      if (!root) return false;
      // Compare the story itself. An inserted offer or related-story card
      // can replace a paragraph without changing the DOM paragraph count.
      const previous=saved.blocks.filter(([tag,t])=>tag==='p' && t.length>=35);
      const retained=saved.last.deref();
      const last=previous.at(-1)[1];
      // Most mutations affect ads or navigation, not the end of the story.
      if (retained && root.contains(retained) && rendered(retained) && retained.innerText?.trim()===last)
        return clipped(retained,root);
      let next=0, seen=0, tail=0, truncated=false;
      for (const el of root.getElementsByTagName('p')) {
        if (el.closest('header') || !rendered(el)) continue;
        const text=el.innerText?.trim();
        if (!text || text.length<35) continue;
        seen++;
        if (text===last) tail++;
        if (text===previous[next][1] && ++next===previous.length) return clipped(el,root);
        if (text.length<last.length && last.startsWith(text.replace(/(?:…|\.{3})$/, '').trimEnd())) truncated=true;
      }
      // A persistent loss of the end counts even for a one-paragraph cut.
      // Ordinary copy edits or a new story with the same headline do not.
      return !seen || next>0 && (truncated || (seen<previous.length || !retained?.isConnected) &&
        tail<previous.filter(([,t])=>t===last).length);
    }
    function checkRemoval(target, style=false) {
      if (check || !saved || reader || dismissed) return;
      const origin=source?.deref();
      if (style && origin?.isConnected && !target.contains(saved.last.deref() || null)) return;
      if (target && origin?.isConnected && !origin.contains(target) &&
          (target===document.body || target===document.documentElement || !target.contains(origin))) return;
      check=setTimeout(()=>{
        check=null;
        if (document.hidden || !saved || dismissed || reader) return;
        const wall=hasWall();
        if (!canAutoOpen(wall)) return;
        const current=currentRoot();
        if (current && (wall || shortened(current))) show();
      },450);
    }
    function openForWall(panel) {
      return !!saved && !document.hidden && canAutoOpen(panel) && !!currentRoot() && show();
    }
    function show() {
      if (!saved || reader || dismissed) return false;
      clearTimeout(check);
      check=null;

      const dialog=document.createElement('dialog');
      dialog.setAttribute('data-zap-reader','');
      dialog.setAttribute('aria-label','Article reader');
      // Let Space scroll the story rather than activate the return button.
      dialog.autofocus=true;
      const host=document.createElement('div');
      // Only these two nodes are exposed to site styles. Protect both, and
      // paint an opaque canvas inside the shadow tree as well.
      function surface(el,extra) {
        for (const [key,value] of Object.entries({all:'initial',display:'block',background:'#0b0b0c',
            color:'#e6e6e7','-webkit-text-fill-color':'currentColor','color-scheme':'dark','box-sizing':'border-box','pointer-events':'auto',
            visibility:'visible',opacity:'1',transition:'none',animation:'none',...extra}))
          el.style.setProperty(key,value,'important');
      }
      surface(dialog,{position:'fixed',inset:'0',width:'100%',height:'100%','max-width':'none',
        'max-height':'none',margin:'0',padding:'0',overflow:'auto','overscroll-behavior':'contain',
        'scroll-behavior':'auto','scroll-snap-type':'none','overflow-anchor':'none'});
      surface(host,{'min-height':'100%'});
      const shadow=host.attachShadow({mode:'closed'});
      const canvas=document.createElement('div');
      canvas.style.cssText='display:block;min-height:100vh;background:#0b0b0c;color:#e6e6e7;-webkit-text-fill-color:currentColor;color-scheme:dark;isolation:isolate';
      const bar=document.createElement('div'), back=document.createElement('button');
      bar.style.cssText='position:sticky;top:0;text-align:right;padding:12px 20px;background:#0b0b0c';
      back.type='button';
      back.textContent='Back to page';
      back.style.cssText='font:500 14px system-ui;color:#fff;background:#222;border:1px solid #444;border-radius:18px;padding:7px 15px;cursor:pointer';
      back.addEventListener('click',()=>dialog.close());
      bar.append(back);
      const body=document.createElement('article');
      body.dir='auto';
      body.style.cssText='background:#0b0b0c;color:#e6e6e7;max-width:65ch;margin:0 auto;padding:12px clamp(18px,5vw,60px) 15vh;' +
        'font:clamp(18px,1.4vw,22px)/1.72 Georgia,serif;overflow-wrap:anywhere;user-select:text';
      for (const [tag,text] of saved.blocks) {
        const line=document.createElement(tag==='li'?'p':tag);
        line.textContent=tag==='li'?'• '+text:text;
        line.style.cssText=tag[0]==='h'?'font:600 '+(tag==='h1'?'1.8':'1.24')+'em/1.25 system-ui;letter-spacing:-.025em;margin:1em 0':'margin:0 0 1.15em';
        body.append(line);
      }
      canvas.append(bar,body);
      shadow.append(canvas);
      dialog.append(host);
      dialog.addEventListener('close',()=>{
        if (reader===dialog) { dismissed=true; saved=source=null; close(); onReturn(); }
      },{once:true});
      reader=dialog;
      document.documentElement.append(dialog);
      try {
        dialog.showModal();
        for (const type of scrolling) window.addEventListener(type,isolate,{capture:true,passive:true});
        return true;
      }
      catch { close(); return false; }
    }
    function available() {
      return !!saved && !!currentRoot();
    }
    return {schedule,matchesSaved,openForWall,checkRemoval,available,show,discard,close,
      owns:el=>el===reader,open:()=>reader?.open && reader.isConnected};
  }

  function start() {
    if (started || window !== window.top || !/^https?:$/.test(location.protocol)) return;
    started = true;
    const hidden = new Map(), fixed = new Map(), pending = new Set();
    const route = () => location.pathname+location.search;
    let root, page = route(), intentional = 0, currentWall, oldWall, readOnlyWall;
    const inert=new Set();
    const active = () => [...hidden.keys()].find(el => el.isConnected && hidden.get(el).panel);
    function pendingWall() {
      const panel=readOnlyWall?.deref();
      return panel?.isConnected && mixedWall(panel) ? panel : active();
    }
    const reader=articleReader(()=>scan([document]),panel=>page===route() &&
      performance.now()>=intentional && !blockingDialog(panel) &&
      !document.activeElement?.matches('input:not([type=radio]),textarea,select,[contenteditable=true]'),pendingWall);
    controls={
      available:()=>page===route() && reader.available(),
      openReader:()=>page===route() && reader.available() && reader.show()
    };
    function blockingDialog(panel) {
      for (const other of document.querySelectorAll(dialogs+',[role=alertdialog]')) {
        if (reader.owns(other) || other===panel || panel?.contains(other) || hidden.has(other) || !visible(other)) continue;
        // Small non-modal privacy notices sometimes use role=dialog. Leave
        // them in place and never respond to them on the reader's behalf.
        if (other.matches('[role=dialog]:not(dialog)') &&
            /privacy|cookie|consent|onetrust/i.test(label(other)+' '+copy(other).slice(0,160)) &&
            other.getBoundingClientRect().height<innerHeight*.45 &&
            !other.querySelector('form,input,textarea,select,iframe,[contenteditable=true]') &&
            !other.contains(document.activeElement)) continue;
        return true;
      }
      return false;
    }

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
      for (const el of inert) if (!el.inert) el.inert=true;
      inert.clear();
      for (const [el,styles] of fixed) restore(el,styles);
      fixed.clear();
    }
    function reset() {
      if (page!==route()) {
        // Client-side navigation can leave the previous offer in the DOM
        // while swapping the story. Don't reopen on that stale offer.
        oldWall=currentWall;
        currentWall=readOnlyWall=null;
        reader.discard();
      }
      else reader.close();
      for (const [el, record] of hidden) restore(el,record.styles);
      hidden.clear();
      pending.clear();
      relock();
      root = null;
      page = route();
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
        if (!reader.owns(el) && !hidden.has(el) && visible(el)) return relock();
      // Preserve the publisher's layout. A fixed app shell can be the
      // scrollport even when html and body have no overflow restrictions.
      const targets = [document.documentElement,document.body];
      for (let n=root; n && n!==document.body; n=n.parentElement) {
        if (n.inert && (n===root || n.matches('main,[role=main]'))) {
          inert.add(n);
          n.inert=false;
        }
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
      if (reader.open() && page===route()) return;
      if (page !== route() || root && !root.isConnected) {
        reset();
        nodes=[document];
      }
      if (hidden.size && !active()) reset();
      if (!document.body || performance.now() < intentional) return;
      for (const [el,record] of hidden) if (!el.isConnected) {
        restore(el,record.styles);
        hidden.delete(el);
      }
      const found = new Set(), backdrops = new Set();
      function consider(el) {
        if (reader.owns(el)) return;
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
        root = story(reader.matchesSaved);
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
        if (el!==oldWall?.deref() && !el.contains(root) && mixedWall(el)) {
          readOnlyWall=currentWall=new WeakRef(el);
          if (reader.openForWall(el)) return;
          reader.schedule();
          continue;
        }
        const panel = overlay(el,root);
        if (!panel || panel===oldWall?.deref()) continue;
        currentWall=new WeakRef(panel);
        // A confirmed blocking offer is sufficient even if the story
        // underneath hasn't changed. Leave that layout alone while reading.
        if (reader.openForWall(panel)) return;
        hide(panel,true);
        reader.schedule();
        // Only consider a sibling backdrop associated with this popup.
        if (panel.parentElement) for (const e of panel.parentElement.children) {
          if (e !== panel && e.matches(shade)) backdrops.add(e);
        }
      }
      if (!active()) return;
      if (reader.openForWall()) return;
      for (const other of document.querySelectorAll(dialogs+',[role=alertdialog]'))
        if (!reader.owns(other) && !hidden.has(other) && visible(other)) {
          reader.close();
          return relock();
        }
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
      observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true,
        attributeFilter:['aria-modal','aria-hidden','inert','role','open','hidden','class','id','style','title','data-testid','data-component','data-paywall','data-subscription-wall']});
      scan([document]);
      reader.schedule();
    }
    const observer = new MutationObserver(records => {
      if (reader.open() && page===route()) return;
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
      let locks = false, retry = false, growing = false, frozen = false;
      for (const rec of records) {
        const el = rec.target;
        if (rec.type==='characterData') {
          if (el.parentElement?.closest('p')) reader.checkRemoval(el);
          const panel=el.parentElement?.closest(candidates);
          if (panel) nodes.add(panel);
        } else if (rec.type === 'attributes') {
          if (el.matches(dialogs+',dialog,[role=alertdialog]')) reader.checkRemoval();
          else reader.checkRemoval(el,true);
          if (el === document.body || el === document.documentElement || root && el.contains(root)) {
            locks = true;
            if (rec.attributeName==='inert' && el.inert && !hidden.size) frozen=true;
            continue;
          }
          if (pending.size && el.matches(articles)) retry = true;
          if (el.localName === 'dialog' || el.hasAttribute('aria-modal') || el.getAttribute('role') === 'dialog' ||
              el.getAttribute('role') === 'alertdialog' || hint.test(label(el)) ||
              el.hasAttribute('data-paywall') || el.hasAttribute('data-subscription-wall')) nodes.add(el);
        } else {
          if (rec.removedNodes.length) reader.checkRemoval(el);
          for (const n of rec.removedNodes) {
            if (n.nodeType===1 && (n.matches(dialogs+',[role=alertdialog]') || n.querySelector(dialogs+',[role=alertdialog]')))
              reader.checkRemoval();
          }
          if (rec.removedNodes.length && hidden.size && root?.contains(el)) retry=true;
          if (hidden.size && rec.removedNodes.length && (!active() || !root?.isConnected ||
              [...rec.removedNodes].some(n=>n.nodeType===1 && n.matches(dialogs+',[role=alertdialog]')))) retry=true;
          if (pending.size && el.localName==='p') retry=true;
          for (const node of rec.addedNodes) {
            if (!hidden.size && !growing && node.nodeType===1 &&
                (node.localName==='p' || node.firstElementChild && node.querySelector('p'))) growing=true;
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
      if (frozen) for (const el of document.querySelectorAll(dialogs)) nodes.add(el);
      if (nodes.size || retry || page!==route()) scan(nodes);
      else if (locks) unlock();
      if (growing) reader.schedule();
    });
    observer.observe(document,{subtree:true,childList:true});
    const initial = () => {
      if (watching) { scan([document]); reader.schedule(); }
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
    window.addEventListener('pagehide',reader.discard);
    document.addEventListener('visibilitychange',()=>{
      if (watching && !document.hidden) { scan([document]); reader.checkRemoval(); reader.schedule(); }
    });
    window.addEventListener('popstate',initial);
    initial();
  }
  // The signed daily feed can add short name hints only. Never accept CSS,
  // code, HTML or URLs. Existing checkout and account guards still apply.
  let configured=false;
  function configure(markers) {
    if (configured || !Array.isArray(markers) || !markers.length || markers.length>48 ||
        !markers.every(m=>typeof m==='string' && /^[a-z0-9-]{6,64}$/.test(m))) return;
    configured=true;
    const extra=markers.filter(m=>!hints.includes(m));
    if (!extra.length) return;
    candidates+=','+extra.flatMap(h=>['id','class','data-testid','data-component'].map(k=>'['+k+'*="'+h+'" i]')).join(',');
    strong=new RegExp(strong.source+'|'+extra.join('|'),'i');
    hint=new RegExp(hint.source+'|'+extra.join('|'),'i');
  }
  globalThis.ZapArticles = Object.freeze({configure,start,available:()=>!!controls?.available(),
    openReader:()=>!!controls?.openReader()});
})();
