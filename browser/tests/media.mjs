// No media, viewer state or network access. Run the shared player with local
// HTML media and TextTrack fixtures, including a stale native host response.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source=readFileSync(new URL('../src/media-player.js',import.meta.url),'utf8');
const tick=()=>new Promise(done=>setImmediate(done));

class Target {
  handlers=new Map();
  addEventListener(name,fn) {
    if (!this.handlers.has(name)) this.handlers.set(name,new Set());
    this.handlers.get(name).add(fn);
  }
  removeEventListener(name,fn){this.handlers.get(name)?.delete(fn);}
  emit(type,target=this,fields={}) {
    for (const fn of [...(this.handlers.get(type)||[])]) fn({type,target,...fields});
  }
}
class Media extends Target {
  isConnected=true; muted=false; paused=false; ended=false; seeking=false; duration=60;
  currentTime=1; src='https://media.test/current.mp3'; currentSrc=this.src;
  textTracks=Object.assign(new Target(),{length:0}); plays=0; loads=0;
  closest(){return this.ad?this:null;}
  hasAttribute(name){return name==='src';}
  load(){this.loads++;this.currentTime=0;}
  async play(){this.plays++;}
}
function track(text,start=0,end=8) {
  return Object.assign(new Target(),{kind:'chapters',activeCues:[{text,startTime:start,endTime:end}]});
}
function fixture(settings={},status='on',privateWindow=false) {
  const requests=[],document=new Target(),window=new Target(),timers=new Set(),el=new Media();
  document.querySelectorAll=()=>[el];
  const context=vm.createContext({
    URL,location:new URL('https://media.test/podcast'),window,document,HTMLMediaElement:Media,
    browser:{extension:{inIncognitoContext:privateWindow},runtime:{sendMessage:async msg=>{
      requests.push(JSON.stringify(msg));
      return {desktop:status,mode:'off'};
    }}},
    MutationObserver:class {
      constructor(fn){this.fn=fn;}
      observe(node,config) {
        assert.deepEqual([...config.attributeFilter],['class','data-ad-playing','data-commercial-active']);
        this.node=node;
        node.observe=this.fn;
      }
      disconnect(){delete this.node.observe;}
    },
    setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);}
  });
  const run=()=>vm.runInContext(source,context);
  run();
  const api=context.ZapMedia;
  assert.equal(document.handlers.size,0);
  api.start(settings);
  run();
  assert.equal(context.ZapMedia,api);
  function add(cue) {
    el.textTracks[el.textTracks.length++]=cue;
    el.textTracks.emit('addtrack',el.textTracks,{track:cue});
  }
  return {api,requests,timers,document,window,el,add};
}

{
  const f=fixture({muteCommercials:true},'on',true);
  assert.equal(f.document.handlers.size,0);
  assert.equal(f.window.handlers.size,0);
}
for (const [label,key] of [['Intro','skipIntros'],['Créditos finales','skipOutros'],
    ['Previous episode recap','skipRecaps'],['Like & subscribe','skipReminders']]) {
  for (const value of [true,false]) {
    const f=fixture({[key]:value});
    f.add(track(label));
    assert.equal(f.el.currentTime,value?8:1);
    assert.equal(f.requests.length,0);
  }
}
for (const status of ['on','both','off','selfpromo','unavailable']) {
  for (const text of ['Werbung','自社宣伝']) {
    const f=fixture({},status), t=track(text);
    f.add(t);
    await tick();
    assert.deepEqual(f.requests,['{"kind":"sponsorStatus"}']);
    assert.equal(f.el.currentTime,['both',text==='Werbung'?'on':'selfpromo'].includes(status)?8:1);
    f.el.currentTime=2;
    t.emit('cuechange');
    await tick();
    assert.equal(f.el.currentTime,2);
  }
}
{
  const f=fixture(), t=track('Publicidad');
  f.add(t);
  f.el.src=f.el.currentSrc='https://media.test/next.m4a';
  await tick();
  assert.equal(f.el.currentTime,1);
  f.document.emit('pause',f.el);
  assert.equal(t.handlers.get('cuechange').size,0);
  assert.equal(f.el.textTracks.handlers.get('addtrack').size,0);
}
for (const change of [t=>{t.kind='subtitles';},t=>{t.activeCues=null;},
    t=>{t.activeCues.push(t.activeCues[0]);},t=>{t.activeCues[0].endTime=30;},
    (t,el)=>{el.ad=true;},(t,el)=>{el.duration=Infinity;},(t,el)=>{el.seeking=true;}]) {
  const f=fixture(),t=track('Sponsor');
  change(t,f.el);
  f.add(t);
  await tick();
  assert.equal(f.el.currentTime,1);
  assert.equal(f.requests.length,0);
}
{
  const f=fixture({muteCommercials:true}),{el}=f;
  assert.equal(f.timers.size,0);
  el.ad=true;el.observe();
  assert.equal(el.muted,true);
  el.ad=false;el.observe();
  assert.equal(el.muted,false);
  el.muted=true;
  el.ad=true;el.observe();
  el.ad=false;el.observe();
  assert.equal(el.muted,true);
  el.muted=false;
  el.ad=true;el.observe();
  el.muted=false;el.emit('volumechange');
  el.observe();
  assert.equal(el.muted,false);
  el.muted=true;
  el.ad=false;el.observe();
  assert.equal(el.muted,true);
  el.muted=false;
  el.ad=true;el.observe();
  for (const timeout of f.timers) timeout();
  assert.equal(el.muted,false);
  el.observe();
  assert.equal(el.muted,false);
  f.window.emit('pagehide');
  assert.equal(el.observe,undefined);
  assert.equal(f.timers.size,0);
}
{
  const f=fixture({compatibility:true}),{el,document}=f;
  el.error={code:2};
  document.emit('error',el);
  assert.equal(el.loads,1);
  el.emit('loadedmetadata');
  assert.equal(el.currentTime,1);
  assert.equal(el.plays,1);
  assert.equal(f.timers.size,0);
  document.emit('playing',el);
  document.emit('error',el);
  assert.equal(el.loads,1);
}
for (const [change,compatibility=true] of [[{error:{code:3}}],[{mediaKeys:{}}],[{duration:Infinity}],
    [{ad:true}],[{srcObject:{}}],[{paused:true}],[{src:'https://external.test/file.mp3'}],
    [{src:'https://media.test/file.mp3?key=token'}],[{src:'https://media.test/file.m3u8'}],[{},false]]) {
  const f=fixture({compatibility});
  const el=Object.assign(f.el,{error:{code:2}},change);
  el.currentSrc=el.src;
  f.document.emit('error',el);
  assert.equal(el.loads,0);
}
console.log('PASS local chapter cues, desktop preferences, rewind, source changes, mute ownership, recovery bounds and cleanup');
