// Exercise the worker with a fresh in-memory extension profile. No native
// host, public network, browser installation or timers are needed.
'use strict';
const assert=require('node:assert/strict');
require('../src/web-protection.js');
require('../src/preferences.js');
require('../src/policy.js');

function event() {
  const listeners=[];
  return {
    addListener(fn){ listeners.push(fn); },
    fire(arg){ return Promise.all(listeners.map(fn=>fn(arg))); }
  };
}
const storage={}, alarms=new Map(), nativeMessages=[];
const foreign=id=>({id,priority:1,action:{type:'block'},condition:{requestDomains:['other.test']}});
const otherDynamic=[799999,800400,810000].map(foreign);
const otherSession=[800000,809999,810016].map(foreign);
let dynamic=[...otherDynamic,foreign(800399)], session=otherSession.slice();
let installs=0, failInstall=false, offline=false;
function update(old,{removeRuleIds=[],addRules=[]}) {
  const next=old.filter(rule=>!removeRuleIds.includes(rule.id)).concat(addRules);
  assert.equal(new Set(next.map(rule=>rule.id)).size,next.length,'unique rule IDs');
  return structuredClone(next);
}
const api=globalThis.chrome={
  storage:{local:{
    async get(keys){
      return structuredClone(Object.fromEntries([].concat(keys)
        .filter(key=>Object.hasOwn(storage,key)).map(key=>[key,storage[key]])));
    },
    async set(obj){ Object.assign(storage,structuredClone(obj)); },
    async remove(keys){ for(const key of [].concat(keys)) delete storage[key]; }
  }},
  runtime:{
    onInstalled:event(),onStartup:event(),getManifest:()=>({version:'1.0'}),
    async sendNativeMessage(name,msg){
      assert.equal(name,'com.zap.desktop');
      nativeMessages.push(structuredClone(msg));
      if (offline) throw Error('Offline');
      return {ok:true,preferences:{...storage.zapOptions,...msg.preferences}};
    }
  },
  alarms:{onAlarm:event(),async create(name,{when}){ alarms.set(name,when); }},
  tabs:{onRemoved:event()},
  declarativeNetRequest:{
    async getDynamicRules(){ return structuredClone(dynamic); },
    async getSessionRules(){ return structuredClone(session); },
    async updateDynamicRules(changes){
      if (failInstall) throw Error('DNR rejected');
      installs++;
      dynamic=update(dynamic,changes);
    },
    async updateSessionRules(changes){ session=update(session,changes); }
  }
};
require('../src/network.js');
const net=globalThis.ZapNetwork;
const owned=()=>dynamic.filter(r=>r.id>=800000 && r.id<800400);
const temp=()=>session.filter(r=>r.id>=810000 && r.id<810016);
const threats=()=>owned().filter(r=>r.priority===5);
const version=Math.floor(Date.now()/1000);
const feed={version,hosts:Array.from({length:801},(_,i)=>'bad'+i+'.test'),markers:['marker']};
const site='publisher.test', host='ads.media.test';
const item={reason:'player-error',type:'media',host};
const src=ZapPolicy.source(site,'https://'+host+'/clip.mp4','media');
const entries=src=>new Map([[1,{src}]]);
const recover=tab=>net.recover(site,item,tab,entries(src));

(async()=>{
  await api.runtime.onInstalled.fire();
  assert.deepEqual(storage.zapOptions,ZapPrefs.defaults);
  assert.deepEqual(owned(),ZapWeb.networkRules().map((r,i)=>({...r,id:800000+i})));
  await api.runtime.onStartup.fire();
  assert.equal(installs,1,'avoid redundant rewrites');
  dynamic=dynamic.filter(r=>r.id!==800000);
  await net.apply();
  assert.equal(installs,2,'repair a missing owned rule');
  await net.apply({web:feed});
  assert.deepEqual(threats().map(r=>r.condition.requestDomains.length),[400,400,1]);
  assert.deepEqual(threats().flatMap(r=>r.condition.requestDomains),feed.hosts);
  assert.ok(threats().every(r=>r.action.type==='block'));
  assert.deepEqual(storage.readerMarkers,feed.markers);
  await net.apply({web:{...feed,version:version+1,hosts:['bad.test','localhost']}});
  assert.deepEqual(threats(),[]);
  await net.apply({web:{...feed,version:version+2,hosts:Array(8001).fill('bad.test')}});
  assert.deepEqual(threats(),[]);
  for(const date of [version-900000,version+5000]){
    await net.apply({web:feed});
    await net.apply({web:{...feed,version:date}});
    assert.deepEqual(threats(),[]);
    assert.equal(storage.webFeed,undefined);
    assert.equal(storage.readerMarkers,undefined);
  }
  await net.apply({web:feed});
  console.log('PASS startup repair, reserved IDs, feed validation and bounded rule chunks');

  const before=structuredClone({storage,dynamic});
  for(const [key,value] of [['unknown',true],['__proto__',true],['gpc','true']])
    await assert.rejects(net.change(key,value),/Setting/);
  failInstall=true;
  await assert.rejects(net.change('gpc',false),/DNR rejected/);
  await assert.rejects(net.apply({web:{...feed,version:version+3}}),/DNR rejected/);
  assert.deepEqual({storage,dynamic},before);
  assert.deepEqual(nativeMessages,[]);
  failInstall=false;
  offline=true;
  assert.deepEqual(await net.change('gpc',false),{ok:true,shared:false});
  assert.deepEqual(storage.pendingPrefs,{gpc:false});
  assert.ok(!owned().some(r=>r.action.type==='modifyHeaders'));
  offline=false;
  await net.apply({preferences:{gpc:true}});
  assert.equal(storage.zapOptions.gpc,false,'unsent local setting wins');
  assert.deepEqual(nativeMessages.at(-1),{v:1,preferences:{gpc:false}});
  assert.deepEqual(storage.pendingPrefs,{});
  assert.deepEqual(await net.change('gpc',true),{ok:true,shared:true});
  assert.deepEqual(dynamic.filter(r=>r.id<800000 || r.id>=800400),otherDynamic);
  console.log('PASS DNR failure rollback, queued settings and native retry');

  for(const bad of [null,{}, {...item,reason:'error'}, {...item,type:'script'}, {...item,host:'ads.other.test'},
      {...item,host:null},{...item,host:'localhost'},{...item,host:'https://'+host+'/path'}])
    assert.deepEqual(await net.recover(site,bad,1,entries(src)),{ok:false});
  for(const tab of [-1,1.2,NaN,'1',null,undefined]) assert.deepEqual(await recover(tab),{ok:false});
  for(const invalid of [null,new Map(),entries({...src,role:'image'}),entries({...src,prefix:'/ads/'}),
      entries({...src,scheme:'blob'})])
    assert.deepEqual(await net.recover(site,item,1,invalid),{ok:false});
  assert.deepEqual(await net.recover(host,item,1,entries(src)),{ok:false});
  assert.deepEqual(session,otherSession);
  assert.equal(alarms.size,0);
  const now=Date.now();
  assert.deepEqual(await Promise.all([recover(42),recover(42)]),[{ok:true},{ok:false}]);
  assert.deepEqual(temp(),[{id:810000,priority:4,action:{type:'allow'},condition:{
    tabIds:[42],initiatorDomains:[site],resourceTypes:['media'],urlFilter:'|https://'+host+'^'
  }}]);
  const [name,when]=[...alarms.entries()][0];
  assert.ok(when>=now+120000 && when<=Date.now()+120000);
  const attempts=await Promise.all(Array.from({length:18},(_,i)=>recover(100+i)));
  assert.equal(attempts.filter(r=>r.ok).length,15);
  assert.equal(temp().length,16);
  assert.equal(alarms.size,16);
  await api.alarms.onAlarm.fire({name:'unrelated'});
  await api.tabs.onRemoved.fire(999);
  await net.apply();
  assert.equal(temp().length,16);
  await api.alarms.onAlarm.fire({name});
  await net.apply(); // Wait for the worker's serialized expiry task.
  assert.equal(temp().length,15);
  assert.ok(temp().every(r=>!r.condition.tabIds.includes(42)));
  assert.deepEqual(await recover(42),{ok:true});
  await api.tabs.onRemoved.fire(42);
  await net.apply();
  assert.equal(temp().length,15);
  assert.ok(temp().every(r=>!r.condition.tabIds.includes(42)));
  await net.change('compatibility',false);
  assert.deepEqual(await recover(42),{ok:false});
  assert.deepEqual(session,otherSession);
  await net.change('compatibility',true);
  assert.deepEqual(await recover(42),{ok:true});
  await net.apply({preferences:{compatibility:false}});
  assert.deepEqual(session,otherSession);
  console.log('PASS scoped media recovery, invalid hints, tab caps, timed expiry, tab close and opt-out');
  await assert.rejects(net.backup('delete'),/Backup/);
  await net.backup('save');
  assert.deepEqual(nativeMessages.at(-1),{v:1,backup:'save'});
  storage.pendingPrefs={compatibility:true};
  await net.backup('restore');
  assert.deepEqual(nativeMessages.at(-1),{v:1,backup:'restore'});
  assert.equal(storage.pendingPrefs,undefined);
  console.log('PASS validated backup requests and stale preference cleanup');
})().catch(error=>{console.error(error);process.exitCode=1;});
