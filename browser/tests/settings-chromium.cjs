// End-to-end toolbar document, content scripts, worker, DNR and picker. Open
// the real popup URL in an inactive tab so tabs.query sees the test page just
// as it would with the native toolbar open. Only the desktop bridge is offline.
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const http=require('node:http');
const {chromium}=require('playwright');
const pkg=path.resolve(__dirname,'../dist/chromium');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'zap-settings-'));
const ext=path.join(root,'extension');
const server=http.createServer((req,res)=>{
  res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end('<!doctype html><html data-gpc="'+(req.headers['sec-gpc']==='1')+'"><head>'+
    '<style>aside,section{padding:10px;margin:10px;width:200px}</style></head>'+
    '<body><main><h1>Local fixture</h1><section id="notice">One notice</section>'+
    '<aside class="tile" id="alpha">First offer</aside><aside class="tile" id="beta">Second offer</aside>'+
    '<aside id="keep">Keep</aside><aside class="sponsored-post" id="paid">Sponsored</aside>'+
    '<form><div class="tile-input" id="inside">Form</div></form>'+
    '<img id="box" width="100" height="40" alt="Box" src="https://ads.fixture.test/ad.png?private=unsaved">'+
    '</main></body></html>');
});
(async()=>{
  let context;
  try {
    // Do not register the production extension ID or grant native messaging.
    // Run the shipped scripts unchanged behind a rejected native host mock.
    fs.cpSync(pkg,ext,{recursive:true,filter:file=>path.basename(file)!=='_metadata'});
    const config=path.join(ext,'manifest.json'),manifest=JSON.parse(fs.readFileSync(config));
    delete manifest.key;
    manifest.permissions=manifest.permissions.filter(p=>p!=='nativeMessaging');
    fs.writeFileSync(path.join(ext,'offline.js'),
      'for(const api of new Set([globalThis.browser,globalThis.chrome])) if(api) '+
      'api.runtime.sendNativeMessage=async()=>{throw Error("Offline test");};\n'+
      'importScripts('+JSON.stringify(manifest.background.service_worker)+');');
    manifest.background.service_worker='offline.js';
    fs.writeFileSync(config,JSON.stringify(manifest));
    await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).on('error',reject));
    const url='http://publisher.test:'+server.address().port+'/story';
    context=await chromium.launchPersistentContext(path.join(root,'profile'),{
      channel:'chromium',headless:true,env:{...process.env,HOME:root},
      args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-sync',
        '--no-proxy-server','--disable-background-networking',
        '--host-resolver-rules=MAP publisher.test 127.0.0.1, MAP * ~NOTFOUND']
    });
    context.setDefaultTimeout(5000);
    const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:15000});
    const popupURL=new URL(manifest.action.default_popup,worker.url()).href;
    const page=await context.newPage();
    const errors=[];
    context.on('weberror',event=>errors.push(event.error().message));
    async function until(check) {
      for(let i=0;i<100;i++){
        if(await check()) return;
        await new Promise(r=>setTimeout(r,40));
      }
      throw Error('Condition not reached: '+check+' '+JSON.stringify(errors));
    }
    const stored=key=>worker.evaluate(async key=>(await chrome.storage.local.get(key))[key],key);
    const selectors=()=>stored('hidden:publisher.test');
    const state=(selector,visible=true)=>page.locator(selector).waitFor({state:visible?'visible':'hidden'});
    const gpc=async value=>assert.equal(await page.getAttribute('html','data-gpc'),String(value));
    await until(async()=>!!(await stored('networkState'))?.count);
    await page.goto(url);
    await state('#paid',false);
    await gpc(true);
    async function toolbar() {
      await page.bringToFront();
      const [popup]=await Promise.all([context.waitForEvent('page'),
        worker.evaluate(async url=>{await chrome.tabs.create({active:false,url});},popupURL)]);
      await popup.waitForURL(popupURL);
      await popup.locator('#panel').waitFor();
      assert.equal(await popup.textContent('#site'),'publisher.test');
      await popup.getByText('Activity and diagnostics',{exact:true}).waitFor();
      await popup.bringToFront();
      await popup.setViewportSize({width:340,height:540});
      const open=name=>popup.locator('summary').getByText(name,{exact:true}).click();
      return {popup,open};
    }
    async function toggle(popup,name,initial,change=true){
      const control=popup.getByRole('switch',{name,exact:true});
      assert.equal(await control.getAttribute('aria-checked'),String(initial),name);
      if(!change) return;
      await control.click();
      await until(async()=>await control.getAttribute('aria-checked')===String(!initial) && await control.isEnabled());
    }
    const privacy='Global Privacy Control',sponsored='Sponsored posts and results';
    {
      const {popup,open}=await toolbar();
      assert.equal(await popup.innerText('#toggle'),'Pause on this site');
      await open('Activity and diagnostics');
      assert.match(await popup.innerText('#controls'),/sponsored · 1/i);
      assert.match(await popup.innerText('#controls'),/Privacy rules installed · [1-9]/);
      await open('Privacy');
      await toggle(popup,'Reject optional cookies',true,false);
      await toggle(popup,'Fingerprinting scripts',false,false);
      await toggle(popup,privacy,true);
      await open('Page cleanup');
      await toggle(popup,sponsored,true);
      await open('Playback');
      await toggle(popup,'Stop autoplay',false);
      assert.equal((await stored('zapOptions')).autoplay,true);
      await popup.close();
    }
    await page.reload();
    await gpc(false);
    await state('#paid');
    {
      const {popup,open}=await toolbar();
      await open('Privacy');
      await toggle(popup,privacy,false);
      await open('Page cleanup');
      await toggle(popup,sponsored,false);
      await open('Playback');
      await toggle(popup,'Stop autoplay',true);
      await popup.close();
    }
    await page.reload();
    await state('#paid',false);
    await gpc(true);
    console.log('PASS packaged popup, diagnostics, privacy, playback, cleanup, stored settings and GPC on the wire');

    const cursor=()=>page.locator('#notice').evaluate(el=>getComputedStyle(el).cursor);
    async function arm(name) {
      const {popup,open}=await toolbar();
      await open('Pick an element');
      await popup.getByRole('button',{name,exact:true}).click();
      await until(async()=>await cursor()==='crosshair');
      if(!popup.isClosed()) await popup.close();
      await page.bringToFront();
    }
    await arm('Until reload');
    await page.keyboard.press('Escape');
    assert.notEqual(await cursor(),'crosshair');
    await state('#notice');
    await arm('Until reload');
    await page.click('#notice');
    await state('#notice',false);
    await state('#keep');
    assert.equal(await selectors(),undefined);
    await page.reload();
    await state('#paid',false);
    await state('#notice');
    console.log('PASS trusted popup arming, Escape, temporary hide and restoration on reload');
    async function choose(selector,accept,expected) {
      const prompt=page.waitForEvent('dialog');
      const click=page.click(selector);
      const dialog=await prompt;
      const message=dialog.message();
      if(accept) await dialog.accept(); else await dialog.dismiss();
      await click;
      assert.match(message,expected);
    }
    await arm('Similar');
    await choose('#alpha',false,/Hide 2 matching items on publisher\.test\?\naside\.tile/);
    await state('#alpha');
    await state('#beta');
    assert.equal(await selectors(),undefined);
    await arm('Similar');
    await choose('#alpha',true,/Hide 2 matching items on publisher\.test\?\naside\.tile/);
    await state('#alpha',false);
    await state('#beta',false);
    await state('#keep');
    assert.deepEqual(await selectors(),['aside.tile']);
    await page.reload();
    await state('#alpha',false);
    await state('#beta',false);
    await state('#keep');
    {
      const {popup}=await toolbar();
      await popup.getByRole('button',{name:'Remove aside.tile'}).click();
      await until(async()=>!(await selectors())?.length);
      await popup.close();
    }
    await page.reload();
    await state('#paid',false);
    await state('#alpha');
    await state('#beta');
    await arm('Always');
    await choose('#inside',false,/outside forms/);
    await state('#inside');
    assert.deepEqual((await selectors()) || [],[]);
    console.log('PASS similar preview, cancel, confirmation, site persistence, removal and protected controls');
    await arm('Always');
    await choose('#alpha',true,/Hide 1 matching item on publisher\.test\?\naside#alpha/);
    await state('#alpha',false);
    await state('#beta');
    assert.deepEqual(await selectors(),['aside#alpha']);
    await page.reload();
    await state('#alpha',false);
    await arm('Ad source');
    await choose('#box',true,/^Block these ad sources on publisher\.test\?\nads\.fixture\.test$/);
    const source=()=>worker.evaluate(async()=> (await chrome.declarativeNetRequest.getDynamicRules())
      .find(r=>r.condition.urlFilter?.includes('ads.fixture.test')));
    await until(source);
    assert.deepEqual((await source()).condition,{
      initiatorDomains:['publisher.test'],resourceTypes:['image'],urlFilter:'|https://ads.fixture.test^'
    });
    assert.deepEqual(await selectors(),['aside#alpha']);
    {
      const {popup}=await toolbar();
      await popup.getByRole('button',{name:/^Disable Image · https:\/\/ads.fixture.test/}).click();
      await until(async()=>!(await source()));
      await popup.locator('#toggle').click();
      await popup.getByText('Resume on this site').waitFor();
      await popup.close();
    }
    await page.reload();
    await state('#paid');
    await state('#alpha');
    {
      const {popup}=await toolbar();
      assert.equal(await popup.getByText('Pick an element').count(),0);
      await popup.locator('#toggle').click();
      await popup.getByText('Pause on this site').waitFor();
      await popup.close();
    }
    await page.reload();
    await state('#paid',false);
    await state('#alpha',false);
    await state('#beta');
    assert.deepEqual(errors,[]);
    console.log('PASS single-item and provider picks, redacted source rule, per-site pause and resume');
  } finally {
    if(context) await context.close();
    server.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
