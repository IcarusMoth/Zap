// All page, storage, native host and SponsorBlock data are in-memory fixtures.
// Run the background, popup and player scripts in separate extension worlds.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const media = readFileSync(new URL('../src/media-player.js',import.meta.url),'utf8');
const script = name=>(name==='player'?media+'\n':'')+
  readFileSync(new URL('../src/sponsor-'+name+'.js',import.meta.url),'utf8');
const event = ()=>({handlers:[],addListener(fn){this.handlers.push(fn);},emit(...args){for (const f of this.handlers) f(...args);}});
const flush = ()=>new Promise(resolve=>setImmediate(resolve));
const plain = value=>JSON.parse(JSON.stringify(value));
const id = 'zap-test-00', other = 'zap-test-01';
const base = 'https://www.youtube.com/watch?v=';
const origin = 'https://sponsor.ajay.app/*';
const segment = (a,b,options={})=>({segment:[a,b],category:'sponsor',actionType:'skip',videoDuration:180,...options});
const paid = [[10,25,180],[25,36,180]], creator = [[43,71,180]];
const combined = [...paid,...creator];

function worker(engine) {
  let desktop='off', consent=false, grant=false;
  const calls=[], native=[], requests=[], alarms=[];
  const storage={sponsorSkip:true,sponsorMode:'both'}; // Legacy, stale profile opt-in.
  const manifest = engine === 'firefox' ? {browser_specific_settings:{gecko:{}}} :
    engine === 'safari' ? {optional_host_permissions:[origin]} : {};
  const bucket = [{videoID:other,segments:[segment(0,5)]},{videoID:id,segments:[
    segment(10,25),segment(25,36),segment(43,71,{category:'selfpromo'}),
    segment(50,79,{actionType:'mute'}),segment(97,120,{category:'intro'}),
    segment(110,130,{category:'selfpromo',actionType:'mute'}),
    segment(20,0),segment(-1,50),segment(0,189),segment('14',25),
    segment(0,8,{videoDuration:0}),segment(0,601,{videoDuration:4000}),null
  ]}];
  let fixture = ()=>new Response(JSON.stringify(bucket));
  const fetch = async (url,options)=>{calls.push({url,options});return fixture(options);};
  const permission=engine==='firefox'?{data_collection:['browsingActivity']}:{origins:[origin]};
  const api = {
    storage:{local:{
      get:async()=>({...storage}),
      set:async values=>{
        const changes={};
        for(const [key,value] of Object.entries(values)){
          if(storage[key]!==value) changes[key]={oldValue:storage[key],newValue:value};
          storage[key]=value;
        }
        if(Object.keys(changes).length) api.storage.onChanged.emit(changes,'local');
      }
    },onChanged:event()},
    runtime:{
      id:'zap', getManifest:()=>manifest, onMessage:event(), onStartup:event(), onInstalled:event(),
      async sendNativeMessage(host,m){
        native.push([host,plain(m)]);
        if(desktop==='unavailable') throw Error('native host missing');
        return desktop==='old' ? {ok:true} : {ok:true,sponsorMode:desktop};
      }
    },
    permissions:{
      onRemoved:event(),onAdded:event(),
      contains:async p=>p.data_collection ? engine==='firefox' && consent :
        p.origins?.[0]===origin && (engine!=='safari'||consent),
      request:async p=>{
        requests.push(plain(p));
        if(grant) {consent=true;api.permissions.onAdded.emit(p);}
        return consent;
      }
    },
    alarms:{onAlarm:event(),get:async()=>null,create:async(name,options)=>alarms.push([name,plain(options)])}
  };
  const sender = {id:'zap',url:base+id,tab:{incognito:false}};
  const world={browser:api,crypto,TextEncoder,TextDecoder,AbortController,fetch,setTimeout,clearTimeout};
  vm.runInNewContext(script('background'),world);
  api.runtime.sendMessage=(m,extra={})=>new Promise(resolve=>
    api.runtime.onMessage.emit(m,{...sender,...extra},values=>resolve(plain(values))));
  const send=(mode,video=id,extra={})=>api.runtime.sendMessage({kind:'sponsorSegments',id:video,mode},extra);
  const status=()=>api.runtime.sendMessage({kind:'sponsorStatus'});
  return {api,send,status,calls,storage,native,permission,requests,alarms,
    allow(){grant=true;},
    revoke(){consent=false;api.permissions.onRemoved.emit(permission);},
    select(mode){desktop=mode;},
    async sync(mode){desktop=mode;return world.ZapSponsors.refresh({ok:true,sponsorMode:mode});},
    set(fn){fixture=fn;}};
}

class Target {
  constructor(){this.events=new Map();}
  addEventListener(name,f){this.events.set(name,f);}
  removeEventListener(name,f){if(this.events.get(name)===f)this.events.delete(name);}
  fire(name,e={}){return this.events.get(name)?.(e);}
}
async function popup(api) {
  const elements=[];
  const document={
    getElementById:()=>({append(...children){elements.push(...children);}}),
    createElement(tag){return Object.assign(new Target(),{tag,setAttribute(k,v){this[k]=v;}});}
  };
  vm.runInNewContext(script('toggle'),{browser:api,document});
  await flush();
  assert(!elements.some(node=>node.tag==='input'),'no browser-level override');
  return {grant:elements.find(x=>x.id==='sponsorGrant'), paid:elements.find(x=>x.id==='paidStatus'),
    creator:elements.find(x=>x.id==='creatorStatus'), status:elements.find(x=>x.role==='status')};
}

function pendingLookup(w, mode){
  let started;
  const ready=new Promise(resolve=>{started=resolve;});
  w.set(({signal})=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('cancelled')));
    started();
  }));
  return {ready,pending:w.send(mode)};
}

for(const engine of ['chrome','firefox','safari']){
  const w=worker(engine);
  const {api,send,status,calls,storage,requests,permission,alarms}=w;
  for(const mode of ['unavailable','old','unset','invalid','off']){
    w.select(mode);
    await api.storage.local.set({sponsorSkip:true,sponsorMode:'both'});
    assert.deepEqual(await send('both'),[]);
    assert.equal(storage.sponsorMode,'off');
    assert.equal(storage.sponsorSkip,false);
  }
  w.select('unavailable');
  const panel=await popup(api);
  assert(panel.grant.hidden);
  assert.match(panel.status.textContent,/desktop app/);
  assert.match(panel.paid.textContent,/Off$/);
  assert.match(panel.creator.textContent,/Off$/);
  if(engine==='safari'){
    assert.deepEqual(alarms,[['zap-sponsor-sync',{periodInMinutes:1}]]);
    w.select('both');
    api.alarms.onAlarm.emit({name:alarms[0][0]});
    await flush();
    assert.equal(storage.sponsorMode,'off','browser consent still required');
  }
  w.select('both');
  const controls=await popup(api);
  assert.equal(requests.length,0,'never request permission on page load');
  if(engine!=='chrome'){
    assert.equal((await status()).permission,engine==='firefox'?'activity':'host');
    assert.match(controls.paid.textContent,/Chapters only$/);
    assert.match(controls.creator.textContent,/Chapters only$/);
    assert(!controls.grant.hidden);
    assert.deepEqual(await send('both'),[]);
    await controls.grant.fire('click');
    assert.deepEqual(requests,[permission]);
    assert.match(controls.status.textContent,/declined/i);
    assert(!controls.grant.disabled && !controls.grant.hidden);
    assert.equal(storage.sponsorMode,'off');
    assert.deepEqual(await send('both'),[]);
    w.allow();
    await controls.grant.fire('click');
    assert.deepEqual(requests,[permission,permission]);
    await flush();
  }
  assert(controls.grant.hidden);
  assert.match(controls.paid.textContent,/On$/);
  assert.match(controls.creator.textContent,/On$/);
  assert.equal(storage.sponsorMode,'both');
  const initial=w.native.length;
  for(const extra of [{tab:{incognito:true}},{url:'https://www.youtube.com.evil.test/'},{id:'other'},{tab:null}]){
    assert.deepEqual(await send('both',id,extra),[]);
  }
  assert.deepEqual(await send('both',id+'?url'),[]);
  assert.equal(w.native.length,initial,'invalid senders rejected before contacting the desktop');
  assert.deepEqual(await send('on'),[],'reject a stale requested category');
  assert.equal(calls.length,0);

  for(const [mode,categories,rows] of [
    ['on',['sponsor'],paid],['selfpromo',['selfpromo'],creator],['both',['sponsor','selfpromo'],combined]
  ]){
    await w.sync(mode);
    await flush();
    assert.equal(storage.sponsorMode,mode);
    assert.equal(controls.paid.textContent.endsWith('On'),mode!=='selfpromo');
    assert.equal(controls.creator.textContent.endsWith('On'),mode!=='on');
    assert.deepEqual(await send(mode),rows);
    const {url,options}=calls.at(-1);
    assert.equal(url,'https://sponsor.ajay.app/api/skipSegments/5882?category='+categories.join('&category=')+
      '&actionType=skip&trimUUIDs=true');
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert(!options.body && !options.headers);
  }
  // Desktop off wins even when an open browser still has an old enabled projection.
  w.select('off');
  assert.deepEqual(await send('both'),[]);
  assert.equal(calls.length,3);
  assert.equal(storage.sponsorSkip,false);
  const requestExtra=extra=>api.runtime.sendMessage({kind:'sponsorSegments',id,mode:'on',extra});
  assert.deepEqual(await requestExtra(['intro']),[]);
  assert.equal(calls.length,3,'optional categories alone never authorize a lookup');
  await w.sync('on');
  assert.deepEqual(await requestExtra(['intro','selfpromo','&videoID=bad','preview']),[...paid,[97,120,180]]);
  assert.equal(calls.at(-1).url,'https://sponsor.ajay.app/api/skipSegments/5882?category=sponsor&category=intro&category=preview&actionType=skip&trimUUIDs=true');
  await w.sync('both');
  assert.deepEqual(await send('both',other),[[0,5,180]]);
  for(const result of [()=>new Response('',{status:404}),()=>new Response('???'),
                       ()=>{throw Error('offline');},()=>new Response(' '.repeat(2**21+1))]){
    w.set(result);
    assert.deepEqual(await send('both'),[]);
  }
  assert(calls.at(-1).options.signal.aborted,'decoded response size cap');
  for(const mode of ['selfpromo','off']){
    const {ready,pending}=pendingLookup(w,'both');
    await ready;
    await w.sync(mode);
    assert.deepEqual(await pending,[]);
    assert(calls.at(-1).options.signal.aborted);
    await w.sync('both');
  }
  if(engine!=='chrome'){
    const {ready,pending}=pendingLookup(w,'both');
    await ready;
    w.revoke();
    assert.deepEqual(await pending,[]);
    assert(calls.at(-1).options.signal.aborted);
    const count=calls.length;
    assert.deepEqual(await send('both'),[]);
    assert.equal(calls.length,count);
    assert.equal(storage.sponsorMode,'off');
    await flush();
    assert(!controls.grant.hidden);
  }
  for(const request of w.native) assert.deepEqual(request,['com.zap.desktop',{v:1,sponsorOnly:true}]);
  console.log('PASS',engine,'desktop authority, consent, paid/creator categories, request privacy, response bounds and cancellation');
}

class Video {
  constructor(){
    this.classList={contains:c=>c==='html5-main-video'};
    this.isConnected=true;
    this.duration=180;
    this.currentTime=12;
  }
  closest(selector){
    if(selector.startsWith('#movie_player'))return {matches:()=>!!this.ad};
    if(selector.startsWith('ytd-watch-flexy') && this.owner)return {getAttribute:()=>this.owner};
    return null;
  }
}

// Connect all three worlds. Granting access must activate an already-playing
// video. A fake local preference cannot bypass a revoked grant or desktop off.
async function joinedPlayback(engine) {
  const w=worker(engine), video=new Video(), document=new Target(), window=new Target();
  document.querySelectorAll=()=>[video];
  w.select('selfpromo');
  const panel=await popup(w.api);
  vm.runInNewContext(script('player'),{browser:w.api,document,window,location:{href:base+id},
    URL,HTMLVideoElement:Video});
  await flush();
  assert.equal(w.calls.length,0);
  video.currentTime=50;
  w.allow();
  await panel.grant.fire('click');
  const waitForSeek=async value=>{
    const stop=Date.now()+1000;
    while(video.currentTime!==value && Date.now()<stop) await flush();
    assert.equal(video.currentTime,value);
  };
  await waitForSeek(71);
  assert.equal(w.calls.length,1);
  video.currentTime=12;
  document.fire('timeupdate',{target:video});
  assert.equal(video.currentTime,12);
  await w.sync('on');
  await waitForSeek(36);
  assert.equal(w.calls.length,2);
  w.revoke();
  await flush();
  assert.equal(w.storage.sponsorMode,'off');
  video.currentTime=50;
  await w.api.storage.local.set({sponsorMode:'both',sponsorSkip:true});
  await flush();
  assert.equal(w.storage.sponsorMode,'off');
  assert.equal(video.currentTime,50);
  assert.equal(w.calls.length,2);
  await w.sync('off');
  assert(await w.api.permissions.request(w.permission));
  await flush();
  await w.api.storage.local.set({sponsorMode:'both',sponsorSkip:true});
  await flush();
  assert.equal(w.storage.sponsorMode,'off');
  assert.equal(w.calls.length,2);
  console.log('PASS',engine,'in-memory worker, popup and player respond to grants and category changes together');
}
await joinedPlayback('firefox');
await joinedPlayback('safari');

const video=new Video(), document=new Target(), window=new Target();
document.querySelectorAll=()=>[video];
const location={href:base+id};
let now=1000, mode='off', queries=[], rows=[[10,25,180],[23,32,180],[35,37,180],[50,80,379]],respond,checks=0;
const {api}=worker('chrome');
api.runtime.sendMessage=async m=>{
  if(m.kind==='sponsorStatus'){checks++;return {mode};}
  assert.equal(m.kind,'sponsorSegments');
  queries.push([m.id,m.mode]);
  if(m.id===other)return new Promise(r=>respond=r);
  return rows;
};
vm.runInNewContext(script('player'),{chrome:api,document,window,location,URL,HTMLVideoElement:Video,Date:{now:()=>now}});
const change=async value=>{mode=value;await api.storage.local.set({sponsorMode:value});await flush();};
const play=()=>document.fire('timeupdate',{target:video});
const navigate=async target=>{
  document.fire('yt-navigate-start');
  location.href=target;
  play();
  document.fire('yt-navigate-finish');
  await flush();
};
function inactive(){
  for(const name of ['playing','timeupdate','yt-navigate-start'])assert(!document.events.has(name),name);
}
await flush();
inactive();
assert.equal(queries.length,0);
await change('on');
assert.deepEqual(queries,[[id,'on']]);
assert.equal(video.currentTime,32,'overlapping paid segments merged');
video.currentTime=12;
play();
assert.equal(video.currentTime,12,'manual rewind');
video.currentTime=35;
for(const key of ['paused','ad','seeking','ended']){
  video[key]=true;
  play();
  assert.equal(video.currentTime,35);
  video[key]=false;
}
video.owner=other;
play();
assert.equal(video.currentTime,35);
video.owner=id;
now+=3001;
const before=checks;
play();
play();
assert.equal(checks,before+1,'only one late-seek confirmation at a time');
assert.equal(video.currentTime,35);
await flush();
assert.equal(video.currentTime,37);
video.currentTime=52;
play();
assert.equal(video.currentTime,52,'different video duration rejected');
assert.equal(queries.length,1);
video.owner=null;
await navigate(base+other);
await navigate('https://www.youtube.com/');
respond([[50,60,180]]);
await flush();
assert.equal(video.currentTime,52,'stale response ignored');
assert.equal(queries.length,2);
rows=[[0,95,180]];
await navigate('https://www.youtube-nocookie.com/embed/'+id);
assert.equal(video.currentTime,52,'majority skip rejected');
await navigate(base+other);
await change('off');
respond([[50,60,180]]);
await flush();
assert.equal(video.currentTime,52,'disable during request');
inactive();
await navigate(base+id);
assert.equal(queries.length,4);
rows=[[50,60,180],[80,99,180]];
await change('selfpromo');
assert.deepEqual(queries.at(-1),[id,'selfpromo']);
assert.equal(video.currentTime,60);
video.currentTime=85;
now+=3001;
mode='off'; // No storage update yet. A seek still needs a fresh desktop check.
play();
await flush();
assert.equal(video.currentTime,85,'late desktop disable respected');
await change('off');
inactive();
mode='both';
await navigate('https://www.youtube.com/shorts/'+id);
assert.deepEqual(queries.at(-1),[id,'both']);
assert.equal(video.currentTime,99,'SPA navigation rechecks desktop even while disabled');
video.currentTime=52;
window.fire('pagehide');
play();
assert.equal(video.currentTime,52);
await change('off');
await change('both');
inactive();
mode='off';
window.fire('pageshow',{persisted:true});
await flush();
inactive();
console.log('PASS lifetime of timed seeks, rewind, stale segments, SPA navigation, guards, desktop recheck and BFCache restoration');

// Simulate only YouTube's documented player events. Chapters and titles stay
// within the page even when a browser hasn't granted SponsorBlock permission.
async function chapterTest(desktop,title,expected,options={}) {
  const video=new Video(), doc=new Target(), win=new Target();
  const ready=options.online===true;
  const requests=[];
  let reads=0, available=!options.delayed;
  class CustomEvent {constructor(type,{detail}) {this.type=type;this.detail=detail;}}
  doc.dispatchEvent=event=>doc.fire(event.type,event);
  doc.querySelectorAll=()=>[video];
  doc.addEventListener('zap-read-chapters',e=>{
    assert.equal(e.detail,id);
    reads++;
    if (!available) return;
    const data={id:options.id||id, chapters:options.points||[[0,'Welcome'],[10,title],[36,'More tests'],[130,'End']]};
    doc.fire('zap-chapter-list',{detail:JSON.stringify(data)});
  });
  const api={runtime:{sendMessage:async m=>{
    if(m.kind==='sponsorStatus') return {desktop,mode:ready?desktop:'off'};
    requests.push(plain(m));
    return options.rows||[];
  }},storage:{local:{},onChanged:event()}};
  vm.runInNewContext(script('player'),{chrome:api,document:doc,window:win,ZapOptions:options.settings,
    location:{href:base+id},URL,HTMLVideoElement:Video,CustomEvent});
  await flush();
  if(options.delayed) {
    assert.equal(video.currentTime,12);
    available=true;
    doc.fire('yt-page-data-updated');
  }
  assert.equal(video.currentTime,expected,desktop+' / '+title);
  assert.deepEqual(requests,ready?[{kind:'sponsorSegments',id,mode:desktop,
    ...(options.extra?{extra:options.extra}:{})}]:[]);
  if(desktop==='off' && !options.settings) assert.equal(reads,0);
  video.currentTime=12;
  doc.fire('timeupdate',{target:video});
  assert.equal(video.currentTime,12,'rewinding a skipped chapter');
}
await chapterTest('off','Sponsored by Example',12);
await chapterTest('on','Sponsor - Example',36);
await chapterTest('on','Sponsored by Example',36,{delayed:true});
await chapterTest('on','Our merch',12);
await chapterTest('selfpromo','Sponsor',12);
await chapterTest('selfpromo','My store',36);
await chapterTest('both','Self-promotion',36);
await chapterTest('both','A word from our sponsor',36,{online:true,rows:[[11,36,180]]});
for (const label of ['How sponsorships work','Unboxing','Ad blockers','No sponsor','Promoting my ideas','Ad review','Merchandising','Sponsored content explained']) {
  await chapterTest('both',label,12);
}
await chapterTest('on','Sponsor',12,{id:other});
await chapterTest('on','Sponsor',12,{points:[[0,'Intro'],[10,'Sponsor'],[9,'Next']]});
await chapterTest('on','Sponsor',12,{points:[[0,'Intro'],[10,'Sponsor'],[130,'End']]});
await chapterTest('on','Sponsor',12,{points:[[0,'Intro'],[6,'Results'],[10,'Sponsor']]});
for(const label of ['Publicidad','Patrocinado por Ejemplo','Werbung','Publicité','Patrocínio','提供','광고','广告','Реклама','إعلان']){
  await chapterTest('on',label,36);
  await chapterTest('selfpromo',label,12);
}
for (const label of ['Eigenwerbung','Autopromoción','Autopromoção']) {
  await chapterTest('selfpromo',label,36);
  await chapterTest('on',label,12);
}
for (const [key,label] of [['skipIntros','Intro'],['skipRecaps','Recap'],['skipReminders','Like and subscribe'],['skipOutros','Outro']]) {
  await chapterTest('both',label,12);
  await chapterTest('off',label,36,{settings:{[key]:true}});
  await chapterTest('off','Sponsor',12,{settings:{[key]:true}});
}
await chapterTest('on','Intro',36,{online:true,settings:{skipIntros:true},extra:['intro']});
console.log('PASS labeled chapters, late availability, offline operation, category boundaries, false positives, stale data, rewind and overlap');
