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
  const protectedUI='[data-zap-reader],nav,form,[contenteditable]:not([contenteditable=false])';
  const skip=protectedUI+',[role=alertdialog]';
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
  const article='main,article,[role=main],[itemprop~=articleBody],[data-zap-reader]';
  const wallUI=modal+',[role=alertdialog]';
  const adUnits=slots+',[data-freestar-ad],[data-fuse][data-ad-size],[data-ad-position],[data-ad-unit-path],[data-ad-client],'+
    '[id^="google_ads_iframe_"],[id^="google_ads_frame"],iframe[id^="aswift_"],[aria-label="advertisement" i],'+
    '.ad-leaderboard,.ad-rectangle,.ad-interstitial,.ad-adhesion,.ad-mrec,.ad-box,.ad-wrap,.ad-space';
  const adName=/(?:^|\s)(?:google_ads_(?:iframe_|frame)|aswift_|ad-(?:leaderboard|rectangle|interstitial|adhesion|mrec|box|wrap|space)(?:\s|$))/i;
  const adAttr=/^data-(?:freestar-ad|fuse|ad-position|ad-unit-path|ad-client)$/;
  const unitBadge=/^(?:advertisement|advertising|anzeige|publicité|publicidad|pubblicità|publicidade|advertentie|広告|广告|廣告)$/iu;
  const placementHint=/(?:^|[\s_-])(?:ads?|adunit|adslot|adcontainer|advert(?:ising|isement)?|dfp|gpt|sponsor(?:ed|ship)?|promoted|mrec|mpu|leaderboard|billboard)(?=$|[\s_-]|\d)/i;
  const adToken=/(?:^|\s)(?:ads?|adunit|adslot|adcontainer|advert(?:ising|isement)?|dfp|gpt)(?:\s|$)/;
  const commercial=/(?:^|\s)(?:sponsored|promoted|advertorial|paid (?:post|placement|content)|partner content)(?:\s|$)/;
  const sponsorName=/(?:^|\s)(?:sponsor|sponsorship)(?:\s|$)/;
  const positionToken=/(?:^|\s)(?:leaderboard|billboard|placeholder|rail|slot|banner|sticky|inline|mrec|mpu|skyscraper|container|wrapper|widget|module|unit|gpt|dfp|box)(?:\s|$)/;
  function tokens(el) {
    // Utility classes can push the commercial marker well past a short
    // display label. Only expand the class field on a matched candidate.
    return [el.id.slice(0,160),el.getAttribute('class')?.slice(0,1024),el.getAttribute('aria-label')?.slice(0,160),
      el.getAttribute('data-testid')?.slice(0,160)].join(' ').replace(/([a-z])([A-Z])/g,'$1 $2')
      .toLowerCase().replace(/[^a-z]+/g,' ').trim();
  }
  const anti=/adblock(?:ing|ers?)?|block(?:ing|ed)?(?:our|the)?ad(?:s|vertis)|ads(?:are|havebeen)?blocked|werbeblocker|bloque(?:ur|ador)(?:de|des)?(?:pub|anunc)/;
  const request=/disabl|turn(?:it)?off|detect|allow(?:list|(?:our|the)?ads)|whitelist|pause|deactivat|preventing|unblock|(?:you|youre|youare|currently|seemtobe)using|itlookslike|is(?:on|enabled|active)|we(?:ve)?noticed|desactiv|deaktivier/;
  const support=/relyonads|ads(?:help|keep|support)|support(?:us|our|this)|free(?:access|content)|continue(?:reading|without|to(?:site|article))|access(?:our|this)content/;
  function wallText(el) {
    // Work only on a bounded, already visible panel. Include labels for
    // image buttons, and join words split between spans or invisible marks.
    let s=excerpt(el,1600);
    const labels=el.querySelectorAll('button,[role=button],img[alt],[aria-label]');
    for (let i=0;i<Math.min(labels.length,12);i++)
      s+=' '+(labels[i].getAttribute('aria-label') || labels[i].getAttribute('alt') || '').slice(0,100);
    return s.trim();
  }
  function disablePrompt(text,panel) {
    const s=text.normalize('NFKD').toLowerCase().replace(/[^a-z]/g,'');
    if (panel && s.includes('support') && /allow(?:our)?ads(?:on|for|to)/.test(s)) {
      const buttons=panel.querySelectorAll('button,[role=button],a[href]');
      for (let i=0;i<Math.min(buttons.length,12);i++) {
        const button=buttons[i];
        if (/^allow\s+(?:our\s+)?ads\b/i.test(excerpt(button,120) || button.getAttribute('aria-label') || '')) return true;
      }
    }
    return anti.test(s) && (request.test(s) || support.test(s) || /(?:youare|youre)blockingads/.test(s)) ||
      /blocker/.test(s) && /(?:support|allowlist)/.test(s) && /unlock/.test(s) && /continue/.test(s) ||
      /(?:please|continueby|to(?:continue|read))allow(?:our|the)?ads|allowads(?:onthissite|tocontinue)|allowadsonour(?:site|website)/.test(s) ||
      /(?:allow|enable|unblock)(?:our|the)?ads/.test(s) && support.test(s);
  }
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
      if (!n.parentElement?.closest('script,style,noscript,template,textarea,[contenteditable],input,[hidden]'))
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
    const hidden=new WeakMap(),reopened=new WeakMap();
    function hide(el,kind) {
      const wall=kind==='compatibility';
      if (hidden.has(el) || !el.isConnected || el.matches('body,html,main,[role=main]') ||
          el.closest(wall?protectedUI:skip) || el.contains(document.activeElement) && !wall &&
          !(el.matches('dialog[open]') &&
            !document.activeElement.matches('input,textarea,select,[contenteditable]'))) return false;
      hidden.set(el,{kind,value:el.style.getPropertyValue('display'),priority:el.style.getPropertyPriority('display')});
      el.style.setProperty('display','none','important');
      if (wall) {
        // Catch a provider reopening the same portal. Observe only that
        // node, stop on reuse and bound the work even if scripts fight CSS.
        const watch=new MutationObserver(()=>{
          if (hidden.get(el)?.kind!==kind) return watch.disconnect();
          if (el.style.display==='none' && el.style.getPropertyPriority('display')==='important' &&
              !el.matches('dialog[open]')) return;
          const attempts=reopened.get(el) || 0;
          if (attempts>=4) return watch.disconnect();
          reopened.set(el,attempts+1);
          restore(el);
          add(el);schedule();
        });
        watch.observe(el,{attributes:true,attributeFilter:['style','open']});
        hidden.get(el).watch=watch;
      }
      if (el.matches('dialog[open]')) el.close();
      if (el.matches(':popover-open')) el.hidePopover();
      if (kind!=='shade') notify(kind==='logo'?'partner':kind);
      return true;
    }
    function restore(el) {
      const entry=hidden.get(el);
      if (!entry) return;
      entry.stopScroll?.();
      entry.watch?.disconnect();
      hidden.delete(el);
      if (el.style.display==='none' && el.style.getPropertyPriority('display')==='important') {
        if (entry.value) el.style.setProperty('display',entry.value,entry.priority);
        else el.style.removeProperty('display');
      }
    }
    const flow=new Map();
    function restoreFlow() {
      for (const [el,properties] of flow) {
        for (const [key,[val,priority,replacement]] of properties) {
          if (el.style.getPropertyValue(key)!==replacement || el.style.getPropertyPriority(key)!=='important') continue;
          if (val) el.style.setProperty(key,val,priority);
          else el.style.removeProperty(key);
        }
      }
      flow.clear();
    }
    function release(el,key,value) {
      if (!flow.has(el)) flow.set(el,new Map());
      const fields=flow.get(el);
      if (!fields.has(key)) fields.set(key,[el.style.getPropertyValue(key),el.style.getPropertyPriority(key),value]);
      el.style.setProperty(key,value,'important');
    }
    let lockWatch, resetWatch;
    function watchReset(el) {
      resetWatch?.stop();
      const root=document.documentElement, body=document.body, origin=location.href;
      if (!body || document.scrollingElement!==root) return;
      // Some notices leave a window scroll handler that moves every scroll
      // straight back to the offset where the notice appeared. Observe the
      // browser's intended position before it bubbles to the page handler.
      const anchor=window.scrollY;
      let frame=0, delayed=0, replay, saved, modalWatch, resumeTimer;
      let destination=anchor, successes=0, homeUntil=0;
      function cancelTrial() {
        if (frame) cancelAnimationFrame(frame);
        clearTimeout(delayed);
        frame=delayed=0;
      }
      function stop() {
        document.removeEventListener('scroll',moved,true);
        for (const type of input) window.removeEventListener(type,interrupt,true);
        window.removeEventListener('pagehide',stop);
        cancelTrial();
        clearTimeout(resumeTimer);
        modalWatch?.disconnect();
        if (resetWatch?.stop===stop) resetWatch=null;
      }
      function active() {
        return el.isConnected && hidden.get(el)?.kind==='compatibility' && body===document.body &&
          origin===location.href && !protectedPage();
      }
      function correct(y) {
        window.scrollTo({top:y,behavior:'instant'});
        saved=replay=window.scrollY;
        successes=0;
      }
      // A separate modal owns scrolling until it closes. Watch just its
      // ancestor chain, then undo the old ad lock if it was left behind.
      function pause(panel) {
        if (modalWatch || !active() || (saved===undefined && !flow.size)) return;
        cancelTrial();
        lockWatch?.();
        if (saved===undefined || window.scrollY!==anchor) saved=window.scrollY;
        const follow=dialog=>{
          modalWatch.disconnect();
          for (let p=dialog;p;p=p.parentElement) {
            modalWatch.observe(p,{childList:true,attributes:true,
              attributeFilter:['class','style','open','hidden','aria-hidden']});
          }
        };
        const resume=()=>{
          resumeTimer=0;
          if (!active()) return stop();
          // A placeholder can be replaced by a different dialog. Its
          // removal alone does not mean the page is ready for scrolling.
          const next=blockingPanel(true);
          if (next) {
            if (next!==panel) {
              panel=next;
              follow(panel);
            }
            return;
          }
          modalWatch.disconnect();
          modalWatch=null;
          if (document.fullscreenElement) return;
          if (!unblock(el,true)) return;
          if (window.scrollY===anchor && saved!==anchor) correct(saved);
        };
        modalWatch=new MutationObserver(()=>{
          if (!resumeTimer) resumeTimer=setTimeout(resume,400);
        });
        follow(panel);
      }
      function check(final) {
        frame=delayed=0;
        if (!active()) return stop();
        if (window.scrollY!==anchor) {
          if (!final) delayed=setTimeout(()=>check(true),85);
          else if (++successes>=4) stop();
          return;
        }
        const style=getComputedStyle(root), page=getComputedStyle(body);
        if (document.hidden || document.fullscreenElement || style.scrollSnapType!=='none' ||
            lock.test(style.overflowY) || lock.test(page.overflowY) || page.position==='fixed' ||
            destination>root.scrollHeight-root.clientHeight+1 || blockingPanel(true)) return;
        correct(destination);
      }
      // A deliberate reversal during the delayed check takes priority.
      const input=['wheel','pointerdown','touchstart','keydown'];
      function interrupt(event) {
        if (!event.isTrusted || modalWatch) return;
        if (event.type==='keydown' && event.key==='Home' && anchor===0) {
          homeUntil=performance.now()+600;
          if (saved!==undefined) saved=0;
        } else homeUntil=0;
        if (event.type==='wheel' && event.deltaY*(destination-anchor)>0) return;
        if (frame || delayed) cancelTrial();
      }
      function moved(event) {
        if (!event.isTrusted || event.target!==document || modalWatch) return;
        if (!active()) return stop();
        const y=window.scrollY;
        const duplicate=y===replay;
        replay=undefined;
        if (document.hidden || document.fullscreenElement) return;
        if (duplicate) {
          // Only the corrective copy would feed the same reset loop. The
          // original scroll, input events and nested scrollers stay intact.
          event.stopPropagation();
          return;
        }
        if (y===anchor || y<0 || performance.now()<homeUntil) return;
        destination=y;
        clearTimeout(delayed);
        if (!frame) frame=requestAnimationFrame(()=>check(false));
      }
      for (const type of input) window.addEventListener(type,interrupt,{capture:true,passive:true});
      document.addEventListener('scroll',moved,{capture:true,passive:true});
      window.addEventListener('pagehide',stop);
      hidden.get(el).stopScroll=stop;
      resetWatch={stop,pause};
    }
    function protectScroll(el) {
      // Some publishers lock the page after the notice has already been
      // hidden. Watch only the two root elements for that short interval.
      lockWatch?.();
      let frame=0,attempts=0;
      const roots=[document.documentElement,document.body].filter(Boolean);
      const origin=location.href;
      const stop=()=>{
        watch.disconnect();
        clearTimeout(deadline);
        clearTimeout(settled);
        clearTimeout(late);
        if (frame) cancelAnimationFrame(frame);
        lockWatch=null;
      };
      const inspect=()=>{
        if (frame) return;
        frame=requestAnimationFrame(()=>{
          frame=0;
          if (location.href!==origin || protectedPage() || hidden.get(el)?.kind!=='compatibility' ||
              interaction>performance.now() || roots[1]!==document.body) return stop();
          if (!roots.some(r=>lock.test(getComputedStyle(r).overflowY) ||
              r===document.body && getComputedStyle(r).position==='fixed')) return;
          if (++attempts>8) return stop();
          unblock(el,true);
        });
      };
      const watch=new MutationObserver(inspect);
      // A later stylesheet can lock a root without an attribute mutation.
      const settled=setTimeout(inspect,1800);
      const late=setTimeout(inspect,5400);
      const deadline=setTimeout(stop,8000);
      for (const root of roots) watch.observe(root,{attributes:true,attributeFilter:['class','style']});
      lockWatch=stop;
    }
    function passivePanel(panel) {
      if (!panel.matches('[role=dialog]:not([aria-modal=true]):not(dialog):not([popover])') ||
          panel.matches(protectedUI) || panel.querySelector(credential+',form,input') ||
          panel.querySelector('iframe:focus') ||
          account.test(label(panel)+' '+excerpt(panel,400))) return false;
      const r=panel.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom<=0 || r.right<=0 ||
          r.top>=innerHeight || r.left>=innerWidth) return true;
      return r.width>=innerWidth*.6 && r.height<=innerHeight*.27 &&
        (r.top<=24 || r.bottom>=innerHeight-24);
    }
    function blockingPanel(wall) {
      for (const panel of document.querySelectorAll(modal+',[role=alertdialog]'))
        // A separate docked notice can stay visible and interactive while
        // scrolling is restored after a confirmed ad-block interruption.
        if (visible(panel) && !(wall && passivePanel(panel))) return panel;
      return null;
    }
    function unblock(el,wall=false) {
      if (blockingPanel(wall)) return false;
      if (el.parentElement) for (const other of el.parentElement.children) {
        if (other===el || !other.matches(backdrop) || !visible(other) || other.querySelector(interactive) ||
            excerpt(other,50) || getComputedStyle(other).position!=='fixed') continue;
        hide(other,'shade');
      }
      for (const root of [document.documentElement,document.body]) if (root && lock.test(getComputedStyle(root).overflowY)) {
        release(root,'overflow-y','auto');
      }
      if (wall && document.body) {
        const body=document.body, css=getComputedStyle(body);
        if (css.position==='fixed' && body.scrollHeight>innerHeight) {
          const y=-parseFloat(css.top);
          release(body,'position','static');
          if (y>0) window.scrollTo(0,y);
        }
        for (const region of document.querySelectorAll('main[inert],article[inert],[role=main][inert]'))
          if (!region.contains(el) && !region.closest('[hidden],[aria-hidden=true]')) region.removeAttribute('inert');
      }
      return true;
    }
    // Providers may insert a nameless portal after load. Geometry selects
    // candidates only. Never dismiss on size, button count or a vendor alone.
    const candidates=new WeakSet(),shadowPanels=new WeakSet(),pendingWalls=new WeakSet();
    // Portals often exist before their styles or copy arrive. A delayed
    // visibility change need not insert any nodes or start an animation.
    // Recheck the panel itself, never rescan the page on a timer.
    function watchWall(el) {
      if (pendingWalls.has(el)) return;
      pendingWalls.add(el);
      const check=()=>{
        if (document.hidden || !el.isConnected || protectedPage() || hidden.has(el)) return;
        wall(el);
      };
      let frame=0;
      const watch=new MutationObserver(()=>{
        if (!frame && !hidden.has(el)) frame=requestAnimationFrame(()=>{frame=0;check();});
      });
      watch.observe(el,{subtree:true,characterData:true,attributes:true,attributeFilter:['style','hidden','class','aria-hidden']});
      // Only suspect overlays get a short grace period for changes made
      // by ancestor classes, a stylesheet load, or a delayed text update.
      setTimeout(check,250);
      setTimeout(()=>{watch.disconnect();check();},1600);
    }
    function portal(el) {
      return cfg.compatibility && (el.parentElement===document.body && el.matches('div,aside,section,span,ins') ||
        el.matches('[role=alertdialog]') || el.hasAttribute('style') && el.style.position==='fixed' ||
        candidates.has(el) || !!el.shadowRoot);
    }
    // A CSS-positioned panel can be buried under an arbitrary number of
    // portal wrappers. Only follow a short chain on a relevant heading/CTA.
    function heading(el) {
      return /^(?:h[1-4]|button)$/.test(el.localName) || el.getAttribute('role')==='heading';
    }
    function nearWall(el) {
      if (el.closest(protectedUI)) return;
      const text=excerpt(el,180)+' '+(el.getAttribute('aria-label') || '');
      if (!/ad[\s-]*blo|block(?:ing|ed)? (?:the )?ads|allow ads|disable|support (us|our)|werbeblocker|bloque(?:ur|ador)/i.test(text)) return;
      for (let p=el.parentElement,n=0;p && p!==document.body && n<6;n++,p=p.parentElement) {
        if (p.matches(article)) break;
        if (wall(p) || candidates.has(p)) break;
      }
    }
    function accountPanel(panel,text) {
      if (!account.test(text)) return false;
      // An optional login link below an ad-block request isn't a login
      // dialog. Inputs, forms, payment wording and account headings win.
      if (!disablePrompt(text,panel) || panel.querySelector(credential+',input,form')) return true;
      const heading=panel.querySelector('h1,h2,h3,[role=heading]');
      if (heading && account.test(excerpt(heading,140)) ||
          account.test(text.replace(/\b(?:log|sign)[ -]?in\b/gi,''))) return true;
      const controls=panel.querySelectorAll('a[href],button,[role=button]');
      for (let i=0;i<Math.min(controls.length,12);i++) {
        const action=controls[i];
        if (/\b(?:log|sign)[ -]?in\b/i.test(excerpt(action,100)+' '+(action.getAttribute('aria-label') || ''))) return false;
      }
      // A secondary login hint may be plain text beside the actions.
      // Require both the explicit request and the ad blocker reference.
      return !controls.length || !/\b(?:allow|enable)\s+(?:our\s+)?ads\b/i.test(text) ||
        !/\bad[\s-]?block(?:er|ing)?\b/i.test(text);
    }
    function wall(el) {
      if (!cfg.compatibility || el.closest(protectedUI) || el.matches('body,html,'+article)) return false;
      const panel=el.shadowRoot || el;
      const dialog=el.matches(wallUI);
      if (!dialog && !['fixed','absolute','sticky'].includes(getComputedStyle(el).position)) return false;
      if (panel.querySelector(article)) return false;
      candidates.add(el);
      if (el.shadowRoot && !shadowPanels.has(panel)) {
        shadowPanels.add(panel);
        new MutationObserver(()=>{add(el);schedule();}).observe(panel,{childList:true,subtree:true});
      }
      if (performance.now()<clicked || panel.querySelector(credential+',form,input:not([type=hidden]),iframe,video,audio')) return false;
      if (!visible(el)) {
        if (dialog || el.parentElement===document.body || panel.querySelector('button,[role=button]')) watchWall(el);
        return false;
      }
      const text=wallText(panel), name=label(el);
      if (accountPanel(panel,text) || cookie.test(text) || notice.test(name) ||
          /captcha|challenge|security check|verify (?:you|human)|privacy settings|payment|billing/i.test(name+' '+text)) return false;
      if (!disablePrompt(text,panel)) {
        if ((dialog || el.parentElement===document.body) &&
            (!text || text.length<140 && panel.querySelector('button,[role=button]'))) watchWall(el);
        return false;
      }
      if (!dialog && !named(el) && !el.matches(prompts)) {
        const r=el.getBoundingClientRect();
        if (r.width<Math.min(innerWidth*.65,240) || r.height<60 || r.bottom<0 || r.top>innerHeight ||
            !panel.querySelector('button,[role=button],a[href],h1,h2,h3,[role=heading]') &&
            (r.width<innerWidth*.8 || r.height<innerHeight*.6)) return false;
      }
      if (!hide(el,'compatibility')) return false;
      unblock(el,true);
      protectScroll(el);
      watchReset(el);
      return true;
    }
    function popup(el) {
      if (hidden.has(el)) {
        const isWall=hidden.get(el).kind==='compatibility', root=el.shadowRoot || el;
        const text=isWall?wallText(root):label(el)+' '+excerpt(el,250);
        if (el.querySelector(credential) || accountPanel(root,text) || isWall && !disablePrompt(text,root)) {
          restore(el);
          restoreFlow();
        } else return;
      }
      if (wall(el)) return;
      if (el.matches('body,html,main,article,[role=main]') || el.closest(skip) ||
          el.querySelector('main,[role=main],article,[data-zap-reader]')) return;
      if (!named(el) && !el.matches(prompts)) return;
      if (!visible(el)) return;
      const name=label(el), mode=getComputedStyle(el).position;
      if (!el.matches(modal) && !['fixed','sticky','absolute'].includes(mode) &&
          !notice.test(name) && !el.hasAttribute('data-cookie-banner') && !el.hasAttribute('data-consent-banner')) return;
      if (el.matches(modal) && (flow.size || resetWatch) && !passivePanel(el)) {
        resetWatch?.pause(el);
        restoreFlow();
      }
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
      const float=cfg.floating && /floating[-_ ](?:player|video)|sticky[-_ ](?:video|player)|video[-_ ]dock/i.test(name);
      const video=float && el.querySelector('video');
      if (video && (!player(video) || manualVideo.has(video) || interaction>performance.now())) return;
      if (cfg.annoyances && (
          cfg.newsletters && mailing ||
          cfg.prompts && /push[-_ ]?(?:notifications?|prompt)|(?:allow|enable|turn on|receive|send you|get) (?:desktop |browser |our )?notifications?|onesignal[-_ ]slidedown/i.test(both) ||
          cfg.social && /share[-_ ](?:wall|gate)|share (?:this |to |on ).{0,40}(?:continue|unlock|read)|follow us on (?:facebook|instagram|social)/i.test(both) ||
          cfg.banners && /smart[-_ ]?(?:app[-_ ]?)?banner|(?:get|install|open|download|try|continue in) (?:our |the |in )?app\b|open in (?:the )?app|promo[-_ ](?:banner|popup|modal)|exit[-_ ]intent|spin (?:the wheel|to win)|(?:offer|sale|deal) ends in/i.test(both) ||
          video)) {
        if (hide(el,'annoyances')) {
          if (video && !video.paused) video.pause();
          unblock(el);
        }
      }
    }

    const frameLabel=/^(?:ad|advertisement|advertising|ad frame|sponsored content|anzeige|publicité|publicidad|pubblicità|publicidade|advertentie|広告|广告|廣告)$/iu;
    function adFrame(el) {
      if (el.localName!=='iframe') return false;
      if (['title','aria-label'].some(k=>frameLabel.test(el.getAttribute(k)?.trim() || ''))) return true;
      // Some inserted frames have a random suffix and no source URL. Require
      // both an ad identifier and an independently marked slot or caption.
      const id=tokens(el), parent=el.parentElement;
      if (!parent || !adToken.test(id)) return false;
      const wrapper=tokens(parent);
      const caption=parent.previousElementSibling;
      return adToken.test(wrapper) && (positionToken.test(id+' '+wrapper) ||
          /\b(?:inline|banner|advertisement)\b/i.test(el.title) ||
          caption?.matches('small,span,p') && unitBadge.test(excerpt(caption,50)));
    }
    function badge(el) {
      return el.matches('.ad-label,.advertisement-label,[data-ad-label],small') &&
        !el.firstElementChild && el.firstChild?.length<=24 && unitBadge.test(el.textContent.trim());
    }
    const reserved='main,article,[role=main],[role=article],[data-zap-reader],nav,form,input,select,textarea,button,[contenteditable],h1,[itemprop~=articleBody]';
    const paidCaption=/^(?:sponsored(?: by| content)?|promoted|paid (?:post|content)|partner content|advertisement|advertising|ads?)$/i;
    const commercialPath=/\/(?:ads?|advertisements?|sponsored|paid-content|promoted|adclick|adserver|banners?)\//i;
    function adAsset(image,banner=false) {
      try {
        const url=new URL(image.currentSrc || image.src);
        return /^https?:$/.test(url.protocol) && url.hostname!==location.hostname &&
          (commercialPath.test(url.pathname) || banner && /(?:^|[./_-])(?:adverts?|banners?|adclick|ads)(?:[./_-]|$)/i.test(url.pathname));
      } catch { return false; }
    }
    function paidUnit(el,id) {
      if (!el.matches('a[href],article,section,aside,div,li,span,img') || el.closest(skip)) return false;
      if (el.localName==='img') {
        // A keyword in a photo caption or URL can be editorial. Require a
        // linked creative with a second independent advertising signal.
        const marked=['title','alt','aria-label'].some(k=>/^(?:ads?|advertisement|sponsored by)$/i.test(el.getAttribute(k)?.trim() || ''));
        if (!marked && !adToken.test(id)) return false;
        const link=el.closest('a[href]');
        return !!link && (marked && link.hostname!==location.hostname || adAsset(el)) && !link.closest('figure,nav') &&
          !link.querySelector('p,h1,h2,h3,article') && !excerpt(link,60);
      }
      const paid=commercial.test(id), sponsor=sponsorName.test(id);
      if (!paid && !sponsor && !adToken.test(id)) return false;
      if (el.childElementCount>20 || el.querySelector(reserved+',video,audio') ||
          el.matches('article') && el.querySelector('p + p,[itemprop~=headline] + [itemprop~=articleBody]')) return false;
      if (paid && /^sponsored\b/i.test(el.getAttribute('aria-label') || '') &&
          el.querySelector('iframe') && !el.querySelector('h2,h3,p,a[href]') &&
          (el.matches('[data-ad-placement],[data-ad-slot]') || paidCaption.test(excerpt(el,80)) ||
           positionToken.test(id) && [...el.querySelectorAll('span,small,label')].slice(0,20)
             .some(n=>paidCaption.test(excerpt(n,50))))) return true;
      const link=el.closest('a[href]') || el.querySelector('a[href]');
      if (!link || !el.querySelector('img,picture,canvas')) return false;
      if (adToken.test(id) && el.childElementCount<=3 && !el.querySelector('h2,h3,p,figure') &&
          el.querySelectorAll('a[href]').length===1 && el.querySelectorAll('img').length===1 &&
          !excerpt(el,60) && adAsset(link.querySelector('img'),true)) return true;
      if (paid && (adToken.test(id) || /(?:^| )(?:native|promo|sponsored story|sponsored post|sponsored card|paid content)(?: |$)/.test(id))) return true;
      if (paid && /(?:^| )(?:rail|widget|module|banner|card|promotion|teaser|partner)(?: |$)/.test(id) ||
          adToken.test(id) && !el.querySelector('h2,h3,h4,p,figure') && el.querySelectorAll('a[href]').length===1) {
        const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        for (let n,i=0;i<24 && (n=walker.nextNode());i++)
          if (n.length<=36 && paidCaption.test(n.data.trim()) && !n.parentElement.closest('p,blockquote,script,style')) return true;
      }
      if ((sponsor || paid) && link.contains(el) && link.hostname!==location.hostname &&
          !link.querySelector('h1,h2,h3,p,article') &&
          (!excerpt(link,60) || paidCaption.test(excerpt(link,60)) ||
           link.parentElement && commercial.test(tokens(link.parentElement)) && excerpt(link,100).length<80)) return true;
      return el===link && adToken.test(id) && commercialPath.test(link.pathname);
    }
    function emptyUnit(el,id) {
      const sponsorSlot=commercial.test(id) && /\b(?:inline|slot|placeholder|banner)\b/.test(id);
      if (!el.matches('section,div,aside,ins,span,li') || el.childElementCount>16 ||
          el.closest(skip) || !sponsorSlot && !adToken.test(id) && !/\b(?:leaderboard|billboard|mpu|mrec)\b/.test(id)) return false;
      // Do not collapse a publisher's layout grid simply because its name
      // includes "ads". Require a dedicated empty slot or bare ad caption.
      if (el.querySelector(reserved+',h2,h3,h4,figure,video,audio,iframe,a[href],img,picture,object,embed,canvas,[role=button]')) return false;
      const text=excerpt(el,160);
      if (text && !spacerLabel.test(text) && !unitBadge.test(text)) return false;
      if (getComputedStyle(el).backgroundImage!=='none' && !(text && /\bplaceholder\b/.test(id))) return false;
      const dedicated=sponsorSlot || unitBadge.test(el.getAttribute('aria-label')?.trim() || '') ||
        adToken.test(id) && (positionToken.test(id) || !!text || /\b(?:ads?|advert|adcontainer|adunit|adslot)\b/.test(id)) ||
        /\b(?:leaderboard|billboard|mpu|mrec)\b/.test(id) && el.parentElement && adToken.test(tokens(el.parentElement));
      return !!dedicated && el.getBoundingClientRect().height>=12;
    }
    function possibleUnit(el) {
      return placementHint.test(el.id) || placementHint.test(el.className) || /sponsor/i.test(el.className) ||
        el.hasAttribute('aria-label') && placementHint.test(el.getAttribute('aria-label')) ||
        el.hasAttribute('data-testid') && placementHint.test(el.getAttribute('data-testid')) ||
        el.localName==='img' && (placementHint.test(el.alt) || placementHint.test(el.title));
    }
    const logos=new WeakMap();
    function sponsorLogo(el,id) {
      if (!commercial.test(id) || !/\bheader\b/.test(id) || el.closest(skip) ||
          el.childElementCount>4 || !el.querySelector('h2,h3') ||
          el.querySelector(reserved+',p,figure,video,audio') || el.querySelectorAll('a[href]').length!==1) return;
      const link=el.querySelector('a[href]');
      if (/^https?:$/.test(link.protocol) && link.hostname!==location.hostname &&
          !link.querySelector('h2,h3,h4') && link.querySelectorAll('img').length===1 &&
          !excerpt(link,60)) return link;
    }
    function inspectUnit(el,previous) {
      const id=tokens(el);
      if (previous==='spacer' || previous==='partner') restore(el);
      if (cfg.sponsored) {
        const old=logos.get(el), link=sponsorLogo(el,id);
        if (old && old!==link) {
          if (hidden.get(old)?.kind==='logo') restore(old);
          logos.delete(el);
        }
        if (link && hide(link,'logo')) logos.set(el,link);
      }
      if (cfg.sponsored && paidUnit(el,id)) {
        hide(el,'partner');
        return;
      }
      if (cfg.layout && emptyUnit(el,id)) hide(el,'spacer');
    }
    function placement(el) {
      const frame=adFrame(el);
      const marked=badge(el);
      if (frame || el.matches(adUnits)) {
        if (el.matches('main,article,body,html,[role=main],form,button') || el.closest(skip) ||
            el.querySelector(article+',form,h1,h2,textarea,input,select,[contenteditable]')) {
          if (hidden.get(el)?.kind==='placement') restore(el);
          return;
        }
        if (frame || el.matches('img,iframe,ins') || el.querySelector('iframe,img,video,canvas,object,embed')) {
          hide(el,'placement');
          repair(el);
        }
      } else if (hidden.get(el)?.kind==='placement') restore(el);
      if (!frame && !marked) return;
      // A blank or inline ad frame has no URL for network filtering. Many
      // slots also contain a separate fallback image on the publisher's CDN.
      let owner=el.parentElement;
      for (let n=0;owner && n<3;n++,owner=owner.parentElement) {
        if (!owner.matches('div,aside,section,ins,span') || owner.childElementCount>10 ||
            owner.querySelector(article+',form,h1,h2,h3,p,figure,video,button,input,[contenteditable]')) break;
        if (!marked && !slotWrapper.test(label(owner)) && !owner.matches(adUnits) && !adToken.test(tokens(owner)) &&
            !/(?:^|[\s_-])(?:leaderboard|billboard|mrec|mpu|skyscraper|adhesion)(?:$|[\s_-])/i.test(label(owner))) continue;
        const caption=excerpt(owner,100);
        if (caption && !spacerLabel.test(caption) && !unitBadge.test(caption)) break;
        if (marked && !owner.querySelector('iframe,a[href] img,canvas')) continue;
        if ([...owner.querySelectorAll('iframe')].some(f=>!adFrame(f))) break;
        hide(owner,'placement');
        repair(owner);
        if (frame && owner.parentElement?.matches('aside,div,section') &&
            owner.parentElement.childElementCount===2 &&
            owner.previousElementSibling?.matches('p,span,small') &&
            unitBadge.test(owner.previousElementSibling.textContent.trim()) &&
            !owner.previousElementSibling.querySelector(interactive)) hide(owner.parentElement,'placement');
        break;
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
      if (tag==='article' || tag==='dialog' || tag==='amp-ad' || tag==='shreddit-ad-post' || tag==='iframe' ||
          cfg.sponsored && (tag==='small' || el.className==='ad-label' || el.className==='advertisement-label') ||
          cfg.compatibility && (el.parentElement===document.body || el.hasAttribute('style') && el.style.position==='fixed' ||
            el.shadowRoot || heading(el) || candidates.has(el)) ||
          tag==='img' && el.loading==='lazy' || hidden.has(el) || logos.has(el)) return true;
      if (!el.hasAttributes()) return false;
      const cls=el.className, id=el.id;
      if (panels && named(el) || dynamicName.test(cls) || dynamicName.test(id) || adName.test(cls) || adName.test(id) ||
          (cfg.layout || cfg.sponsored) && possibleUnit(el)) return true;
      if (el.attributes.length<=(cls ? 1 : 0)+(id ? 1 : 0)) return false;
      return el.getAttributeNames().some(k=>attributeName.test(k) || adAttr.test(k));
    }
    function review(el) {
      if (!el.isConnected || protectedPage() || el.closest('[data-zap-reader]')) return;
      const previous=hidden.get(el)?.kind;
      if (cfg.compatibility && heading(el)) nearWall(el);
      if (previous==='layout' || previous==='sponsored' && !el.matches(promotions)) restore(el);
      if (cfg.sponsored && el.matches(promotions)) sponsor(el);
      if ((cfg.sponsored || cfg.layout) && (previous==='spacer' || previous==='partner' || logos.has(el) ||
          !hidden.has(el) && possibleUnit(el))) inspectUnit(el,previous);
      if (cfg.sponsored && (el.localName==='iframe' || previous==='placement' || el.matches(adUnits) || badge(el))) placement(el);
      if (cfg.layout && el.matches(slots)) repair(el);
      if (panels && (named(el) || el.matches(prompts) || previous==='compatibility' || portal(el))) popup(el);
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
    const queue=new Set(),single=new Set();
    let frame, walker;
    function scan() {
      frame=0;
      if (document.hidden) return;
      const until=performance.now()+3;
      let visited=0;
      while (walker || queue.size || single.size) {
        let node;
        if (single.size) {
          node=single.values().next().value;
          single.delete(node);
          if (!node.isConnected || queue.has(node)) continue;
        } else if (walker) {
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
      if (!frame && (walker || queue.size || single.size) && !document.hidden) frame=requestAnimationFrame(scan);
    }
    function add(el,deep=false) {
      if (!(el instanceof HTMLElement) || queue.has(document) || queue.has(el)) return;
      if (queue.size+single.size>=1024) {queue.clear();single.clear();queue.add(document);return;}
      // A class, visibility or label change on a container does not make
      // thousands of old descendants new. Traverse only newly added trees.
      if (!queue.has(el.parentElement)) (deep?queue:single).add(el);
    }
    const observer=new MutationObserver(records=>{
      for (const rec of records) {
        const el=rec.target;
        if (hidden.get(el)?.kind==='logo') add(el.parentElement?.closest('[class*="sponsor" i],[id*="sponsor" i]'));
        if (rec.type==='attributes') {
          if (potential(el)) add(el);
        } else {
          if (el instanceof HTMLElement && el!==document.body && el!==document.documentElement) {
            if (hidden.has(el) || candidates.has(el) || el.matches(wallUI+',.modal,.popup,'+feed) ||
                cfg.sponsored && el.matches(adUnits) || (cfg.layout || cfg.sponsored) && possibleUnit(el)) add(el);
            else if (el.localName==='span' || el.localName==='strong' || el.localName==='button') {
              const card=el.closest(feed+','+modal+',.modal,.popup');
              if (card) add(card);
            }
            if (cfg.compatibility || cfg.sponsored || cfg.layout) {
              let p=el.parentElement;
              for (let i=0;i<5 && p && p!==document.body;i++,p=p.parentElement)
                if (candidates.has(p) || hidden.has(p)) {add(p);break;}
            }
          }
          for (const child of rec.addedNodes) {
            if (child.nodeType!==1) continue;
            if (child.firstElementChild || potential(child)) add(child,true);
          }
        }
        if (queue.has(document)) break;
      }
      schedule();
    });
    function init() {
      observer.observe(document,{subtree:true,childList:true,attributes:true,
        attributeFilter:['class','id','open','role','aria-modal','hidden','data-sponsored','data-promoted','aria-label','title','alt','data-advertisement','data-ad-type','data-text-ad','data-freestar-ad','data-ad-position']});
      queue.add(document);
      schedule();
    }
    if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',init,{once:true});
    else init();
    document.addEventListener('visibilitychange',schedule);
    if (cfg.sponsored) document.addEventListener('load',event=>{
      const e=event.target;
      if (!(e instanceof HTMLImageElement || e instanceof HTMLIFrameElement)) return;
      if (possibleUnit(e) || e.localName==='iframe' && adFrame(e)) add(e);
      for (let p=e.parentElement,n=0;p && p!==document.body && n<4;n++,p=p.parentElement)
        if (possibleUnit(p)) add(p);
      schedule();
    },true);
    function reveal(ev) {
      if (ev.target instanceof HTMLElement && (named(ev.target) || ev.target.matches(prompts) || portal(ev.target))) {
        add(ev.target);
        schedule();
      }
    }
    for (const event of ['transitionstart','animationstart','transitionend','animationend'])
      document.addEventListener(event,reveal,true);
  }
  globalThis.ZapWeb=Object.freeze({defaults,start,networkRules,cleanURL});
})();
