'use strict';
// All page loads and extension calls in this harness use local test doubles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const dir = path.resolve(process.argv[2]);
const manifest = require(path.join(dir, 'manifest.json'));
const script = name => fs.readFileSync(path.join(dir,name),'utf8');
async function background() {
  const current = {}, messages = [], changes = [], calls = [];
  let rules = [], feeds = 0, allowed = true;
  const event = {addListener(){}};
  const store = {
    get: async () => structuredClone(current),
    set: async data => {
      Object.assign(current,data);
      changes.forEach(fn => fn(data,'local'));
    },
    remove: async keys => keys.forEach(k=>delete current[k])
  };
  globalThis.browser = {
    storage:{local:store,onChanged:{addListener:fn=>changes.push(fn)}},
    declarativeNetRequest:{
      getDynamicRules:async()=>rules,
      updateDynamicRules:async({removeRuleIds,addRules})=>{
        rules=rules.filter(r=>!removeRuleIds.includes(r.id)).concat(addRules);
      }
    },
    runtime:{id:'zap',getManifest:()=>manifest,getURL:p=>'extension://zap/'+p,
      onInstalled:event,onStartup:event,onMessage:{addListener:fn=>messages.push(fn)},
      async sendNativeMessage(id,data) {
        assert.equal(id,'zap.web');
        assert.deepEqual(data,{v:1,webOnly:true});
        feeds++;
        return {ok:true,web:{version:String(Math.floor(Date.now()/1000)),hosts:['bad.test.org'],markers:['sample-label']}};
      }
    },
    permissions:{contains:async()=>allowed},
    alarms:{get:async()=>null,create(){},onAlarm:event}
  };
  globalThis.fetch=async url=>{calls.push(url);return new Response('[]');};
  for (const name of manifest.background.scripts) require(path.join(dir,name));
  const send=(m,sender={})=>new Promise(resolve=>{
    if(!messages.some(fn=>fn(m,{id:'zap',url:'extension://zap/sponsor.html',...sender},resolve))) resolve(null);
  });
  const status=()=>send({kind:'sponsorStatus'});
  assert.equal((await status()).mode,'off');
  await new Promise(r=>setImmediate(r));
  assert.equal(feeds,1);
  assert(rules.some(r=>r.condition.requestDomains?.includes('bad.test.org')));
  assert(rules.some(r=>r.action.requestHeaders?.[0].header==='Sec-GPC'));
  assert((await send({kind:'preference',key:'gpc',value:false})).ok);
  assert(!rules.some(r=>r.action.requestHeaders));
  assert.equal(await send({kind:'preference',key:'gpc',value:true},{url:'https://wrong.test'}),null);
  assert.equal(feeds,1);
  const lookup=(incognito=false)=>send({kind:'sponsorSegments',mode:'both',id:'zap-test-00'},
    {url:'https://m.youtube.com/watch?v=zap-test-00',tab:{incognito}});
  await store.set({mobileSkips:{paid:true,creator:true}});
  assert.deepEqual(await status(),{desktop:'both',mode:'off',permission:''});
  await lookup();assert.equal(calls.length,0);
  await store.set({mobileSkips:{paid:true,creator:true,community:true}});
  allowed=false;
  await lookup();assert.equal(calls.length,0);
  allowed=true;
  await lookup(true);assert.equal(calls.length,0);
  await lookup();assert.equal(calls.length,1);
  assert.match(calls[0],/\/skipSegments\/[a-f0-9]{4}\?category=sponsor&category=selfpromo&/);
  assert(!calls[0].includes('zap-test-00'));
  await store.set({mobileSkips:{paid:false,creator:true,community:false}});
  assert.deepEqual(await status(),{desktop:'selfpromo',mode:'off',permission:''});
  await lookup();assert.equal(calls.length,1);
  console.log('PASS mobile worker, network rules, threat data, chapter modes, opt-in, permission revocation and private tabs');
}

async function touch() {
  const {chromium} = require('playwright');
  const runtime = await chromium.launch({channel:'chromium'});
  try {
    const page=await runtime.newPage({viewport:{width:375,height:780},hasTouch:true,isMobile:true});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(4000);
    await page.addInitScript(manifest=>{
      const state=window.state={}, messages=[];
      window.browser={
        storage:{local:{get:async()=>structuredClone(state),set:async obj=>Object.assign(state,obj),
          remove:async k=>delete state[k]},onChanged:{addListener(){}}},
        runtime:{id:'zap',getManifest:()=>manifest,getURL:k=>'extension://zap/'+k,
          onMessage:{addListener:fn=>messages.push(fn)},sendMessage:async()=>({ok:true})},
        tabs:{query:async()=>[{id:8}],sendMessage:async()=>({site:'fixture.test',rules:[]})},
        permissions:{request:async()=>true}
      };
      window.send=(data)=>new Promise(resolve=>{
        for (const fn of messages) if(fn(data,{id:'zap',url:'extension://zap/sponsor.html'},resolve))return;
        resolve(null);
      });
    },manifest);
    await page.route('https://**',r=>r.fulfill({contentType:'text/html',body:
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<style>section[role=dialog]{position:fixed;inset:10px;background:white} #pick{display:block;width:120px;height:80px}</style>'+
      '<main><article><h1>Fixture</h1><p>Local news</p></article></main>'+
      '<a id="pick" href="https://fixture.test/story?utm_source=ad&ok=1">Item</a>'+
      '<script>window.actions=[];document.addEventListener("click",e=>{e.preventDefault();actions.push(e.target.id);if(e.target.id==="reject")e.target.parentNode.remove()})</script>'}));
    await page.goto(pathToFileURL(path.join(dir,'sponsor.html')).href);
    await page.tap('#sponsors summary');
    for(const id of ['paid','creator','community']) await page.tap('#'+id);
    assert.deepEqual(await page.evaluate(()=>state.mobileSkips),{paid:true,creator:true,community:true});
    assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
    await page.tap('#articleOption');
    assert.equal(await page.evaluate(()=>state['articleOff:fixture.test']),true);
    await page.goto('https://fixture.test/');
    for(const entry of manifest.content_scripts.filter(s=>s.matches.includes('https://*/*')))
      for(const filename of entry.js)await page.addScriptTag({content:script(filename)});
    await page.waitForFunction(()=>navigator.globalPrivacyControl===true);
    const insert=html=>page.evaluate(x=>document.body.insertAdjacentHTML('beforeend',x),html);
    await insert('<section class="cookie-consent" role="dialog"><h2>We use cookies</h2><button id="accept">Accept all</button><button id="reject">Reject all</button></section>');
    await page.waitForSelector('#reject',{state:'hidden'});
    await page.evaluate(()=>document.body.style.overflow='hidden');
    await insert('<section class="adblock-modal" role="dialog"><h2>Ad blocker detected</h2><p>Turn off your ad blocker.</p><button id="allow">Allow ads</button></section>');
    await page.waitForSelector('.adblock-modal',{state:'hidden'});
    assert.notEqual(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
    await insert('<div class="leaderboard"><iframe title="Advertisement" src=""></iframe><a href="#fallback"><img width=180 height=72 alt="Advertisement"></a></div>'+
      '<div class="leaderboard"><iframe title="Article chart" src=""></iframe></div>');
    await page.locator('.leaderboard').first().waitFor({state:'hidden'});
    assert(!await page.locator('a[href="#fallback"]').isVisible());
    assert(await page.locator('iframe[title="Article chart"]').isVisible());
    await page.evaluate(()=>{
      document.querySelector('main').inert=true;
      document.body.style.overflow='hidden';
      const portal=document.createElement('div');
      portal.style.cssText='position:fixed;inset:0;background:white';
      portal.innerHTML='<h2>It looks like you are using an ad <span>blocker</span></h2>'+
        '<p>Ads help us offer free content.</p><button id="disable">Please allow ads to continue</button>';
      document.body.append(portal);
    });
    await page.waitForSelector('#disable',{state:'hidden'});
    assert(!await page.evaluate(()=>document.querySelector('main').inert));
    assert.notEqual(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
    const arm=mode=>page.evaluate(mode=>send({kind:'armPicker',mode,site:location.hostname}),mode);
    assert((await arm('temporary')).ok);
    await page.touchscreen.tap(190,744);
    assert(await page.locator('#pick').isVisible());
    assert((await arm('item')).ok);
    const box=await page.locator('#pick').boundingBox();
    page.once('dialog',d=>d.accept());
    await page.touchscreen.tap(box.x+20,box.y+20);
    await page.waitForSelector('#pick',{state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>state['picker:fixture.test']),['a#pick']);
    assert.deepEqual(await page.evaluate(()=>actions),['reject']);
    await page.evaluate(()=>send({kind:'pickerRemove',selector:'a#pick',site:location.hostname}));
    await page.tap('#pick');
    assert.equal(await page.getAttribute('#pick','href'),'https://fixture.test/story?ok=1');
    assert.deepEqual(errors,[]);
    console.log('PASS phone viewport and taps, local popup controls, GPC, cookie rejection, fixed portal, blank ad frame with fallback and scroll, picker cancel/save/remove, clean link');
  } finally { await runtime.close(); }
}

background().then(()=>process.env.TOUCH==='1'&&touch()).catch(e=>{console.error(e);process.exitCode=1;});
