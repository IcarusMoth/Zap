// Run only with a disposable profile and Playwright's bundled Chromium.
// Intercept every page request with synthetic responses. No real videos.
const {chromium} = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'zap-test-'));
const extension=path.resolve(__dirname,'../dist/chromium');
const payload={videoDetails:{title:'test'},streamingData:{formats:[{url:'https://cdn.example.org/stream'}]},playabilityStatus:{status:'OK'},
  captions:{test:3},adPlacements:[{ad:'preroll'}],playerAds:[{}],adSlots:[{}]};
const html='<!doctype html><html><head><script>var ytInitialPlayerResponse = '+JSON.stringify(payload)+
  ';window.atFirstRead = Object.keys(ytInitialPlayerResponse);</script></head>'+
  '<body><div id="movie_player" class="html5-video-player"><video class="html5-main-video"></video><button class="ytp-skip-ad-button" style="width:130px;height:40px">Skip</button></div><div data-ad-unit-id="x">Ad</div></body></html>';
(async()=>{
  const context=await chromium.launchPersistentContext(profile,{
    channel:'chromium',headless:true,
    args:['--disable-extensions-except='+extension,'--load-extension='+extension,'--disable-background-networking']
  });
  try {
    await context.route('**/*',route=>{
      const u=new URL(route.request().url());
      if (!['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com','www.youtube-nocookie.com','other.example.org'].includes(u.hostname)) return route.abort();
      if (route.request().resourceType()==='document') return route.fulfill({contentType:'text/html',body:html});
      const data=JSON.stringify(u.pathname.endsWith('get_watch')?[{playerResponse:payload}]:
        u.pathname.endsWith('resolve_url')?{endpoint:{watchEndpoint:{unserializedPrefetchData:{playerResponse:payload}}}}:payload);
      return route.fulfill({contentType:'application/json',body:(u.search==='?prefix'?")]}'\n":'')+data});
    });
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:12000});
    await worker.evaluate(async()=>{
      for(let n=0;n<50;n++) {
        if ((await chrome.scripting.getRegisteredContentScripts()).length===3) return;
        await new Promise(r=>setTimeout(r,80));
      }
      throw Error('Player scripts did not register');
    });
    // Check real compiled rules without issuing requests. Direct
    // navigations and normal resources on shared services must still work.
    const cases=[
      ['https://dynamic1.g.doubleclick.net/creative','sub_frame',true],
      ['https://new.adviverse.com/placement','script',true],
      ['https://dynamic.unityads.unity3d.com/item','media',true],
      ['https://ads.pubmatic.com/auction','xmlhttprequest',true],
      ['https://m.youtube.com/youtubei/v1/player/ad_break?key=sample','xmlhttprequest',true],
      ['https://www.youtube-nocookie.com/pagead/ad','xmlhttprequest',true],
      ['https://www.youtube.com/youtubei/v1/player?key=sample','xmlhttprequest',false],
      ['https://www.googlevideo.com/videoplayback','media',false],
      ['https://media.forgecdn.net/files/normal','image',false],
      ['https://accounts.google.com/login','sub_frame',false],
      ['https://download.windowsupdate.com/patch','other',false],
      ['https://api.curseforge.com/mods/normal','xmlhttprequest',false],
      ['https://cdn.example.org/assets/header','image',false],
      ['https://notdoubleclick.net/normal','script',false],
      ['https://new.adviverse.com/placement','main_frame',false]
    ];
    const matches=await worker.evaluate(async cases=>{
      const dnr=chrome.declarativeNetRequest;
      await indexRules();
      return Promise.all(cases.map(async ([url,type])=>{
        const result=await dnr.testMatchOutcome({url,type,initiator:'https://publisher.example.org'});
        // A privacy header on a permitted resource does not block it.
        const dynamic=await dnr.getDynamicRules();
        return result.matchedRules.some(({rulesetId,ruleId})=>rulesetId!=='_dynamic' ||
          dynamic.find(rule=>rule.id===ruleId)?.action.type!=='modifyHeaders');
      }));
    },cases);
    for (const [i,matched] of matches.entries()) assert.equal(matched,cases[i][2],cases[i][0]);
    console.log('PASS Chromium packaged delivery rules and ordinary-service controls',cases.length);
    const page=await context.newPage();
    assert.equal(await worker.evaluate(async()=> (await state('www.youtube.com')).playerReady),true);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto('https://www.youtube.com/watch?v=fixture');
    const keep=['videoDetails','streamingData','playabilityStatus','captions'];
    assert.deepEqual(await page.evaluate(()=>window.atFirstRead),keep);
    const keys=await page.evaluate(async()=>{
      const uri='/youtubei/v1/player';
      const original=await fetch(uri);
      const second=original.clone();
      const a=await original.json();
      const b=await second.text();
      const watch=await (await fetch('/youtubei/v1/get_watch')).json();
      const resolve=await (await fetch('/youtubei/v1/navigation/resolve_url')).json();
      const untouched=await (await fetch('/not-player')).json();
      const prefix=await (await fetch(uri+'?prefix')).text();
      async function xhr(type) {
        return new Promise((ok,bad)=>{
          const x=new XMLHttpRequest();
          x.open('GET',uri);x.responseType=type;
          x.onload=()=>ok(type==='json'?x.response:x.responseText);
          x.onerror=bad;
          x.send();
        });
      }
      return [a,b,watch[0].playerResponse,resolve.endpoint.watchEndpoint.unserializedPrefetchData.playerResponse,untouched,prefix,await xhr('json'),await xhr('text')];
    });
    for(const i of [0,2,3,6]) assert.deepEqual(Object.keys(keys[i]),keep);
    assert.deepEqual(keys[0].streamingData,payload.streamingData);
    for(const i of [1,5,7]) assert(!keys[i].includes('adPlacements'));
    assert(keys[5].startsWith(")]}'\n"));
    assert.deepEqual(keys[4],payload);
    console.log('PASS Chromium document-start bootstrap, fetch JSON/text, XHR JSON/text, prefetch, arrays, prefix and unrelated response');
    const result=await page.evaluate(async()=>{
      const player=document.querySelector('#movie_player'),video=player.querySelector('video'),button=player.querySelector('button');
      let clicks=0;
      button.disabled=true;
      button.onclick=()=>{clicks++;player.classList.remove('ad-showing')};
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      player.classList.add('ad-showing');
      await wait(70);
      const covered=video.muted&&video.style.opacity==='0'&&clicks===0;
      button.disabled=false;
      await wait(500);
      return {clicks,covered,restored:!video.muted&&video.style.opacity===''&&video.currentTime===0&&video.playbackRate===1};
    });
    assert.deepEqual(result,{clicks:1,covered:true,restored:true});
    await page.evaluate(()=>{
      const frame=document.createElement('iframe');frame.src='https://www.youtube-nocookie.com/embed/fixture';document.body.append(frame);
    });
    const frame=await page.waitForEvent('framenavigated',{predicate:f=>f.url().includes('nocookie'),timeout:3000}).catch(()=>page.frames()[1]);
    await frame.waitForLoadState();
    assert.deepEqual(await frame.evaluate(()=>window.atFirstRead),keep);
    for(const host of ['m.youtube.com','music.youtube.com','youtube.com','other.example.org']) {
      await page.goto('https://'+host+'/watch?v=fixture');
      assert.deepEqual(await page.evaluate(()=>window.atFirstRead),host==='other.example.org'?Object.keys(payload):keep);
    }
    for(const paused of [true,false]) {
      await worker.evaluate(p=>setPause('www.youtube.com',p),paused);
      await page.goto('https://www.youtube.com/watch?v=fixture');
      assert.deepEqual(await page.evaluate(()=>window.atFirstRead),paused?Object.keys(payload):keep);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium visible Skip button, audio and picture restoration, embedded/mobile/music players, other sites, Pause and Resume');
  } finally {
    await context.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
