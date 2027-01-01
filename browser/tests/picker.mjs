import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src = file => readFileSync(new URL('../src/' + file + '.js',import.meta.url),'utf8');
const handlers = new Map();
const calls = [];
let choose, root, target, matches, reads = 0, observe, scan;
let frames = [], slot = null;
class Element {
  constructor(localName) {
    this.localName = localName;
    this.children = [];
    this.classList = [];
    this.events = {};
    this.style = {
      getPropertyValue:()=>'',getPropertyPriority:()=>'',
      setProperty(key,value){this[key]=value;}
    };
    this.id = '';
    this.isConnected = true;
  }
  attachShadow() {root = new Element('shadow-root');return root;}
  appendChild(el) {this.children.push(el);el.parentElement=this;}
  get firstElementChild() {return this.children[0] || null;}
  setAttribute() {}
  addEventListener(event, callback) {this.events[event] = callback;}
  getRootNode() {return document;}
  getBoundingClientRect() {return {width:210,height:68,x:10,y:15,bottom:83,top:15};}
  closest(query) {return query.includes('.ad-slot') && this===slot ? this : this.parentElement?.closest(query) || null;}
  matches(query) {return query.includes('img[src]') && ['iframe','img'].includes(this.localName);}
  querySelector() {return null;}
  querySelectorAll(query){return query.includes('img[src]') ? this.children : [];}
  remove() {this.isConnected = false;root = null;}
}
const document = {
  readyState:'complete',
  documentElement: new Element('html'),
  createElement:tag=>new Element(tag),
  querySelectorAll(selector) {
    if (selector.includes('.ad-slot')) return slot ? [slot] : [];
    if (selector.includes('img[src]')) return slot ? slot.children : [];
    if (selector==='iframe[src]') return frames;
    reads++;
    return selector === 'aside#promo' ? Array(matches).fill(target) : [];
  }
};
const context = vm.createContext({
  document, Element, HTMLElement: Element, URL, innerWidth:1080, innerHeight:900,
  window:{addEventListener:(k,v)=>handlers.set(k,v),removeEventListener:k=>handlers.delete(k)},
  location:{hostname:'test.example'},performance:{now:()=>541},
  setTimeout:(cb,ms)=>{ if(ms===250)scan=cb;return 1; },clearTimeout:()=>{},
  MutationObserver:class {constructor(cb){observe=cb;}observe(){}disconnect(){}},
  chrome: {runtime:{id:'abc', onMessage:{addListener(fn){choose=fn;}},
    sendMessage:async msg=>{calls.push(msg);return {ok:true,selector:msg.selector,sources:msg.sources||[]};}}}
});
vm.runInContext(src('policy'),context);
vm.runInContext(src('content'),context);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function find(title,node=root) {
  return node.textContent===title ? node : node.children.map(n=>find(title,n)).filter(Boolean)[0];
}
function click(node,isTrusted = true){return node.events.click({isTrusted,stopPropagation(){}});}
async function select(isTrusted=true,frame=false,connected=true) {
  target = new Element('aside');
  target.id = 'promo';
  target.isConnected = connected;
  handlers.get('contextmenu')({target,isTrusted});
  choose({kind:'choose',frame,frameHost:'ads.frame.example'},{id:'abc'});
  await tick();
}
const saves = () => calls.filter(c=>c.kind==='save');
const undos = () => calls.filter(c=>c.kind==='undo');
const detects = () => calls.filter(c=>c.kind==='detect');
assert.equal(reads,0);
assert.equal(calls[0].kind,'load');
matches = 1;
await select(false);
assert(!find('Undo'));
assert.equal(reads,0);
await select(true,true);
assert(!find('Undo'));
handlers.get('keydown')({key:'Escape'});
assert.equal(root,null);
await select(true,false,false);
assert.equal(saves().length,0);
matches = 2;
await select();
assert(!find('Undo'));
assert.equal(saves().length,0);
matches = 1;
await select();
assert(find('Undo'));
assert.equal(saves().length,1);
assert.equal(saves()[0].selector,'aside#promo');
await click(find('Undo'),false);
assert.equal(undos().length,0);
await click(find('Undo'));
assert.equal(root,null);
assert.equal(undos().length,1);
const frame = new Element('iframe');
frame.src = 'https://ads.frame.example/private?id=sensitive';
frames=[frame,frame];
await select(true,true);
assert.equal(saves().length,1);
frames=[frame];
await select(true,true);
assert.equal(saves().length,2);
assert.equal(saves().at(-1).sources[0].role,'sub_frame');
assert.equal(frame.style.display,'none');
await click(find('Undo'));
assert.equal(frame.style.display,'');
slot=new Element('div');
slot.classList=['ad-slot'];
const image = new Element('img');
image.src='https://ads.discovery.example/private?id=sensitive';
slot.appendChild(image);
const nearby = new Element('img');
nearby.src='https://ads.unrelated.example/stock.png';
observe([{type:'childList',addedNodes:[slot,nearby]}]);
scan();
await tick();
assert.equal(detects().length,1);
assert.equal(detects()[0].sources.length,1);
assert.equal(detects()[0].sources[0].host,'ads.discovery.example');
observe([{type:'attributes',target:slot}]);
scan();
assert.equal(detects().length,1);
image.src='https://site.example/api/ads/private?sensitive';
observe([{type:'attributes',target:slot}]);
scan();
assert.equal(detects().length,2);
assert.equal(detects().at(-1).sources[0].prefix,'/api/ads/');
assert(!/private|sensitive|unrelated/.test(JSON.stringify(calls)));
console.log('PASS automatic Zap, Undo, frame, stale-item and dynamic slot discovery safeguards');

// A delayed background reply must not cost the first render. When the
// migration has not completed, wait for the authoritative pause decision.
for (const [prefs,expected] of [
  [{readerPausesV1:[]},1],
  [{readerPausesV1:['other.test']},1],
  [{readerPausesV1:['publisher.test']},0],
  [{readerPausesV1:[], 'articleOff:publisher.test':true},0],
  [{},0]
]) {
  let starts=0;
  const site = 'publisher.test';
  const fixture = vm.createContext({
    URL, location:{hostname:site}, window:{addEventListener(){}},
    ZapArticles:{start(){starts++;}},
    browser:{
      runtime:{getManifest:()=>({background:{service_worker:'background.js'}}),
        onMessage:{addListener(){}},sendMessage:()=>new Promise(()=>{})},
      storage:{local:{get:async keys=>{
        assert.deepEqual([...keys],['readerPausesV1','articleOff:'+site]);
        return prefs;
      }}}
    }
  });
  vm.runInContext(src('policy'),fixture);
  vm.runInContext(src('content'),fixture);
  await tick();
  assert.equal(starts,expected);
}
console.log('PASS reader startup before a delayed worker reply, pause, opt-out and first-run safeguards');
