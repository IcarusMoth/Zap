// Packaged extension in a disposable Chromium profile. The only media is a
// muted, generated silent WAV. Mock the sponsor response inside the worker.
const {chromium} = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const extension = path.resolve(process.argv[2] || path.resolve(__dirname,'../dist/chromium'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'zap-sponsor-'));
const videoID = 'zap-test-00';

function silentWAV(seconds) {
  const n = 8000*seconds;
  const wav = Buffer.alloc(44+n,128);
  wav.write('RIFF',0); wav.writeUInt32LE(36+n,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24); wav.writeUInt32LE(8000,28);
  wav.writeUInt16LE(1,32); wav.writeUInt16LE(8,34);
  wav.write('data',36); wav.writeUInt32LE(n,40);
  return wav.toString('base64');
}
(async()=>{
  const workerBin=path.resolve(__dirname,'../../.build/combined/Zap.app/Contents/MacOS/ZapDNS');
  const shared=path.join(profile,'Library/Application Support/Zap');
  const bridge=path.join(profile,'NativeMessagingHosts');
  fs.mkdirSync(shared,{recursive:true});
  fs.mkdirSync(bridge,{recursive:true});
  const launch=path.join(profile,'host');
  fs.writeFileSync(launch,'#!/bin/sh\nexport HOME='+JSON.stringify(profile)+'\nexec '+JSON.stringify(workerBin)+' "$@"\n',{mode:0o700});
  fs.writeFileSync(path.join(bridge,'com.zap.desktop.json'), JSON.stringify({type:'stdio',
    name:'com.zap.desktop',path:launch,description:'Test',allowed_origins:['chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/']}));
  const select=mode=>fs.writeFileSync(path.join(shared,'sponsor-mode.txt'),mode+'\n');
  const context = await chromium.launchPersistentContext(profile,{
    channel:'chromium',headless:true,env:{...process.env,HOME:profile},
    args:['--disable-extensions-except='+extension,'--load-extension='+extension,
      '--disable-background-networking','--disable-sync']
  });
  try {
    context.setDefaultTimeout(6000);
    await context.route('**/*',route=>{
      const request = route.request();
      const url = new URL(request.url());
      if (url.protocol==='chrome-extension:') return route.continue();
      if (url.hostname==='www.youtube.com' && request.resourceType()==='document') {
        return route.fulfill({contentType:'text/html',body:
          '<!doctype html><div id="movie_player"><video class="html5-main-video" muted src="data:audio/wav;base64,'+
          silentWAV(24)+'"></video></div>'});
      }
      return route.abort();
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker',{timeout:12000});
    const popupURL = await worker.evaluate(async()=>{
      globalThis.lookups=[];
      globalThis.fetch=async (url,options)=>{
        lookups.push({url,credentials:options.credentials,referrerPolicy:options.referrerPolicy});
        return new Response(JSON.stringify([
          {videoID:'zap-test-01',segments:[{segment:[0,5],videoDuration:24,category:'sponsor',actionType:'skip'}]},
          {videoID:'zap-test-00',segments:[{segment:[2,12],videoDuration:24,category:'sponsor',actionType:'skip'}]}
        ]));
      };
      for(let i=0;i<100;i++) {
        if ((await chrome.scripting.getRegisteredContentScripts()).some(s=>s.js.includes('sponsor-player.js'))) {
          return chrome.runtime.getURL('popup.html');
        }
        await new Promise(resolve=>setTimeout(resolve,50));
      }
      throw Error('Sponsor script not registered');
    });
    const page = await context.newPage(), popup = await context.newPage();
    const errors=[];
    for (const p of [page,popup]) p.on('pageerror',e=>errors.push(e.message));
    await popup.goto(popupURL);
    assert.deepEqual(errors,[]);
    const status = async (name,value)=>popup.waitForFunction(([name,value])=>
      document.getElementById(name)?.textContent.endsWith(value),[name,value]);
    await status('paidStatus','Off');
    assert.equal(await popup.locator('#sponsors input').count(),0);
    await page.goto('https://www.youtube.com/watch?v='+videoID);
    await page.bringToFront();
    const playFrom = async seconds=>page.evaluate(async sec=>{
      const video=document.querySelector('video');
      video.muted=true;
      video.currentTime=sec;
      await video.play();
    },seconds);
    await playFrom(3);
    await page.waitForFunction(()=>document.querySelector('video').currentTime>3.4);
    assert.equal(await worker.evaluate(()=>lookups.length),0);
    await popup.bringToFront();
    select('on');
    await popup.reload();
    await status('paidStatus','On');
    await status('creatorStatus','Off');
    await page.bringToFront();
    await page.waitForFunction(()=>document.querySelector('video').currentTime>=12,null,{timeout:3500});
    const calls = await worker.evaluate(()=>lookups);
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'https://sponsor.ajay.app/api/skipSegments/5882?category=sponsor&category=intro&category=outro&category=preview&category=interaction&actionType=skip&trimUUIDs=true');
    assert.equal(calls[0].credentials,'omit');
    assert.equal(calls[0].referrerPolicy,'no-referrer');
    await page.locator('[data-zap-undo-skip]').click();
    await page.waitForFunction(()=>document.querySelector('video').currentTime<10);
    assert.equal(await page.locator('[data-zap-undo-skip]').count(),0);
    await popup.bringToFront();
    await popup.reload();
    await status('paidStatus','On');
    select('off');
    await popup.reload();
    await status('paidStatus','Off');
    await page.bringToFront();
    await page.reload();
    await playFrom(3);
    await page.waitForFunction(()=>document.querySelector('video').currentTime>3.4);
    assert((await page.evaluate(()=>document.querySelector('video').currentTime))<12);
    assert.equal(await worker.evaluate(()=>lookups.length),1);
    // Inject actual structured metadata into the MAIN world. The isolated
    // chapter reader must skip without a matching sponsor service response.
    await page.evaluate(()=>{
      const chapters=[[0,'Intro'],[2,'Our merch'],[7,'Demonstration'],[12,'Sponsor: Sample'],[17,'Finale']]
        .map(([start,title])=>({chapterRenderer:{timeRangeStartMillis:start*1000,title:{simpleText:title}}}));
      window.ytInitialData={currentVideoEndpoint:{watchEndpoint:{videoId:'zap-test-00'}},
        playerOverlays:{playerOverlayRenderer:{playerBar:{multiMarkersPlayerBarRenderer:{
          markersMap:[{key:'DESCRIPTION_CHAPTERS',value:{chapters}}]}}}}};
      document.querySelector('video').pause();
    });
    await worker.evaluate(()=>{globalThis.fetch=async()=>new Response('[]');});
    select('selfpromo');
    await popup.reload();
    await status('creatorStatus','On');
    await status('paidStatus','Off');
    await page.bringToFront();
    await playFrom(3);
    await page.waitForFunction(()=>document.querySelector('video').currentTime>=7,null,{timeout:2500});
    await playFrom(13);
    await page.waitForFunction(()=>document.querySelector('video').currentTime>13.35);
    assert((await page.evaluate(()=>document.querySelector('video').currentTime))<16);
    select('on');
    await popup.reload();
    await status('paidStatus','On');
    await page.bringToFront();
    await page.waitForFunction(()=>document.querySelector('video').currentTime>=17,null,{timeout:2200});
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium real native host and desktop preferences, popup, private prefix, timed seeks, opt-out and both chapter categories');
  } finally {
    await context.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
