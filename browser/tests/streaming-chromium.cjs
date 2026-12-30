// Disposable Chromium + a real native host isolated in a temporary home.
// Intercept all page traffic. Exercise Chromium's compiled matcher separately.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'), fs=require('node:fs'), os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'zap-playback-'));
const ext=path.resolve(__dirname,'../dist/chromium');
const worker=path.resolve(__dirname,'../../.build/dns/ZapDNS');
const local=path.join(root,'Library/Application Support/Zap');
const profile=path.join(root,'Browser');
const registry=path.join(profile,'NativeMessagingHosts');
const grant=path.join(local,'playback-until.txt');
const id='ifclpfiecmlbgiiedlnekcppeilhlnaj';
const pageURL='https://www.paramountplus.com/fixture';
const vod='https://pubads.g.doubleclick.net/ondemand/dash/content/42/vid/episode/streams';
const sdk='https://imasdk.googleapis.com/js/sdkloader/ima3_dai.js';
const script='https://securepubads.g.doubleclick.net/tag/js/gpt.js';
const pixel='https://ad.doubleclick.net/ddm/activity/test';
const cases=[
  [sdk,'script','playback'],[sdk+'?test=1','script','playback'],
  [sdk+'.bak','script','delivery'],[sdk,'image','delivery'],
  [vod,'xmlhttprequest','playback'],[vod+'/id/manifest.mpd','media','playback'],
  [vod+'/id/tracking','xmlhttprequest','delivery'],
  ['https://pubads.g.doubleclick.net/gampad/ads','xmlhttprequest','delivery'],
  [script,'script','playback'],[pixel,'image','playback'],[pixel,'xmlhttprequest','delivery']
];
(async()=>{
  let context;
  try {
    fs.mkdirSync(local,{recursive:true,mode:0o700});
    fs.mkdirSync(registry,{recursive:true});
    const launcher=path.join(root,'host');
    fs.writeFileSync(launcher,'#!/bin/sh\nexport HOME='+JSON.stringify(root)+'\nexec '+JSON.stringify(worker)+' "$@"\n',{mode:0o700});
    fs.writeFileSync(path.join(registry,'com.zap.desktop.json'),JSON.stringify({
      name:'com.zap.desktop',description:'Test only',type:'stdio',path:launcher,
      allowed_origins:['chrome-extension://'+id+'/']}));
    context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
      env:{...process.env,HOME:root},args:['--disable-extensions-except='+ext,'--load-extension='+ext,
        '--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
    const w=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:10000});
    assert.equal(new URL(w.url()).hostname,id);
    await w.evaluate(async()=>{await edits;await updatePlayerScripts();});
    await context.route('**/*',route=>route.request().isNavigationRequest()
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><script>window.hasAdBlocker=true; window.detected=window.hasAdBlocker;</script>'})
      : route.abort());
    for (const host of ['www.paramountplus.com','cbs.com','publisher.test','paramountplus.com.test']) {
      const matches=await w.evaluate(async ([host,cases])=>Promise.all(cases.map(async ([url,type])=>{
        const result=await chrome.declarativeNetRequest.testMatchOutcome({url,type,initiator:'https://'+host});
        return result.matchedRules.map(r=>r.rulesetId);
      })),[host,cases]);
      for (const [i,ids] of matches.entries()) {
        const expected=host.endsWith('.test')?'delivery':cases[i][2];
        assert.ok(ids.includes(expected),[host,cases[i][0],expected,ids].join(' '));
        if (host.endsWith('.test')) assert.ok(!ids.includes('playback'));
      }
    }
    console.log('PASS Chromium compiled script, manifest, tracker, stand-in and unrelated-site rules');
    const page=await context.newPage();
    await page.goto('https://paramountplus.com.test/fixture');
    assert.equal(await page.evaluate(()=>window.detected),true);
    await page.goto(pageURL);
    assert.equal(await page.evaluate(()=>window.detected),false);
    assert.equal(await page.evaluate(()=>{window.hasAdBlocker='other';return window.hasAdBlocker;}),'other');
    await page.waitForTimeout(300);
    assert.ok(!fs.existsSync(grant));
    fs.writeFileSync(path.join(local,'playback-enabled.txt'),'1');
    await w.evaluate(()=>setPause('www.paramountplus.com',true));
    await page.reload();
    assert.equal(await page.evaluate(()=>window.detected),true);
    await page.waitForTimeout(300);
    assert.ok(!fs.existsSync(grant));
    await w.evaluate(()=>setPause('www.paramountplus.com',false));
    await page.reload();
    assert.equal(await page.evaluate(()=>window.detected),false);
    for(let n=0;n<50 && !fs.existsSync(grant);n++) await page.waitForTimeout(100);
    assert.ok(fs.existsSync(grant),'Playback did not reach the temporary native host');
    const value=fs.readFileSync(grant,'ascii');
    assert.match(value,/^[0-9]{10}$/);
    const ttl=Number(value)-Math.floor(Date.now()/1000);
    assert.ok(ttl>90 && ttl<=100);
    assert.ok(!fs.existsSync(path.join(local,'exceptions.txt')));
    console.log('PASS Chromium opt-in, pause, early script and native DNS expiry without a global exception');
  } finally {
    if(context) await context.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
