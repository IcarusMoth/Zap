// Test an older WebKit that rejects a custom header with a synchronous error.
'use strict';
const assert=require('node:assert/strict');
const handlers=[], storage={}, callbacks=[];
const event=()=>({addListener(fn){callbacks.push(fn);}});
let saved=[], headerSupport=false;
const version=String(Math.floor(Date.now()/1000));
globalThis.browser={
  storage:{local:{
    get:async()=>structuredClone(storage), set:async changes=>Object.assign(storage,changes),
    remove:async keys=>keys.forEach(k=>delete storage[k])}},
  declarativeNetRequest:{
    async getDynamicRules(){return saved.slice();},
    updateDynamicRules({addRules,removeRuleIds}) {
      if(!headerSupport && addRules.some(r=>r.action.type==='modifyHeaders')) throw Error('unsupported');
      saved=saved.filter(r=>!removeRuleIds.includes(r.id)).concat(addRules);
      return Promise.resolve();
    }},
  runtime:{id:'zap-test',getURL:s=>'extension://zap-test/'+s,onMessage:{addListener(fn){handlers.push(fn);}},
    onStartup:event(),onInstalled:event(),
    async sendNativeMessage(){return {ok:true,web:{version,markers:['sample-wall'],hosts:['bad.sample.org']}};}},
  alarms:{onAlarm:event(),get:async()=>null,create(){}}
};
for (const name of ['web-protection','preferences','policy']) require('../browser/src/'+name+'.js');
require('./web-safari.js');
const sender={url:'extension://zap-test/sponsor.html',id:'zap-test'};
const change=(key,value)=>new Promise(resolve=>{
  const did=handlers[0]({kind:'preference',key,value},sender,resolve);
  if (!did) resolve(null);
});
(async()=>{
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(storage.networkState.rejected,['GPC header']);
  assert(saved.some(r=>r.condition.requestDomains?.includes('bad.sample.org')));
  assert(saved.some(r=>r.condition.domainType==='thirdParty'));
  assert.equal(await change('untrusted',true),null);
  assert((await change('cookies',false)).ok);
  assert.equal(storage.zapOptions.cookies,false);
  headerSupport=true;
  assert((await change('gpc',true)).ok);
  assert(saved.some(r=>r.action.requestHeaders?.[0].header==='Sec-GPC'));
  await change('gpc',false);
  assert(!saved.some(r=>r.action.type==='modifyHeaders'));
  assert.equal(saved.length,new Set(saved.map(r=>r.id)).size);
  console.log('PASS Safari header failure isolation, cached web data, permissions and independent toggles');
})().catch(e=>{console.error(e);process.exitCode=1;});
