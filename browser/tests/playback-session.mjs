import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=name=>readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8');
const origin='https://www.paramountplus.com';
const valid={id:'own',url:origin+'/video/test',frameId:0,tab:{id:9,url:origin+'/video/test'}};
for (const engine of ['chrome','browser','safari']) {
  let listen, paused=false, count=0, now=100000, approved=false;
  const api={runtime:{id:'own',onMessage:{addListener:f=>{listen=f;}},sendNativeMessage:async(name,msg)=>{
    assert.equal(name,'com.zap.desktop');
    assert.equal(JSON.stringify(msg),'{"v":1,"playback":true}');
    ++count;
    return {ok:approved};
  }}};
  if (engine!=='safari') api.declarativeNetRequest={};
  vm.runInNewContext(source('playback-background'),{[engine==='chrome'?'chrome':'browser']:api,URL,
    Date:{now:()=>now},indexRules:async()=>({pauses:new Set(paused?['www.paramountplus.com']:[])})});
  const request=async(extra={})=>new Promise(resolve=>{
    assert.equal(listen({kind:'playerActive'},{...valid,...extra},r=>resolve(r.ok)),true);
  });
  for(const input of [{id:'other'},{url:'https://www.paramountplus.com.example/test'},
      {url:'http://www.paramountplus.com/'},{url:'https://cbs.com.evil/'},{frameId:2},
      {tab:{id:1,incognito:true}},{tab:{id:4,url:'https://example.net/'}},{tab:null}]) {
    assert.equal(await request(input),false);
  }
  if (engine!=='safari') {
    paused=true;
    assert.equal(await request(),false);
    paused=false;
  }
  assert.equal(count,0);
  assert.equal(await request(),false);
  approved=true;
  assert.deepEqual(await Promise.all([request(),request()]),[true,true]);
  assert.equal(count,2);
  now+=1000;
  assert.equal(await request(),true);
  assert.equal(count,2);
  now+=45000;
  assert.equal(await request(),true);
  assert.equal(count,3);
}
for (const enabled of [true,false]) {
  const listeners={}, window={addEventListener:(name,f)=>{listeners[name]=f;}};
  window.top=window;
  let timer, sends=0, now=0;
  class HTMLMediaElement {isConnected=true; readyState=1;}
  const ZapOptions={compatibility:false};
  vm.runInNewContext(source('playback-session'),{window,HTMLMediaElement,ZapOptions,Date:{now:()=>now},location:{origin},chrome:{runtime:{
    sendMessage:async m=>{assert.equal(JSON.stringify(m),'{"kind":"playerActive"}');sends++;return {ok:enabled};}
  }},setTimeout:(f,ms)=>{timer={f,ms};return timer;},clearTimeout:()=>{timer=null;}});
  await new Promise(r=>setImmediate(r));
  assert.equal(sends,1);
  assert.equal(timer.ms,enabled?45000:1500);
  const tick=timer.f;timer=null;await tick();
  assert.equal(sends,2);
  assert.equal(!!timer,enabled);
  listeners.pagehide();
  assert.equal(timer,null);
  listeners.pageshow({persisted:true});
  await new Promise(r=>setImmediate(r));
  assert.equal(sends,3);
  const event={type:'stalled',isTrusted:true,target:new HTMLMediaElement()};
  listeners.stalled(event);
  ZapOptions.compatibility=true;
  listeners.stalled({...event,isTrusted:false});
  listeners.error({...event,type:'error'});
  assert.equal(sends,3);
  listeners.stalled(event);
  listeners.stalled(event);
  await new Promise(r=>setImmediate(r));
  assert.equal(sends,4);
  assert.equal(!!timer,enabled);
  now+=30001;
  event.target.error={code:2};
  listeners.error({...event,type:'error'});
  assert.equal(sends,5);
  now+=30001;
  listeners.pagehide();
  listeners.stalled(event);
  assert.equal(sends,5);
}
console.log('PASS playback sender, origin, pause, consent, coalescing, retry, renewal and page exit');
