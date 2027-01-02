import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
const source = readFileSync(new URL('../src/youtube-player.js',import.meta.url),'utf8');

class Emitter {
  handlers = new Map();
  addEventListener(k,v) {this.handlers.set(k,v);}
  removeEventListener(k,v) {if (this.handlers.get(k) === v) this.handlers.delete(k);}
  emit(name, target=this) {this.handlers.get(name)?.({target});}
}
class Style {
  value = new Map();
  getPropertyValue(k) {return this.value.get(k)?.[0] || '';}
  getPropertyPriority(k) {return this.value.get(k)?.[1] || '';}
  setProperty(k,v,p='') {this.value.set(k,[v,p]);}
  removeProperty(k) {this.value.delete(k);}
}
class Video extends Emitter {
  constructor(player, separate=false) {
    super();
    this.player = player;
    this.separate = separate;
    this.muted = false;
    this.style = new Style();
    this.classList = {contains:name=>name === 'html5-main-video' && !this.separate};
    this.playbackRate = 1;
    Object.defineProperty(this,'currentTime',{get(){throw new Error('unexpected playback read');},
      set(){throw new Error('unexpected playback seek');}});
  }
  closest(q) {return q.includes('html5-video-player') ? this.player : (this.separate ? this.player.module : null);}
}
class Player {
  isConnected = true;
  classes = new Set();
  classList = {contains:x=>this.classes.has(x)};
  buttons = [];
  module = {};
  videos = [new Video(this)];
  contains(el){return el===this.module;}
  matches(q){return q.includes('.html5-video-player');}
  querySelectorAll(q) {
    if (q==='video') return this.videos;
    return this.buttons.filter(button=>q.split(',').includes('button.'+button.cls));
  }
  mark(name){this.classes.clear(); if(name)this.classes.add(name); this.observer?.callback();}
  skip(cls='ytp-skip-ad-button'){
    const btn = {
      cls, clicks:0, disabled:false, invisible:false, guarded:false, pointerEvents:'auto',
      closest:q=>q.includes('html5-video-player') ? this : btn.guarded ? this : null,
      matches:q=>q===':disabled' && btn.disabled,
      checkVisibility:({opacityProperty,visibilityProperty})=>!btn.invisible && opacityProperty && visibilityProperty,
      layouts:0,
      getBoundingClientRect:()=>{btn.layouts++;return {left:0,top:0,width:btn.tiny?2:100,height:20};},
      contains:el=>el===btn, click:()=>btn.clicks++
    };
    this.buttons.push(btn);
    return btn;
  }
}
function fixture(hostname='www.youtube.com', players=[new Player()], ZapOptions){
  let now=0, id=0;
  const timers = new Map();
  const document = Object.assign(new Emitter(),{
    hidden:false,
    querySelectorAll:()=>players.filter(p=>p.isConnected),
    elementFromPoint:()=>document.hit
  });
  const window = new Emitter();
  vm.runInNewContext(source,{
    location:{hostname}, document, window, HTMLVideoElement:Video, ZapOptions,
    getComputedStyle:x=>x, performance:{now:()=>now},
    setTimeout(cb,ms){assert(ms>=100); timers.set(++id,cb);return id;},
    clearTimeout(i){timers.delete(i);},
    MutationObserver:class {
      constructor(fn){this.callback=fn;}
      observe(p,opts){assert.equal(opts.attributeFilter.join(','),'class'); this.p=p;p.observer=this;}
      disconnect(){this.p.observer=null;}
    }
  });
  return {document,window,players,timers,tick(ms=200){
    now+=ms;
    for (const [key,fn] of [...timers]) {timers.delete(key); fn();}
  }};
}

for (const host of ['example.org','www.youtube.com.invalid','notyoutube.com','youtube-nocookie.org']) {
  const f=fixture(host);
  assert.equal(f.document.handlers.size,0);
  assert(!f.players[0].observer);
}
{
  const f=fixture(undefined,undefined,{muteCommercials:false}), p=f.players[0], v=p.videos[0];
  const skip=p.skip();
  f.document.hit=skip;
  p.mark('ad-showing');
  assert.equal(skip.clicks,1);
  assert.equal(v.muted,false);
}
for (const host of ['www.youtube.com','m.youtube.com','music.youtube.com','www.youtube-nocookie.com']) {
  const f=fixture(host), p=f.players[0], v=p.videos[0];
  v.style.setProperty('opacity','0.9','important');
  v.playbackRate=1.25;
  const skip=p.skip();
  f.document.hit=skip;
  f.document.emit('playing',v);
  assert.equal(f.timers.size,0);
  assert.equal(skip.clicks,0);
  assert.equal(v.muted,false);
  p.mark('ad-showing');
  assert.equal(skip.clicks,1);
  assert.equal(v.muted,true);
  assert.equal(v.style.getPropertyValue('opacity'),'0');
  f.tick();
  f.tick();
  assert.equal(skip.clicks,1);
  assert.equal(skip.layouts,1);
  assert.equal(v.playbackRate,1.25);
  p.mark('');
  assert.equal(v.muted,false);
  assert.equal(v.playbackRate,1.25);
  assert.equal(v.style.getPropertyValue('opacity'),'0.9');
  assert.equal(v.style.getPropertyPriority('opacity'),'important');
  assert.equal(f.timers.size,0);
}
{
  const f=fixture('www.youtube.com',[]), p=new Player(), v=p.videos[0];
  p.mark('ad-showing');
  f.document.querySelectorAll=()=>{throw Error('Unexpected document scan for a player-specific update');};
  f.document.emit('yt-player-updated',v);
  assert.equal(v.muted,true);
  p.mark('');
  assert.equal(v.muted,false);
  assert.equal(f.timers.size,0);
}
{
  const f=fixture(), p=f.players[0], v=p.videos[0], button=p.skip('ytp-ad-skip-button-modern');
  v.muted=true;
  button.disabled=true;
  f.document.hit=button;
  p.mark('ad-interrupting');
  button.disabled=false;
  for (const key of ['disabled','guarded','tiny','invisible']) {
    button[key]=true;
    f.tick();
    button[key]=false;
  }
  button.pointerEvents='none';
  f.tick();
  button.pointerEvents='auto';
  f.document.hidden=true;
  f.tick();
  f.document.hidden=false;
  f.document.hit={};
  f.tick();
  assert.equal(button.clicks,0);
  f.document.hit=button;
  f.tick();
  assert.equal(button.clicks,1);
  button.invisible=true;
  f.tick();
  button.invisible=false;
  f.tick();
  assert.equal(button.clicks,2);
  p.mark('');
  assert.equal(v.muted,true);
  assert.equal(v.style.getPropertyValue('opacity'),'');
}
{
  const f=fixture(), p=f.players[0], v=p.videos[0];
  const ordinary=p.skip('ytp-next-button');
  f.document.hit=ordinary;
  p.mark('ad-showing');
  v.muted=false; v.emit('volumechange');
  f.tick();
  assert.equal(v.muted,false);
  v.muted=true; v.emit('volumechange');
  v.style.setProperty('opacity','0.5');
  p.mark('');
  assert.equal(ordinary.clicks,0);
  assert.equal(v.muted,true);
  assert.equal(v.style.getPropertyValue('opacity'),'0.5');
}
{
  const p=new Player(), main=p.videos[0], ad=new Video(p,true);
  p.videos.push(ad);
  p.mark('ad-showing');
  const f=fixture('www.youtube.com',[p]);
  assert.equal(main.playbackRate,1);
  assert.equal(main.muted,false);
  assert.equal(ad.playbackRate,8);
  assert.equal(ad.muted,true);
  f.document.emit('yt-navigate-start');
  assert.equal(ad.playbackRate,1);
  assert.equal(ad.muted,false);
  assert.equal(f.timers.size,0);
  assert(!p.observer);
  f.document.emit('yt-navigate-finish');
  assert.equal(ad.playbackRate,8);
  ad.playbackRate=1.5;
  f.window.emit('pagehide');
  assert.equal(ad.playbackRate,1.5);
  assert.equal(ad.muted,false);
  f.document.emit('playing',ad);
  assert.equal(ad.muted,false);
  f.window.emit('pageshow');
  assert.equal(ad.muted,true);
  p.mark('');
  assert.equal(ad.muted,false);
}
{
  const f=fixture('www.youtube.com',[]), p=new Player(), v=p.videos[0];
  p.mark('ad-showing');
  f.players.push(p);
  f.document.emit('loadstart',v);
  assert.equal(v.muted,true);
  const replacement=new Video(p);
  p.videos=[replacement];
  f.document.emit('play',replacement);
  assert.equal(v.muted,false);
  assert.equal(replacement.muted,true);
  p.isConnected=false;
  f.tick();
  assert.equal(replacement.muted,false);
  assert(!p.observer);
  assert.equal(f.timers.size,0);
}
{
  const f=fixture(), p=f.players[0], v=p.videos[0];
  p.mark('ad-showing');
  f.tick(36000);
  assert.equal(v.muted,false);
  assert.equal(f.timers.size,0);
  f.document.emit('playing',v);
  assert.equal(v.muted,false);
  p.mark('');
  p.mark('ad-showing');
  assert.equal(v.muted,true);
}
console.log('PASS YouTube ad evidence, skip visibility, no shared-video seek or speed change, mute ownership, separate ad video, navigation, teardown and timeout');
