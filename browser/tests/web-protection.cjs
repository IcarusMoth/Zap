// Real unpacked MV3 extension and DNR matcher. No public sites or accounts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');
const modulePath = path.join(__dirname,'../src/web-protection.js');
require(modulePath);
const web = globalThis.ZapWeb;
assert.ok(Object.isFrozen(web.defaults) && web.defaults.gpc && web.defaults.cookies);
const allOff = Object.fromEntries(Object.keys(web.defaults).map(k=>[k,false]));
assert.deepEqual(web.networkRules(allOff),[]);
assert.ok(web.networkRules({fingerprinting:true}).length<64);
const clean = (url,from='https://publisher.test')=>web.cleanURL(url,from);
assert.equal(clean('https://other.test/story?a=1%202&utm_source=advert&gclid=a&b=3+4#read'),
  'https://other.test/story?a=1%202&b=3+4#read');
assert.equal(clean('https://other.test/story?fbclid=x&mc_eid=3'), 'https://other.test/story');
assert.equal(clean('https://other.test/story?%75Tm_source=x&x=1&x=2'), 'https://other.test/story?x=1&x=2');
const google='https://www.google.com', facebook='https://l.facebook.com';
const url=google+'/url?q='+encodeURIComponent('https://news.test/post?utm_source=test&key2=test');
assert.equal(clean(url,google),'https://news.test/post?key2=test');
assert.equal(clean(url),null);
assert.equal(clean(facebook+'/l.php?u='+encodeURIComponent('https://news.test/post?mc_cid=x'),'https://www.facebook.com'),'https://news.test/post');
for (const target of ['javascript:alert(1)','http://insecure.test', 'https://localhost','https://[::1]',
    'https://127.0.0.1/admin','https://user:pass@other.test/a','https://login.test','https://other.test/checkout',
    'https://other.test/invite?code=foo','https://token.example.com/reset','https://other.test/user?token=x']) {
  assert.equal(clean(google+'/url?q='+encodeURIComponent(target),google),null,target);
}
for (const target of ['https://shop.test/?state=x&utm_campaign=go','https://user:pass@example.test/?gclid=x',
    'https://example.test/checkout?fbclid=x','https://cdn.test/a?x-amz-signature=x&gclid=x',
    'https://api.test/a?SIG=x&fbclid=x','https://api.test/a?gclid=x&%bogus=x','javascript:alert(1)?fbclid=x',
    'https://auth.example.test/?gclid=x','https://example.test/?ref=a#part','https://example.test/?utm=x',
    'https://example.test/#/billing?utm_content=x']) assert.equal(clean(target),null,target);
console.log('PASS link cleanup, preserved query bytes, trusted redirect scope and sensitive destinations');

const root=fs.mkdtempSync(path.join(os.tmpdir(),'zap-web-'));
const server=http.createServer((req,res)=>{
  if(req.url==='/silent.wav'){
    // Eight seconds of silence, with no external media or audio device.
    const data=Buffer.alloc(64044,128);
    data.write('RIFF',0); data.writeUInt32LE(data.length-8,4); data.write('WAVEfmt ',8);
    data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(1,22);
    data.writeUInt32LE(8000,24); data.writeUInt32LE(8000,28);
    data.writeUInt16LE(1,32); data.writeUInt16LE(8,34);
    data.write('data',36); data.writeUInt32LE(data.length-44,40);
    res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':data.length});
    res.end(data);
    return;
  }
  if(req.url==='/broken.mp4'){
    res.writeHead(404,{'Content-Type':'text/plain','Cache-Control':'no-store'});
    res.end('Media missing');
    return;
  }
  const gpc = req.headers['sec-gpc']==='1';
  res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end('<!doctype html><html data-gpc="'+gpc+'"><head><style>section[role=dialog],.modal,.popup,.sticky-video {position:fixed;inset:10px;background:white} .ad-slot {display:none} .ad-spacer{min-height:150px} .modal-backdrop {position:fixed;inset:0;background:black} video{width:420px;height:280px}</style></head>'+
    '<body><main><article><h1>Local fixture</h1><p>Editorial content</p></article></main>'+
    '<a id="tracked" ping="/ping" href="https://news.test/story?utm_medium=feed&amp;keep=3">Article</a>'+
    '<a id="payment" href="https://shop.test/payment?utm_source=mail">Pay</a>'+
    '<button id="play">Play</button><button id="explicit">Newsletter settings</button>'+
    (req.url.endsWith('/autoplay') ? '<audio id="audio" muted autoplay src="/silent.wav"></audio>' : '')+
    '<script>window.actions=[];document.addEventListener("click",e=>{if(e.target.localName==="a")e.preventDefault();if(e.target.matches("[data-action]")){actions.push(e.target.id);if(e.target.id==="reject")e.target.parentElement.remove();}});</script>'+
    '</body></html>');
});
const consent='<section class="cookie-consent" role="dialog"><h2>We use cookies</h2><button data-action id="accept">Accept all</button><button data-action id="reject">Reject all</button></section>';
const blockers='<section class="adblock-modal" role="dialog"><h2>Ad blocker detected</h2><p>Turn off your ad blocker.</p><button data-action id="allow">Allow ads</button></section>';
const email='<section class="newsletter-modal" role="dialog"><h2>Subscribe to our newsletter</h2><form><input type=email><button data-action>Subscribe</button></form></section>';
const sponsored='<div role="feed"><article id="paid"><span>Sponsored</span><p>Offer today</p></article><article id="normal"><h2>Sponsored posts in the news</h2></article><article id="story"><p>Sponsored</p></article></div>';
(async()=>{
  let context;
  try {
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).on('error',reject));
    const origin='http://127.0.0.1:'+server.address().port;
    const ext=path.join(root,'ext');
    fs.mkdirSync(ext);
    fs.copyFileSync(modulePath,path.join(ext,'web-protection.js'));
    fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify({
      name:'Zap web test',version:'1',manifest_version:3,
      background:{service_worker:'worker.js'},
      permissions:['declarativeNetRequest','declarativeNetRequestFeedback'],
      host_permissions:['<all_urls>'],
      content_scripts:[{matches:['http://127.0.0.1/*'],run_at:'document_start',js:['web-protection.js','test.js']}]
    }));
    fs.writeFileSync(path.join(ext,'worker.js'),"importScripts('web-protection.js');");
    fs.writeFileSync(path.join(ext,'test.js'),
      'const settings=location.pathname.startsWith("/off")?'+JSON.stringify(allOff)+
      ':location.pathname==="/custom"?{newsletters:false,floating:false,banners:false,prompts:false,social:false}:{autoplay:true};'+
      'ZapWeb.start({...settings,onAction:kind=>document.documentElement.dataset[kind]="hit",'+
      'onBreakage:async msg=>{document.documentElement.dataset.error=JSON.stringify(msg);'+
      'await new Promise(resolve=>setTimeout(resolve,0));return {ok:location.pathname==="/errors"};}});ZapWeb.start();');
    context=await chromium.launchPersistentContext(path.join(root,'profile'),{channel:'chromium',headless:true,
      env:{...process.env, HOME:root},args:['--disable-extensions-except='+ext,'--load-extension='+ext,
        '--disable-background-networking','--disable-sync','--autoplay-policy=no-user-gesture-required',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:20000});
    async function replace(options) {
      await worker.evaluate(async cfg=>{
        const dnr=chrome.declarativeNetRequest;
        await dnr.updateDynamicRules({removeRuleIds:(await dnr.getDynamicRules()).map(r=>r.id),
          addRules:ZapWeb.networkRules(cfg).map((r,i)=>({...r,id:i+1}))});
      },options);
    }
    await replace({});
    async function blocks(url,type,initiator='https://publisher.test') {
      return worker.evaluate(async req=>{
        const dnr=chrome.declarativeNetRequest;
        const [{matchedRules},rules]=await Promise.all([dnr.testMatchOutcome(req),dnr.getDynamicRules()]);
        return matchedRules.some(r=>rules.find(x=>x.id===r.ruleId)?.action.type==='block');
      },{url,type,initiator});
    }
    assert.ok(await blocks('https://tracker.test/sales/open-pixel.gif?id=1','image'));
    assert.ok(await blocks('https://www.facebook.com/tr/?id=1','image'));
    assert.ok(!(await blocks('https://tracker.test/sales/open-pixel.gif','image','https://tracker.test')));
    assert.ok(!(await blocks('https://tracker.test/sales/open-pixel.gif','main_frame')));
    assert.ok(!(await blocks('https://tracker.test/sales/banner.png','image')));
    assert.ok(!(await blocks('https://tracker.test/sales/banner.png?ref=/open-pixel.gif','image')));
    const script='https://openfpcdn.io/fingerprintjs/v4';
    assert.ok(!(await blocks(script,'script')));
    await replace({fingerprinting:true});
    assert.ok(await blocks(script,'script'));
    assert.ok(!(await blocks(script,'script','https://openfpcdn.io')));
    assert.ok(!(await blocks(script,'main_frame')));
    const page=await context.newPage();
    page.setDefaultTimeout(3000);
    await page.goto(origin+'/read');
    assert.equal(await page.locator('html').getAttribute('data-gpc'),'true');
    await replace(allOff);
    await page.goto(origin+'/read');
    assert.equal(await page.locator('html').getAttribute('data-gpc'),'false');
    console.log('PASS compiled pixel and opt-in fingerprint rules, GPC delivery and opt-out');
    const insert=html=>page.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),html);
    const state=async (selector,visible)=>{
      await page.locator(selector).first().waitFor({state:visible?'visible':'hidden'});
    };
    const settled=()=>page.waitForTimeout(100);
    const actions=()=>page.evaluate(()=>window.actions);
    await page.click('#tracked');
    assert.equal(await page.getAttribute('#tracked','href'),'https://news.test/story?keep=3');
    assert.equal(await page.getAttribute('#tracked','ping'),null);
    await page.click('#payment');
    assert.ok((await page.getAttribute('#payment','href')).includes('utm_source'));
    await insert(consent);
    await state('#reject',false);
    assert.deepEqual(await actions(),['reject']);
    await insert('<div class="modal-backdrop"></div>'+blockers);
    await state('.adblock-modal',false);
    await state('.modal-backdrop',false);
    assert.deepEqual(await actions(),['reject']);
    await page.evaluate(()=>document.body.style.overflow='hidden');
    await insert(email);
    await state('.newsletter-modal',false);
    assert.equal(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'auto');
    await page.evaluate(()=> {
      const d=document.createElement('dialog');
      d.id='native';
      d.innerHTML='<h2>Turn off your ad blocker</h2><button id="deactivate" data-action>Disable</button>';
      document.body.append(d);
      d.showModal();
    });
    await state('#native',false);
    assert.equal(await page.locator('#native').evaluate(el=>el.open),false);
    assert.deepEqual(await actions(),['reject']);
    for(const [message,id] of [['Enable push notifications','notice'],['Open in the app','install'],
        ['Share this to continue','social'],['Spin to win','promo'],['Offer ends in 10 minutes','timer']]) {
      await insert('<section class="popup" id="'+id+'">'+message+'</section>');
      await state('#'+id,false);
    }
    await page.goto(origin+'/media');
    await insert('<div class="sticky-video"><video muted></video></div>');
    await state('.sticky-video',false);
    await insert(sponsored+'<div class="search-result" id="search"><span aria-label="Promoted"></span><a href="/ads">Ad</a></div>'+
      '<div id="native" data-ad-type="native">Sponsored offer</div>'+
      '<div class="ad-spacer" id="collapse"><span>Advertisement</span><div class="ad-slot"></div></div>'+
      '<div class="ad-spacer" id="keep"><strong>Editorial text</strong><div class="ad-slot"></div></div>');
    for(const s of ['#paid','#search','#native','#collapse']) await state(s,false);
    for(const s of ['#normal','#story','#keep','main article']) await state(s,true);
    await page.evaluate(()=>{
      document.querySelector('#paid').innerHTML='<p>New editorial post</p>';
      document.querySelector('#collapse').insertAdjacentHTML('beforeend','<a href="/news">Read more</a>');
    });
    await state('#paid',true);
    await state('#collapse',true);
    console.log('PASS same-host sponsored cards, search ads, layout repair, URL cleanup, cookie decisions and popup controls');
    for (const item of [
      '<section role="dialog" class="newsletter"><h2>Sign in</h2><input type=password></section>',
      '<section role="dialog" class="newsletter"><h2>Payment</h2><input autocomplete=cc-number></section>',
      '<section role="dialog"><h2>Cookie preferences</h2><button data-action>Accept all</button></section>',
      '<section role="dialog"><h2>We use cookies</h2><form><button data-action>Reject all</button></form></section>',
      '<section role="dialog"><h2>We use cookies</h2><button aria-label="Accept all" data-action>Reject all</button></section>',
      '<section role="dialog" class="paywall"><h2>Subscribe to read this article</h2><p>Includes the newsletter</p></section>',
      '<section role="dialog"><h2>Verify your identity</h2><p>Ad blocker detected</p></section>'
    ]) {
      await page.goto(origin+'/review');
      await insert(item);
      await settled();
      await state('[role=dialog]',true);
      assert.deepEqual(await actions(),[]);
    }
    await page.goto(origin+'/explicit');
    await page.click('#explicit');
    await insert(email);
    await settled();
    await state('.newsletter-modal',true);
    for(const mode of ['off','checkout','custom']) {
      await page.goto(origin+'/'+mode);
      await insert(email+'<section class="popup">Enable push notifications</section>');
      await settled();
      await state('.newsletter-modal',true);
      await state('.popup',true);
      if(mode!=='custom'){
        await insert(consent+sponsored+blockers);
        await settled();
        await state('#paid',true);
        await state('#reject',true);
        await state('.adblock-modal',true);
        assert.deepEqual(await actions(),[]);
      }
    }
    console.log('PASS protected flows, misleading consent labels, intentional dialogs and feature switches');
    await page.goto(origin+'/autoplay');
    await page.waitForFunction(()=>document.documentElement.dataset.autoplay==='hit');
    assert.equal(await page.locator('#audio').evaluate(el=>el.paused),true);
    await page.click('#play');
    await page.locator('#audio').evaluate(el=>el.play());
    await settled();
    assert.equal(await page.locator('#audio').evaluate(el=>el.paused),false);
    await page.goto(origin+'/off/autoplay');
    await page.waitForFunction(()=>!document.querySelector('#audio').paused);
    await page.goto(origin+'/errors');
    const addPlayer=async()=>{
      await insert('<video id="player" controls></video>');
      await page.locator('#player').evaluate(el=>el.addEventListener('loadstart',()=>el.dataset.loads=Number(el.dataset.loads||0)+1));
    };
    await addPlayer();
    const fail=()=>page.locator('#player').evaluate(el=>new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('No media error')),2000);
      el.addEventListener('error',()=>{clearTimeout(timeout);resolve(el.error?.code);},{once:true});
      el.src='https://media.test/broken.mp4?token=test';
    }));
    await fail();
    await fail();
    assert.equal(await page.getAttribute('html','data-error'),null);
    await page.click('#play');
    await fail();
    assert.equal(await page.getAttribute('html','data-error'),null);
    await fail();
    assert.deepEqual(JSON.parse(await page.getAttribute('html','data-error')),
      {reason:'player-error',host:'media.test',type:'media'});
    await page.waitForFunction(()=>document.querySelector('#player').dataset.loads==='5');
    await settled();
    assert.equal(await page.getAttribute('html','data-compatibility'),'hit');
    assert.equal(await page.getAttribute('#player','data-loads'),'5');
    await page.goto(origin+'/denied');
    await addPlayer();
    await page.click('#play');
    await fail();
    await fail();
    await settled();
    assert.ok(await page.getAttribute('html','data-error'));
    assert.equal(await page.getAttribute('html','data-compatibility'),null);
    assert.equal(await page.getAttribute('#player','data-loads'),'2');
    console.log('PASS opt-in autoplay control, manual play and private repeated media failure hints');
  } finally {
    if (context) await context.close();
    server.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
