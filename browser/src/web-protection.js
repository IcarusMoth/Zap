// The same options are consumed in an isolated top frame and by the rule builder.
// Keep module initialization independent of the DOM for Firefox and MV3 workers.
(() => {
  'use strict';
  const defaults = Object.freeze({
    annoyances:true, cookies:true, sponsored:true, layout:true, compatibility:true,
    cleanLinks:true, pixels:true, gpc:true, fingerprinting:false, autoplay:false,
    banners:true, newsletters:true, floating:true, prompts:true, social:true
  });
  function settings(raw) {
    const out={};
    for (const [key, value] of Object.entries(defaults))
      out[key]=typeof raw?.[key]==='boolean' ? raw[key] : value;
    return out;
  }

  // Host and path constraints avoid blocking arbitrary images, scripts or
  // first-party analytics endpoints on the strength of a filename alone.
  function networkRules(raw) {
    const opt=settings(raw), rules=[];
    function thirdParty(urlFilter, types) {
      rules.push({priority:1,action:{type:'block'},
        condition:{domainType:'thirdParty',resourceTypes:types,urlFilter}});
    }
    if (opt.pixels) {
      for (const pattern of [
        '||facebook.com/tr^','||analytics.twitter.com/i/adsct^','||bat.bing.com/action/0^',
        '||linkedin.com/collect^','||t.co/i/adsct^','||ct.pinterest.com/v3/^',
        '||google-analytics.com/collect^','||google-analytics.com/g/collect^',
        '||track.hubspot.com/__ptq.gif^','||pixel.wp.com/g.gif^'
      ]) thirdParty(pattern,['image','ping']);
      rules.push({priority:1,action:{type:'block'},condition:{
        domainType:'thirdParty',resourceTypes:['image'],
        regexFilter:'^https?://[^/?#]+/(?:[^?#]*/)?(?:tracking[-_]pixel|tracking[-_]beacon|open[-_]pixel|email[-_]open|track[-_]open|track/pixel)\\.(?:gif|png)(?:[?#]|$)'
      }});
    }
    if (opt.fingerprinting) {
      for (const pattern of ['||openfpcdn.io/fingerprintjs/','||cdn.jsdelivr.net/npm/@fingerprintjs/',
        '||unpkg.com/@fingerprintjs/','||cdnjs.cloudflare.com/ajax/libs/fingerprintjs/',
        '||cdnjs.cloudflare.com/ajax/libs/fingerprintjs2/','||fpjscdn.net/v3/',
        '||fpjs.io/v3/','||cdn.fingerprintjs.com/'])
        thirdParty(pattern,['script']);
    }
    if (opt.gpc) {
      rules.push({priority:1,action:{type:'modifyHeaders',
        requestHeaders:[{header:'Sec-GPC',operation:'set',value:'1'}]},
        condition:{regexFilter:'^https?://',resourceTypes:['main_frame','sub_frame','script',
          'xmlhttprequest','image','media','stylesheet','font','ping','other']}});
    }
    return rules;
  }

  // Preserve original parameter order, plus signs and escaping. Do not unwrap
  // authentication, payment, download or signed destinations. No URL is logged.
  const tracking=/^(?:utm_[a-z0-9_]+|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|ttclid|yclid|srsltid|igshid|mc_[ce]id|_hsenc|_hsmi|li_fat_id|mkt_tok|vero_id)$/i;
  const secret=/^(?:x-amz-.+|x-goog-.+|oauth.+|.*(?:token|signature|password|session|secret|credential|signed|apikey).*|hash|sig|expires?|exp|key|code|auth|state|sso|nonce|hmac|policy|jwt|key-pair-id|samlrequest|samlresponse|redirect_uri|return_to)$/i;
  const sensitive=/(?:^|[/?#._=-])(?:auth|authorize|oauth2?|sso|saml|sign-?in|log-?in|sign-?up|logout|account[s]?|password|register|checkout|billing|payments?|pay|basket|cart|reset|verify|invite|confirm|unsubscribe|downloads?|authorize|banking|wallet)(?:$|[/?#._=&-])/i;
  function unsafe(url) {
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
        sensitive.test(url.hostname+url.pathname+url.hash) || url.search.includes(';')) return true;
    for (const key of url.searchParams.keys()) if (secret.test(key)) return true;
    return false;
  }
  function cleanURL(raw, origin) {
    if (typeof raw!=='string' || raw.length>4096 || !raw.includes('?')) return null;
    let u;
    try {
      u=new URL(raw);
      if (unsafe(u)) return null;
      // Only unwrap links on the service that generated them. Never open a
      // destination programmatically or replace an interstitial.
      let key;
      const sender=new URL(origin);
      if (u.protocol==='https:' && sender.protocol==='https:') {
        if (u.hostname==='www.google.com' && sender.hostname===u.hostname && u.pathname==='/url')
          key=u.searchParams.has('url')?'url':'q';
        if (u.hostname==='l.facebook.com' && /(^|\.)facebook\.com$/.test(sender.hostname) && u.pathname==='/l.php')
          key='u';
        if (u.hostname==='l.instagram.com' && /(^|\.)instagram\.com$/.test(sender.hostname) && u.pathname==='/')
          key='u';
      }
      if (key) {
        const dest=u.searchParams.getAll(key);
        if (dest.length!==1 || !/^https:\/\//i.test(dest[0]) || /[\s\\]/.test(dest[0])) return null;
        u=new URL(dest[0]);
        if (unsafe(u) || !/^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(u.hostname) ||
            /(?:^|\.)(?:localhost|internal|lan|local|onion|corp|home|invalid)$|(?:^|\.)xn--/i.test(u.hostname)) return null;
      }
      const parts=u.search.slice(1).split('&');
      const clean=parts.filter(pair=>!tracking.test(decodeURIComponent(pair.split('=',1)[0])));
      if (clean.length!==parts.length) u.search=clean.join('&');
      else if (!key) return null;
      return u.href===raw ? null : u.href;
    } catch { return null; }
  }

  const credential='input[type=password],input[autocomplete^="cc-"],[data-checkout],textarea,select,[contenteditable]:not([contenteditable=false])';
  const interactive='form,input:not([type=hidden]),button,textarea,select,[contenteditable],a[href],video,audio';
  const skip='[data-zap-reader],nav,form,[contenteditable]:not([contenteditable=false]),[role=alertdialog]';
  const modal='dialog[open],[role=dialog],[aria-modal=true],[popover]';
  const prompts=modal+',.popup,.modal,[data-popup],[data-modal],[data-cookie-banner],[data-consent-banner]';
  const promptName=/(?:cookie[-_]?(?:banner|consent|notice|bar)|(?:gdpr|consent)[-_]?banner|onetrust[-_]banner|didomi|qc-cmp|newsletter|email[-_]popup|notif(?:ication)?[-_]prompt|push[-_]prompt|webpush|onesignal|app[-_](?:banner|install)|smart[-_]?(?:app[-_]?)?banner|open[-_]in[-_]app|download[-_]app|promo[-_](?:banner|popup|modal)|promotional|countdown|exit[-_]intent|spin[-_]to[-_]win|share[-_](?:wall|gate|overlay)|social[-_]popup|(?:floating|sticky)[-_](?:video|player)|video[-_]dock|ad[-_]?block|blocker[-_]modal)/i;
  const dynamicName=/sponsor|promoted|native-ad|feed-|post-card|(?:^|\s)(?:search-)?result(?:$|\s)|b_ad|ad(?:s?bygoogle|vertisement|[-_](?:slot|rail|unit|container|banner|placement|wrapper|label|placeholder))|div-gpt-ad-|(?:^|\s)(?:popup|modal)(?:$|\s)/i;
  const attributeName=/^(?:role|popover|aria-(?:modal|label)|data-(?:popup|modal|cookie-banner|consent-banner|feed-item|post-id|testid|result|id|sponsored|promoted|advertisement|text-ad|ad-type|type|ad-label|ad-slot|ad-unit|ad-slot-id|ad-unit-id|google-query-id|native-ad-id|ad-placement))$/;
  function named(node) {
    return promptName.test(node.className) || promptName.test(node.id);
  }
  const feed='article,[role=article],[data-feed-item],[data-post-id],[data-testid=tweet],[data-testid=post-container],'+
    '[data-result],.search-result,.result,.feed-item,.feed-post,.post-card,li[data-id],li.b_ad,shreddit-ad-post';
  const explicit='[data-sponsored="true" i],[data-promoted="true" i],[data-advertisement="true" i],[data-text-ad],'+
    '[data-ad-type="native" i],[data-testid="promoted-post" i],[data-testid="adPlacement"],[data-type="sponsored" i],'+
    '.sponsored-post,.promoted-post,.sponsored-result,.native-ad,.promoted-tweet,.sponsored-listing,shreddit-ad-post,li.b_ad';
  const badges='[aria-label="Sponsored" i],[aria-label="Promoted" i],[aria-label="Advertisement" i],'+
    '.sponsor-label,.sponsored-label,.promoted-label,[data-ad-label],[data-testid="ad-label"],[data-testid="sponsored-label"]';
  const slots='.ad-slot,.ad-unit,.ad-banner,.ad-container,.ad-placement,.ad-wrapper,.ad-slot-wrapper,.ad-placeholder,'+
    '[data-ad-slot],[data-ad-unit],[data-ad-slot-id],[data-ad-unit-id],[data-google-query-id],[id^="div-gpt-ad-"],'+
    'ins.adsbygoogle,amp-ad,[data-native-ad-id],[data-ad-placement],.advertisement,.ad-rail,.ad-slot-container';
  const marker=/^(?:sponsored(?: content| post| by)?|promoted(?: post| content)?|advertisement|paid partnership|paid promotion|anzeige|sponsorisé|patrocinado|publicidad|pubblicità|gesponsert)$/iu;
  const promotions=feed+','+badges+','+explicit;
  const slotWrapper=/(?:^|[\s_-])(?:ads?|advertisement|sponsor(?:ed)?|promo|banner|slot|adslot|rail|adspace)(?:$|[\s_-])/i;
  const feedContext='[role=feed],.feed,.search-results,[data-feed]';
  const spacerLabel=/^(?:advertisement|advertising|ad|sponsored|continue reading below(?: the ad)?|ad choices|promoted)$/i;
  const cookie=/\bcookies?\b|consent preferences|privacy choices|essential cookies|we value your privacy|nicht notwendige cookies|témoins de connexion/i;
  const reject=/^(?:reject(?: all)?(?: (?:optional |non[- ]essential )?cookies)?|decline(?: all)?(?: cookies)?|reject (?:all )?(?:optional|non[- ]essential)(?: cookies)?|(?:use |allow |accept )?(?:strictly )?(?:essential|necessary)(?: cookies)? only|only (?:strictly )?(?:necessary|essential)(?: cookies)?|continue without accepting|refuse all|tout refuser|continuer sans accepter|alle ablehnen|nur notwendige cookies|rechazar todo[s]?|rechazar todas(?: las cookies)?|rifiuta tutto|rejeitar todos|tudo rejeitar|alles weigeren)$/iu;
  const account=/\b(?:log[ -]?in|sign[ -]?in|checkout|billing|payment|password|credit card|complete (?:your )?(?:order|purchase)|manage (?:my |your )?(?:subscription|account)|reset access|two.factor|captcha|verify your identity|create (?:an? |your )?account)\b/i;
  const notice=/cookie|consent|onetrust|didomi|qc-cmp/i;
  const anti=/\bad[ -]?block(?:ing|er|ers| plus)?\b/i;
  const blockRequest=/disable|turn off|detected|allow (?:our )?ads|whitelist|pause|deactivate|preventing|blocking ads/i;
  const backdrop='.modal-backdrop,.overlay-backdrop,.modal-overlay,.scrim,[data-backdrop]';
  const lock=/^(?:hidden|clip)$/;
  function label(el) {
    return [el.id,el.getAttribute('class'),el.getAttribute('aria-label'),el.getAttribute('data-testid')]
      .map(s=>s?.slice(0,160)).join(' ');
  }
  function excerpt(el,limit) {
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    let text='';
    for (let n,i=0;i<56 && text.length<limit && (n=walker.nextNode());i++) {
      if (!n.parentElement.closest('script,style,noscript,template,textarea,[contenteditable],input,[hidden]'))
        text+=' '+n.data.slice(0,limit-text.length);
    }
    return text.replace(/\s+/g,' ').trim();
  }
  function visible(el) {
    if (!el?.isConnected || !el.getClientRects().length) return false;
    const css=getComputedStyle(el);
    return css.visibility==='visible' && css.display!=='none';
  }
  function player(el) {
    return el instanceof HTMLMediaElement && !el.srcObject && !el.closest('form,[contenteditable]') &&
      !el.matches(':fullscreen') && el!==document.pictureInPictureElement;
  }
  let started=false;
  function start(options={}) {
    if (started || window!==window.top || !/^https?:$/.test(location.protocol)) return;
    started=true;
    const cfg=settings(options);
    const notify=category=>{if (typeof options.onAction==='function') options.onAction(category);};
    const restricted=()=>sensitive.test(location.hostname+location.pathname+location.hash);
    const protectedPage=()=>restricted() || document.designMode==='on';
    if (!cfg.annoyances && !cfg.cookies && !cfg.sponsored && !cfg.layout && !cfg.compatibility &&
        !cfg.autoplay && !cfg.cleanLinks && !cfg.pixels) return;
    const consentSeen=new WeakSet(), manualVideo=new WeakSet(), failures=new WeakMap();
    let clicked=0, interaction=0, consentActions=0, playbackGesture=0;
    function action(ev) {
      if (!ev.isTrusted) return;
      const el=ev.target;
      if (!(el instanceof Element) || el.closest('[contenteditable],input,textarea,select') ||
          ev.type==='keydown' && !['Enter',' '].includes(ev.key)) return;
      if (ev.type==='pointerdown' || ev.type==='keydown') {
        interaction=performance.now()+5000;
        const target=el.closest('a,button,[role=button]');
        const description=target ? label(target)+' '+excerpt(target,100) : '';
        if (el instanceof HTMLMediaElement || /play|watch|retry|replay|resume/i.test(description)) {
          playbackGesture=interaction;
          if (el instanceof HTMLMediaElement) manualVideo.add(el);
        }
        if (/newsletter|subscribe|sign in|install|download|open app|sharing|share|notifications?|watch|play|settings|preferences|privacy|consent|cookies?/i.test(description))
          clicked=performance.now()+12000;
      }
      if (ev.type==='keydown' || protectedPage()) return;
      const link=el.closest('a[href]');
      if (!link || link.closest('form,[contenteditable]') || link.hasAttribute('download')) return;
      if (cfg.pixels && link.hasAttribute('ping')) {
        link.removeAttribute('ping');
        notify('pixels');
      }
      if (!cfg.cleanLinks || !link.getAttribute('href').includes('?')) return;
      const clean=cleanURL(link.href,location.origin);
      if (clean) {
        link.href=clean;
        notify('cleanLinks');
      }
    }
    for (const kind of ['pointerdown','keydown','click','auxclick','contextmenu'])
      window.addEventListener(kind,action,{capture:true,passive:true});
    if (cfg.autoplay) document.addEventListener('play',ev=>{
      const media=ev.target;
      if (!ev.isTrusted || !player(media) || !media.autoplay || media.paused ||
          manualVideo.has(media) || protectedPage() || document.fullscreenElement ||
          navigator.userActivation?.isActive || performance.now()<interaction) return;
      media.pause();
      notify('autoplay');
    },true);
    if (cfg.compatibility && typeof options.onBreakage==='function') document.addEventListener('error',ev=>{
      const media=ev.target;
      if (!ev.isTrusted || !player(media) || !media.controls || !visible(media) ||
          protectedPage() || document.hidden || ![2,4].includes(media.error?.code) ||
          !playbackGesture || performance.now()>playbackGesture || media.clientWidth<160) return;
      let url;
      try { url=new URL(media.currentSrc || media.src); } catch { return; }
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port ||
          !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname) || sensitive.test(url.hostname)) return;
      const prev=failures.get(media), now=performance.now();
      if (prev?.host===url.hostname && now-prev.time<60000) {
        if (prev.reported) return;
        prev.reported=true;
        // Retry the failed control once, only after the worker confirmed a
        // tab-scoped recovery rule. Do not start playback or follow a new URL.
        Promise.resolve(options.onBreakage({reason:'player-error',host:url.hostname,type:'media'})).then(result=>{
          if (!result?.ok || document.hidden || protectedPage() || performance.now()>playbackGesture ||
              !player(media) || !visible(media) || !media.controls || !media.error ||
              (media.currentSrc || media.src)!==url.href || media.src && media.src!==url.href) return;
          media.load();
          notify('compatibility');
        }).catch(()=>{});
      } else failures.set(media,{host:url.hostname,time:now,reported:false});
    },true);

    // Never click a generic close, accept, submit or settings control. A
    // clearly labeled standalone refusal is the only automatic action.
    function decline(el) {
      if (!cfg.cookies || consentActions>=3 || consentSeen.has(el) || el.querySelector(credential)) return;
      const buttons=el.querySelectorAll('button,[role=button]:not(a)');
      if (buttons.length>40) return;
      for (const button of buttons) {
        if (!(button instanceof HTMLElement) || button.closest('form,a,[contenteditable]') || button.hasAttribute('form') ||
            button.matches(':disabled,[aria-disabled=true]') || !visible(button)) continue;
        const title=excerpt(button,96), aria=button.getAttribute('aria-label')?.trim();
        if (!reject.test(title || aria || '') || aria && title && !reject.test(aria)) continue;
        if (getComputedStyle(button).opacity==='0' || consentSeen.has(button) || button.closest('[inert],[aria-hidden=true]')) continue;
        consentSeen.add(button);
        consentSeen.add(el);
        consentActions++;
        button.click();
        notify('cookies');
        return;
      }
    }
    // Style changes only target the selected node. Reused feed cards and
    // newly populated ad containers get their original inline style back.
    const hidden=new WeakMap();
    function hide(el,kind) {
      if (hidden.has(el) || !el.isConnected || el.matches('body,html,main,[role=main]') ||
          el.closest(skip) || el.contains(document.activeElement) &&
          !(el.matches('dialog[open]') &&
            !document.activeElement.matches('input,textarea,select,[contenteditable]'))) return false;
      hidden.set(el,{kind,value:el.style.getPropertyValue('display'),priority:el.style.getPropertyPriority('display')});
      el.style.setProperty('display','none','important');
      if (el.matches('dialog[open]')) el.close();
      if (el.matches(':popover-open')) el.hidePopover();
      if (kind!=='shade') notify(kind);
      return true;
    }
    function restore(el) {
      const entry=hidden.get(el);
      if (!entry) return;
      hidden.delete(el);
      if (el.style.display==='none' && el.style.getPropertyPriority('display')==='important') {
        if (entry.value) el.style.setProperty('display',entry.value,entry.priority);
        else el.style.removeProperty('display');
      }
    }
    const flow=new Map();
    function restoreFlow() {
      for (const [el,[val,priority]] of flow) {
        if (el.style.overflowY==='auto' && el.style.getPropertyPriority('overflow-y')==='important') {
          if (val) el.style.setProperty('overflow-y',val,priority);
          else el.style.removeProperty('overflow-y');
        }
      }
      flow.clear();
    }
    function unblock(el) {
      for (const panel of document.querySelectorAll(modal+',[role=alertdialog]'))
        if (visible(panel)) return;
      if (el.parentElement) for (const other of el.parentElement.children) {
        if (other===el || !other.matches(backdrop) || !visible(other) || other.querySelector(interactive) ||
            excerpt(other,50) || getComputedStyle(other).position!=='fixed') continue;
        hide(other,'shade');
      }
      for (const root of [document.documentElement,document.body]) if (root && lock.test(getComputedStyle(root).overflowY)) {
        if (!flow.has(root)) flow.set(root,[root.style.getPropertyValue('overflow-y'),root.style.getPropertyPriority('overflow-y')]);
        root.style.setProperty('overflow-y','auto','important');
      }
    }
    function popup(el) {
      if (el.matches('body,html,main,article,[role=main]') || el.closest(skip) ||
          el.querySelector('main,[role=main],article,[data-zap-reader]')) return;
      if (hidden.has(el)) {
        if (el.querySelector(credential) || account.test(label(el)+' '+excerpt(el,250))) {
          restore(el);
          restoreFlow();
        }
        return;
      }
      if (!visible(el)) return;
      const name=label(el), mode=getComputedStyle(el).position;
      if (!el.matches(modal) && !['fixed','sticky','absolute'].includes(mode) &&
          !notice.test(name) && !el.hasAttribute('data-cookie-banner') && !el.hasAttribute('data-consent-banner')) return;
      if (el.matches(modal) && flow.size) restoreFlow();
      if (performance.now()<clicked || el.querySelector(credential)) return;
      const text=excerpt(el,900), both=name+' '+text;
      if (cookie.test(text) || notice.test(name) || el.hasAttribute('data-cookie-banner') || el.hasAttribute('data-consent-banner')) {
        // A consent manager may synchronously detach its panel. Give the
        // traversal a chance to advance before invoking the refusal.
        if (!el.querySelector('form') && !account.test(text) && cfg.cookies && !consentSeen.has(el))
          queueMicrotask(()=>{
            if (!protectedPage() && visible(el) && !el.querySelector('form') && !account.test(excerpt(el,900))) decline(el);
          });
        return;
      }
      if (/pay[-_ ]?wall|subscription (?:required|wall)|subscribe to (?:read|continue)|unlimited access|subscriber[s -]+only/i.test(both) ||
          account.test(both) || el.querySelector('iframe,input:not([type=email]):not([type=hidden])')) return;
      const mailing=/newsletter|mailing list|email updates|news in your inbox|sign up for (?:our )?emails/i.test(both);
      if (!mailing && el.querySelector('form,input')) return;
      const block=cfg.compatibility && anti.test(both) && blockRequest.test(both) &&
        document.querySelector('article,main,[role=main],[itemprop~=articleBody]');
      const float=cfg.floating && /floating[-_ ](?:player|video)|sticky[-_ ](?:video|player)|video[-_ ]dock/i.test(name);
      const video=float && el.querySelector('video');
      if (video && (!player(video) || manualVideo.has(video) || interaction>performance.now())) return;
      if (block || cfg.annoyances && (
          cfg.newsletters && mailing ||
          cfg.prompts && /push[-_ ]?(?:notifications?|prompt)|(?:allow|enable|turn on|receive|send you|get) (?:desktop |browser |our )?notifications?|onesignal[-_ ]slidedown/i.test(both) ||
          cfg.social && /share[-_ ](?:wall|gate)|share (?:this |to |on ).{0,40}(?:continue|unlock|read)|follow us on (?:facebook|instagram|social)/i.test(both) ||
          cfg.banners && /smart[-_ ]?(?:app[-_ ]?)?banner|(?:get|install|open|download|try|continue in) (?:our |the |in )?app\b|open in (?:the )?app|promo[-_ ](?:banner|popup|modal)|exit[-_ ]intent|spin (?:the wheel|to win)|(?:offer|sale|deal) ends in/i.test(both) ||
          video)) {
        if (hide(el,block?'compatibility':'annoyances')) {
          if (video && !video.paused) video.pause();
          unblock(el);
        }
      }
    }

    function repair(slot) {
      // Only collapse a dedicated empty spacer around a known vanished
      // placement. A sibling link, button, photo or editorial text wins.
      const node=slot.parentElement;
      if (!cfg.layout || !node || !node.matches('div,aside,section,li') || !slotWrapper.test(label(node))) return;
      if (hidden.get(node)?.kind==='layout') restore(node);
      if (!slot.matches(slots) && !hidden.has(slot) || visible(slot) || node.childElementCount>10) return;
      for (const child of node.childNodes) {
        if (child.nodeType===3 && child.data.trim() && !spacerLabel.test(child.data.trim())) return;
        if (child.nodeType!==1 || child===slot || child.matches('script,style,template,[hidden]')) continue;
        if (child.matches(slots) && !visible(child)) continue;
        if (child.matches(interactive+',img,iframe') || child.querySelector(interactive+',img,iframe') ||
            !spacerLabel.test(excerpt(child,80))) return;
      }
      hide(node,'layout');
    }
    function sponsor(el) {
      let card=el;
      if (el.matches(badges)) card=el.closest(feed) || el;
      if (!card.matches(explicit+','+feed) || card.matches('main,[role=main],body,html') ||
          card.closest(skip) || card.querySelector('form,'+credential+',main,article,[role=article],[itemprop~=articleBody]')) {
        if (hidden.get(card)?.kind==='sponsored') restore(card);
        return;
      }
      let paid=card.matches(explicit);
      if (!paid && !card.querySelector('h1') && (card.closest(feedContext) ||
          !card.matches('article,[role=article]') || card.matches('[data-feed-item],[data-post-id],[data-testid]'))) {
        // A dedicated badge or short leading sponsor label, never a word
        // buried in the body of a post or news story.
        const badge=card.querySelector(badges);
        paid=!!badge && marker.test((badge.getAttribute('aria-label') || excerpt(badge,65)).trim());
        if (!paid) {
          const walker=document.createTreeWalker(card,NodeFilter.SHOW_TEXT);
          for (let n,i=0; i<14 && (n=walker.nextNode()); i++) {
            if (n.data.length>165) break;
            if (n.parentElement.closest('script,style,p,blockquote,pre,[hidden],[contenteditable]')) continue;
            if (marker.test(n.data.trim())) {paid=true;break;}
          }
        }
      }
      if (paid) {
        hide(card,'sponsored');
        repair(card);
      } else if (hidden.get(card)?.kind==='sponsored') restore(card);
    }
    const panels=cfg.annoyances || cfg.cookies || cfg.compatibility;
    if (!panels && !cfg.sponsored && !cfg.layout && !cfg.pixels) return;
    function potential(el) {
      if (!(el instanceof HTMLElement)) return false;
      const tag=el.localName;
      if (tag==='article' || tag==='dialog' || tag==='amp-ad' || tag==='shreddit-ad-post' ||
          tag==='img' && el.loading==='lazy' || hidden.has(el)) return true;
      if (!el.hasAttributes()) return false;
      const cls=el.className, id=el.id;
      if (panels && named(el) || dynamicName.test(cls) || dynamicName.test(id)) return true;
      if (el.attributes.length<=(cls ? 1 : 0)+(id ? 1 : 0)) return false;
      return el.getAttributeNames().some(k=>attributeName.test(k));
    }
    function review(el) {
      if (!el.isConnected || protectedPage() || el.closest('[data-zap-reader]')) return;
      const previous=hidden.get(el)?.kind;
      if (previous==='layout' || previous==='sponsored' && !el.matches(promotions)) restore(el);
      if (cfg.sponsored && el.matches(promotions)) sponsor(el);
      if (cfg.layout && el.matches(slots)) repair(el);
      if (panels && (named(el) || el.matches(prompts))) popup(el);
      if (cfg.pixels && el.matches('img[loading=lazy][src]') &&
          /^(?:0|1)$/.test(el.getAttribute('width')) && /^(?:0|1)$/.test(el.getAttribute('height')) &&
          /\/(?:tracking[-_]pixel|tracking[-_]beacon|open[-_]pixel|email[-_]open|track[-_]open)\.(?:gif|png)(?:[?#]|$)/i.test(el.src) &&
          !el.srcset && !el.closest('picture,form') && !el.complete) {
        el.removeAttribute('src');
        notify('pixels');
      }
    }

    // Inspect each added subtree once. A busy feed must not monopolize a
    // frame. Yield at short intervals and leave no timer running on idle tabs.
    const queue=new Set();
    let frame, walker;
    function scan() {
      frame=0;
      if (document.hidden) return;
      const until=performance.now()+3;
      let visited=0;
      while (walker || queue.size) {
        let node;
        if (walker) {
          node=walker.nextNode();
          if (!node) { walker=null; continue; }
        } else {
          node=queue.values().next().value;
          queue.delete(node);
          if (!node.isConnected || queue.has(node.parentElement)) continue;
          if (node.firstElementChild) walker=document.createTreeWalker(node,NodeFilter.SHOW_ELEMENT);
        }
        if (potential(node)) review(node);
        if (++visited%64===0 && performance.now()>=until) break;
      }
      schedule();
    }
    function schedule() {
      if (!frame && (walker || queue.size) && !document.hidden) frame=requestAnimationFrame(scan);
    }
    function add(el) {
      if (!(el instanceof HTMLElement) || queue.has(document) || queue.has(el)) return;
      if (queue.size>=1024) {queue.clear();queue.add(document);return;}
      if (!queue.has(el.parentElement)) queue.add(el);
    }
    const observer=new MutationObserver(records=>{
      for (const rec of records) {
        const el=rec.target;
        if (rec.type==='attributes') {
          if (potential(el)) add(el);
        } else {
          if (el instanceof HTMLElement && el!==document.body && el!==document.documentElement) {
            if (hidden.has(el) || el.matches(modal+',.modal,.popup,'+feed)) add(el);
            else if (el.localName==='span' || el.localName==='strong' || el.localName==='button') {
              const card=el.closest(feed+','+modal+',.modal,.popup');
              if (card) add(card);
            }
          }
          for (const child of rec.addedNodes) {
            if (child.nodeType!==1) continue;
            if (child.firstElementChild || potential(child)) add(child);
          }
        }
        if (queue.has(document)) break;
      }
      schedule();
    });
    function init() {
      observer.observe(document,{subtree:true,childList:true,attributes:true,
        attributeFilter:['class','open','role','aria-modal','hidden','data-sponsored','data-promoted','aria-label','data-advertisement','data-ad-type','data-text-ad']});
      queue.add(document);
      schedule();
    }
    if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',init,{once:true});
    else init();
    document.addEventListener('visibilitychange',schedule);
    function reveal(ev) {
      if (ev.target instanceof HTMLElement && (named(ev.target) || ev.target.matches(prompts))) {
        add(ev.target);
        schedule();
      }
    }
    document.addEventListener('transitionstart',reveal,true);
    document.addEventListener('animationstart',reveal,true);
  }
  globalThis.ZapWeb=Object.freeze({defaults,start,networkRules,cleanURL});
})();
