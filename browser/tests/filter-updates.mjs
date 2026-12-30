// Browser sync with no profile, native installation or network.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const source = name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
const copy = data=>JSON.parse(JSON.stringify(data));
const filters = {version:'1780000000',exact:['ads.updated.org'],suffix:['newlylisted.net'],
  removedExact:['ads.removed.org'],removedSuffix:['removed.net']};
const base = {ok:true,rows:['block\tpublisher.org\thttps\tads.removed.org\timage\t'],
  blocked:['ads.learned.org'],allowed:{'ads.updated.org':0}};

for(const engine of ['chrome','browser']) {
  const storage={}, sent=[], events=[], reads=[];
  let response, dynamic=[], disabled=[], fail=false;
  const dnr={
    getEnabledRulesets:async()=>['delivery','playback'],
    getDisabledRuleIds:async()=>disabled.slice(),
    updateStaticRules:async op=>{
      assert.equal(op.rulesetId,'delivery');
      if(op.disableRuleIds) {
        events.push('disable');
        disabled.push(...op.disableRuleIds);
      } else {
        events.push('enable');
        disabled=disabled.filter(id=>!op.enableRuleIds.includes(id));
      }
    },
    getDynamicRules:async()=>copy(dynamic),
    updateDynamicRules:async op=>{
      if(fail) throw Error('Rejected');
      events.push('dynamic');
      dynamic=dynamic.filter(r=>!op.removeRuleIds.includes(r.id)).concat(copy(op.addRules));
      for(const rule of dynamic) rule.condition.requestDomains?.reverse();
    }
  };
  const api={
    runtime:{getURL:path=>path,sendNativeMessage:async(name,msg)=>{
      sent.push(copy(msg));
      if(!response) throw Error('Offline');
      return copy(response);
    }},
    storage:{local:{get:async()=>copy(storage),set:async diff=>Object.assign(storage,copy(diff))}},
    declarativeNetRequest:dnr,action:{setBadgeText:async()=>{}}
  };
  const context=vm.createContext({[engine]:api,URL,fetch:async path=>{
    reads.push(path);
    if(path==='known.txt') return {text:async()=> 'a.net\nads.removed.org\nother.org\n'};
    if(path==='filter-map.json') return {json:async()=>[[99,['removed.net','first.org','second.org']]]};
    throw Error('unexpected network');
  }});
  vm.runInContext(source('policy.js'),context);
  vm.runInContext(source('sharing.js'),context);
  const sharing=context.ZapSharing.create(api,context.ZapPolicy,()=>{});
  const check=async reply=>{
    response=reply;
    await sharing.check(async()=>{});
    return sharing.status();
  };
  dynamic=copy(context.ZapPolicy.allowRules('paused.org',1));
  assert.equal(await check({...base,filters}),'Shared rules synced');
  assert.deepEqual(sent.at(-1),{v:1,edits:[]});
  assert.deepEqual(events,['dynamic','disable']);
  assert.deepEqual(disabled,[3,4,99]);
  assert.equal(dynamic.filter(r=>r.priority===100).length,2);
  assert.equal(dynamic.filter(r=>r.priority===200).length,2);
  assert.equal(dynamic.filter(r=>r.priority===3).length,2);
  assert.equal(dynamic.filter(r=>r.priority===2).length,1);
  const automatic=dynamic.filter(r=>r.priority===1);
  assert.equal(automatic.length,4);
  for(const rule of automatic){
    const c=rule.condition;
    assert.equal(rule.action.type,'block');
    assert.deepEqual(c.excludedResourceTypes,['main_frame']);
    if(c.urlFilter) assert.match(c.urlFilter,/^\|https?:\/\/ads\.updated\.org\^$/);
    else assert.equal(c.domainType,'thirdParty');
  }
  assert.deepEqual(automatic.flatMap(r=>r.condition.requestDomains||[]).sort(),
    ['first.org','newlylisted.net','second.org']);
  const reuse={...base,filters:{version:filters.version,unchanged:true}};
  assert.equal(await check(reuse),'Shared rules synced');
  assert.equal(await check({...base,filters:{...reuse.filters,exact:null,suffix:null,
    removedExact:null,removedSuffix:null}}),'Shared rules synced');
  assert.deepEqual(sent.at(-1),{v:1,edits:[],filterVersion:filters.version});
  assert.equal(reads.length,2);
  assert.equal(events.length,2);
  assert.deepEqual(storage.sharedSnapshot.filters,filters);
  for(const bad of [{version:'123',unchanged:true},{...filters,version:'not-seconds'},
    {...filters,suffix:['api.github.com']},{...filters,exact:['*.bad.com']},
    {...filters,exact:['https://bad.com']},{...filters,exact:['invalid']},
    {...filters,suffix:['org']},{...filters,suffix:['co.uk']},{...filters,exact:'site.com'},
    {...filters,exact:filters.removedExact},{...filters,suffix:['dup.net','dup.net']},
    {...filters,unknown:true},{...filters,exact:Array(4097).fill('unused.net')}]){
    assert.equal(await check({...base,filters:bad}),'Check filtering · Retrying');
  }
  assert.equal(await check(null),'Sync unavailable · Open Zap');
  assert.equal(events.length,2);
  assert.deepEqual(storage.sharedSnapshot.filters,filters);
  // Restore a missing replacement, then return to an older native host.
  dynamic=dynamic.filter(r=>!r.condition.requestDomains?.includes('first.org'));
  assert.equal(await check(reuse),'Shared rules synced');
  assert(dynamic.some(r=>r.condition.requestDomains?.includes('first.org')));
  assert.equal(await check(base),'Shared rules synced');
  assert.deepEqual(events.slice(-2),['enable','dynamic']);
  assert.deepEqual(disabled,[]);
  assert(!dynamic.some(r=>r.priority===1));
  assert(dynamic.some(r=>r.priority===2));
  assert.equal(await check(reuse),'Check filtering · Retrying');
  assert(!('filterVersion' in sent.at(-1)));
  fail=true;
  assert.equal(await check({...base,filters}),'Check filtering · Retrying');
  assert.deepEqual(disabled,[]);
  fail=false;
  dnr.MAX_NUMBER_OF_DYNAMIC_RULES=110;
  assert.equal(await check({...base,filters}),'Some rules exceed browser limits');
  assert(!dynamic.some(r=>r.priority===1));
  assert(dynamic.some(r=>r.priority===2));
  assert.deepEqual(disabled,[]);
  dnr.MAX_NUMBER_OF_DYNAMIC_RULES=5000;
  await check({...base,filters});
  assert.equal(await check({...base,filters:null}),'Shared rules synced');
  assert.deepEqual(disabled,[]);
  console.log('PASS',engine,'desktop deltas, snapshot reuse, priorities, group repair, limits and rollback');
}
