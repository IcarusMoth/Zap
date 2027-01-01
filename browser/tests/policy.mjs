import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const load = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const event = () => ({ addListener(handler) { this.run = handler; } });
const plain = obj => JSON.parse(JSON.stringify(obj));
let count = 0;
function check(q) {assert(q); count++;}
for (const variant of ['chrome','browser']) {
  const data = {}, writes = [], actions = [], injected = [], removed = [], posts = [];
  let dynamic = [], failNext = false, reads = 0, skips = 0;
  const base = variant === 'chrome' ? 'chrome-extension://abc/' : 'moz-extension://abc/';
  const api = {
    runtime: {id:'abc', getURL: name=>base+name, onInstalled:event(), onStartup:event(), onMessage:event(),
      getManifest:()=>({background:variant==='chrome'?{service_worker:'background.js'}:{scripts:['background.js']}})},
    contextMenus: {removeAll: async()=>{}, create:o=>actions.push(o), onClicked:event()},
    declarativeNetRequest: {
      getDynamicRules: async()=>{reads++;return dynamic;},
      async updateDynamicRules(op) {
        if (failNext) {failNext = false; throw new Error('test rejection');}
        dynamic = [...dynamic.filter(r=>!op.removeRuleIds.includes(r.id)),...op.addRules];
      }
    },
    tabs: {get:async()=>({url:'https://site.example/'}),sendMessage:async(...args)=>posts.push(args)},
    storage: {local:{
      get: async k=>{if (k.startsWith('ignored:')) skips++;return {[k]:data[k]};},
      set: async obj=>{writes.push(obj);Object.assign(data,obj);},
      remove: async k=>{delete data[k];}
    }},
    scripting: {insertCSS:async params=>injected.push(params), removeCSS:async params=>removed.push(params)}
  };
  const context = vm.createContext({[variant]:api,URL,fetch:async url=>{
    assert.equal(url,base+'known.txt');
    return {text:async ()=>'ads.builtin.example\n'};
  }});
  vm.runInContext(load('policy.js'),context);
  vm.runInContext(load('background.js'),context);
  const p = context.ZapPolicy;
  const sender = {id:'abc',url:'https://site.example/secret?token=value',tab:{id:42},frameId:0,documentId:'doc'};
  const popup = {id:'abc',url:base+'popup.html'};
  const send = (msg,src=sender) => new Promise(resolve=>api.runtime.onMessage.run(msg,src,resolve));
  const panel = msg => send({site:'site.example',...msg},popup);

  check(p.host(sender.url)==='site.example');
  for(const bad of ['file:///test','chrome://extensions','about:blank','data:123','javascript:void(0)']) check(p.host(bad)===null);
  for(const bad of ['body','div','input#email','a#foo body','div#one,body','div#abc{color:red}', 'section#tracking122334','div#secret','img#d74834abc2de','div[id]']) check(!p.validSelector(bad));
  for(const good of ['section#leaderboard','div.slot > a.promo > img','aside.sidebar > div > span.badge','div.slot.top']) check(p.validSelector(good));
  check(!p.appearance('bad-youtube.com',[]).includes('ytd-'));
  check(p.appearance('m.youtube.com',[]).includes('ytd-ad-slot-renderer'));
  await api.runtime.onInstalled.run();
  check(actions.length===1 && actions[0].title==='Zap ad');
  api.contextMenus.onClicked.run({menuItemId:'zap-choose',frameId:17,frameUrl:'https://ads.frame.example/secret?id=22'},{id:42});
  assert.deepEqual(plain(posts[0]),[42,{kind:'choose',frame:true,frameHost:'ads.frame.example'},{frameId:0}]);
  check((await send({kind:'load'})).ok && injected[0].css.includes('ins.adsbygoogle'));
  if (variant==='chrome') {
    assert.deepEqual(plain(writes),[{readerPausesV1:[]}]);
    writes.length=0;
  }
  check(injected[0].origin==='USER' && injected[0].target.tabId===42);
  check((await send({kind:'canChoose'})).ok && !writes.length);
  check(!(await send({kind:'save',selector:'body'})).ok);
  check(!(await send({kind:'save',selector:'div.ad'},{...sender,frameId:5})).ok);
  check(!(await send({kind:'pause',value:true})).ok);
  check(!(await send({kind:'save',selector:'div.ad'},{...sender,id:'forged'})).ok);
  check(!writes.length && !dynamic.length);
  const save = {kind:'save',selector:'div.my-ad',site:'wrong.example'};
  await Promise.all([send(save),send(save)]);
  check(writes.length===1 && !JSON.stringify(writes).includes('token'));
  assert.deepEqual(plain(data),{'hidden:site.example':['div.my-ad'],
    ...(variant==='chrome'?{readerPausesV1:[]}:{})});
  check((await panel({kind:'pause',value:true})).paused && dynamic.length===2);
  if (variant==='chrome') assert.deepEqual(plain(data.readerPausesV1),['site.example']);
  check(dynamic.every(r=>r.priority>1 && r.action.type==='allowAllRequests' &&
    r.condition.resourceTypes[0]==='main_frame' && r.condition.urlFilter.endsWith('://site.example^')));
  const prior=injected.length;
  check((await send({kind:'load'})).paused && prior===injected.length);
  const pausedWrites=writes.length;
  check((await send(save)).paused && writes.length===pausedWrites);
  await panel({kind:'pause',value:true,site:'other.example'});
  check(new Set(dynamic.map(r=>r.id)).size===4);
  failNext=true;
  check(!(await panel({kind:'pause',value:false})).ok);
  if (variant==='chrome') assert.deepEqual(plain(data.readerPausesV1),['other.example','site.example']);
  check((await panel({kind:'state'})).paused);
  check(!(await panel({kind:'pause',value:false})).paused && dynamic.length===2);
  check((await panel({kind:'state',site:'other.example'})).paused);
  check((await send({kind:'load'})).ok && injected.at(-1).css.includes('div.my-ad'));
  check(!(await panel({kind:'remove',selector:'div.my-ad'})).rules.length);
  assert.deepEqual(plain(data),variant==='chrome'?{readerPausesV1:['other.example']}:{});
  const site='site.example';
  for (const blocked of ['localhost','192.168.0.1','test.lan','stuff.local','login.example','pay.example','intranet.corp']) {
    check(!p.learnableSite(blocked));
  }
  check(p.learnableSite(site));
  for (const path of ['/api/v3/ads/','/native-ads/','/assets/advertisements/']) {
    const value=p.source(site,'https://cdn.example'+path+'123?secret','image');
    check(value.prefix===path && p.ruleSource(p.sourceRule(site,value,11)).prefix===path);
  }
  for (const url of ['data:image/png;base64,abc', 'blob:https://ads.example.com/id',
      'https://site.example/api/advertisements-archive/file', 'https://site.example/assets/ordinary/file']) {
    check(p.source(site,url,'image')===null);
  }
  const src=p.source(site, 'https://ads.example.org/secret/?id=123#data','image');
  const shared=p.source(site,'https://site.example/api/ads/newthing?token=foo','sub_frame');
  assert.deepEqual(plain(src),{scheme:'https',host:'ads.example.org',prefix:'',role:'image'});
  assert.deepEqual(plain(shared),{scheme:'https',host:site,prefix:'/api/ads/',role:'sub_frame'});
  for (const bad of ['file:///ads/', 'http://localhost/ads/', 'https://ads.local/example',
     'http://ads.192.168.0.1/ads/', 'https://ads.login.example/foo',
     'https://cdn.shared.example/photo.jpg', 'https://adobe.com/photo',
     'https://site.example/home', 'https://u:p@ads.host.example/',
     'https://ads.aaaaaaaaaaaaaaaaaaaaaaaa.example/']) check(!p.source(site,bad,'image'));
  check(!p.validSource(site,{...src,role:'main_frame'}));
  check(!p.validSource(site,{...src,prefix:'/private/'}));
  const detect={kind:'detect',sources:[src,shared,src,{...src,host:'ads.builtin.example'},
    {...src,host:'google.com'}, {...src,role:'xmlhttprequest'}]};
  check(!(await send(detect,{...sender,frameId:7})).ok);
  check(!(await send(detect,{...sender,id:'bogus'})).ok);
  const priorReads=reads, priorSkips=skips;
  const learned=await Promise.all([send(detect),send(detect)]);
  check(learned[0].added===2 && learned[1].added===0);
  check(reads===priorReads && skips===priorSkips+1);
  failNext=true;
  const retry={kind:'detect',sources:[{...src,host:'ads.retry.example'}]};
  check(!(await send(retry)).ok);
  check((await panel({kind:'state'})).learned.length===2 && reads===priorReads);
  const blocked=dynamic.filter(r=>r.action.type==='block');
  check(blocked.length===2 && !/secret|token|newthing/.test(JSON.stringify(dynamic)));
  check(blocked.every(r=>r.condition.initiatorDomains[0]===site && r.condition.resourceTypes.length===1));
  check(blocked[0].condition.urlFilter==='|https://ads.example.org^');
  check(blocked[1].condition.urlFilter==='|https://site.example/api/ads/');
  check((await panel({kind:'state'})).learned.length===2);
  check(!(await panel({kind:'state', site:'other.example'})).learned.length);
  check((await panel({kind:'pause',value:true})).paused);
  check((await send(detect)).paused);
  check(!(await panel({kind:'pause',value:false})).paused);
  const disabled=await panel({kind:'disable',src});
  check(disabled.learned.length===1 && disabled.skipped.length===1);
  check((await send(detect)).added===0);
  check((await panel({kind:'restore',src})).learned.length===2);
  failNext=true;
  check(!(await panel({kind:'disable',src})).ok);
  check(!(await panel({kind:'state'})).skipped.length);
  const saved=await send({kind:'save',selector:'aside.promo',sources:[{...src,role:'media'},src]});
  check(saved.ok && saved.selector==='aside.promo' && saved.sources.length===1);
  check((await panel({kind:'state'})).learned.length===3);
  check((await send({kind:'undo',selector:saved.selector,sources:saved.sources})).ok);
  check(removed.length===1 && removed[0].css==='aside.promo{display:none!important}');
  const restored=await panel({kind:'state'});
  check(!restored.rules.length && restored.learned.length===2 && restored.skipped.length===1);
  check(!(await send({kind:'save',selector:null,sources:[]})).ok);
  vm.runInContext('catalog = null',context);
  check((await panel({kind:'state'})).learned.length===2);
  check(!(await send({kind:'detect',sources:Array(18).fill(src)})).ok);
}
console.log('PASS',count,'menu, authorization, CSS, learning, Undo, persistence and pause checks on both API fixtures');
