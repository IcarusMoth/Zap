// Run with the same optional Playwright installation as youtube-chromium.cjs.
// Pass --baseline <previous src directory> to report a comparison without
// imposing the new regression expectations on an older build.
const {chromium} = require('playwright');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const assert = require('node:assert/strict');
const baseline=process.argv[2]==='--baseline';
const src=baseline ? resolve(process.argv[3]) : resolve(__dirname,'../src');
const read=file=>readFileSync(resolve(src,file),'utf8');
async function test(browser) {
  const page=await browser.newPage();
  await page.route('**/*', route => route.abort());
  await page.setContent('<!doctype html><body><div id="old"></div><div id="feed"></div></body>');
  const stats=await page.evaluate(async ({policy,content})=>{
    const feed=document.getElementById('feed'), old=document.getElementById('old');
    old.innerHTML='<section><div><span>ordinary</span><a>link</a></div></section>'.repeat(5000);
    const tasks=new Map(), detected=[];
    let next=0, time=0, queries=0, scans=0, timerCalls=0;
    const query=document.querySelectorAll.bind(document);
    document.querySelectorAll=selector=>{scans++;return query(selector);};
    const all=Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll=function(selector){queries++;return all.call(this,selector);};
    const timed=fn=>(...args)=>{
      const start=performance.now();
      fn(...args);
      time+=performance.now()-start;
    };
    const mock={runtime:{id:'test',onMessage:{addListener(){}},sendMessage:async msg=>{
      if(msg.kind==='detect') detected.push(...msg.sources);
      return {ok:true};
    }}};
    const observe=class extends MutationObserver {constructor(cb){super(timed(cb));}};
    const later=fn=>{timerCalls++;tasks.set(++next, timed(fn));return next;};
    const flush=async()=>{
      // Let real mutation records arrive, then drain the extension's own
      // delayed work without measuring idle time or DOM fixture construction.
      await Promise.resolve();
      for(let n=0;n<40 && tasks.size;n++) {
        for (const [id,cb] of [...tasks]) {tasks.delete(id);cb();}
        await Promise.resolve();
      }
      if(tasks.size) throw Error('Extension kept a timer running on an idle page');
    };
    window.browser=mock;
    new Function(policy)();
    const css=document.createElement('style');
    css.textContent=ZapPolicy.appearance('publisher.example',[]);
    document.head.append(css);
    // Never touch a real page or profile. Only inject the two source files
    // under test into this synthetic, network-blocked document.
    const run=new Function('MutationObserver','setTimeout','clearTimeout','location',content);
    run(observe,later,id=>tasks.delete(id),{hostname:'publisher.example'});
    await flush();
    const initialScans=scans;
    timerCalls=scans=queries=time=0;
    for(let i=0;i<30;i++){
      feed.innerHTML='<b>normal</b>'.repeat(200);
      await flush();
    }
    const leaves={time,scans,queries,timerCalls};
    timerCalls=scans=queries=time=0;
    for(let i=0;i<30;i++){
      feed.innerHTML='<article><span>ordinary</span></article>'.repeat(150)+
        '<aside class="ad-slot"><img src="https://ads'+i+'.example/banner.png?private"></aside>';
      await flush();
    }
    const bursts={time,scans,queries,timerCalls,learned:detected.length};
    feed.innerHTML='<div id="late"><img src="https://ads.example.org/a.png"></div>'+
      '<div id="other"><img src="https://ads.nearby.example/a.png"></div>';
    await flush();
    const late=feed.firstElementChild;
    late.setAttribute('data-advertising-id','unit');
    await flush();
    late.firstElementChild.src='https://ads.rotating.example/new.png';
    await flush();
    feed.innerHTML='<aside><picture><source srcset="https://ads.picture.example/new.png 1x"><img></picture></aside>'+
      '<div data-native-ad-id="sample"><video><source src="https://ads.media.example/clip"></video></div>'+
      '<div><img src="https://ads.dynamic.example/creative"></div>'+
      '<div class="ad-slot"><img src="https://img.shared.example/photo.png"></div>'+
      '<aside class="article"><img src="https://cdn.shared.example/ordinary"></aside>';
    await flush();
    feed.children[0].id='div-gpt-ad-box';
    feed.children[2].className='ad-container';
    await flush();
    const hidden=[...feed.children].map(e=>getComputedStyle(e).display==='none');
    const extra=detected.slice(30).map(row=>row.host);
    timerCalls=scans=queries=time=0;
    const ordinary=feed.lastElementChild;
    for(let i=0;i<50;i++) {
      for(let j=0;j<20;j++) ordinary.className='header active-'+j;
      await flush();
    }
    const classChanges={time,timerCalls,scans,queries};
    feed.innerHTML='<div data-ad-unit="test">'+Array.from({length:120},(_,i)=>
      '<img src="https://ads'+i+'.cap.example/private?id=1">').join('')+'</div>';
    await flush();
    const atLimit=detected.length;
    feed.innerHTML='<div class="ad-slot"><img src="https://ads.excess.example"></div>';
    await flush();
    return {initialScans,leaves,bursts,classChanges,hidden,extra,atLimit,detected};
  },{policy:read('policy.js'),content:read('content.js')});
  await page.close();
  return stats;
}
(async()=>{
  const browser=await chromium.launch({channel:'chromium', headless:true,args:['--disable-background-networking']});
  try {
    const stats=await test(browser);
    const {detected,...report}=stats;
    console.log(JSON.stringify(report));
    assert.equal(stats.bursts.learned,30);
    assert(!JSON.stringify(detected).match(/nearby|private|ordinary|shared/));
    if (baseline) return;
    assert.equal(stats.leaves.scans+stats.leaves.timerCalls,0);
    assert.equal(stats.bursts.scans,0);
    assert.deepEqual(stats.hidden,[true,true,true,true,false]);
    assert.deepEqual(stats.extra.sort(),
      ['ads.dynamic.example','ads.example.org','ads.media.example','ads.picture.example','ads.rotating.example']);
    assert.equal(stats.classChanges.scans+stats.classChanges.queries+stats.classChanges.timerCalls,0);
    assert.equal(stats.atLimit,96);
    assert.equal(detected.length,96);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
