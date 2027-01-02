// Offline package checks. Optional second argument verifies a public signed web feed.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {generateKeyPairSync,sign}=require('node:crypto');
const root=path.resolve(process.argv[2]);
const load=name=>require(path.join(root,name));
const read=name=>fs.readFileSync(path.join(root,name));
const manifest=load('manifest.json');
assert.equal(manifest.browser_specific_settings.gecko.id,'web-android@zap.mobile');
assert.ok(manifest.browser_specific_settings.gecko_android.strict_min_version);
assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions,
  {required:['none'],optional:['browsingActivity']});
assert.deepEqual(manifest.permissions.sort(),['alarms','declarativeNetRequest','storage']);
for (const file of [...manifest.background.scripts,...manifest.content_scripts.flatMap(c=>c.js)]) {
  assert.doesNotMatch(read(file).toString(),/sendNativeMessage|connectNative|contextMenus/);
}
assert.ok(read('web-protection.js').equals(fs.readFileSync(path.join(__dirname,'../../browser/src/web-protection.js'))));
assert.match(read('mobile.js').toString(),/permissions\.request\(\{data_collection:\['browsingActivity'\]/);
const sets=manifest.declarative_net_request.rule_resources;
const rules=sets.filter(s=>s.id.startsWith('delivery') && s.enabled).flatMap(s=>load(s.path));
assert.ok(rules.length>24000 && rules.length+load('playback.json').length<=30000);
assert.ok(rules.every(r=>r.action.type==='block' && r.condition.excludedResourceTypes.includes('main_frame')));
assert.ok(rules.some(r=>r.condition.urlFilter==='||blocked.zap.invalid^'));
const now=Math.floor(Date.now()/1000);
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const pin=publicKey.export({type:'spki',format:'der'}).subarray(-32);
const raw={Schema:1,Repository:'IcarusMoth/Zap',Channel:'web',Published:now,Version:String(now),
  Hosts:['ad.example.com','trap.example.com'],Markers:['article-banner'],Notice:'Fixture credit. '.repeat(8)};
function signed(change={},bad=false) {
  const payload=Buffer.from(JSON.stringify({...raw,...change}));
  const signature=sign(null,payload,privateKey);
  if (bad) signature[0]^=1;
  return Buffer.from(JSON.stringify({Payload:payload.toString('base64'),Signature:signature.toString('base64')}));
}
load('policy.js');load('feed.js');load('web-protection.js');load('preferences.js');
async function main() {
  const verified=await ZapFeed.verify(signed(),pin,now);
  assert.deepEqual(verified.hosts,raw.Hosts);
  for (const malformed of [
    signed({},true), signed({Channel:'app'}), signed({Repository:'example/other'}),
    signed({Hosts:['localhost']}), signed({Hosts:['duplicate.com','duplicate.com']}),
    signed({Hosts:['with-path.example.com/fake']}), signed({Hosts:['login.example.com']}),
    signed({Markers:['<script>']}), signed({Version:'2'}), Buffer.alloc(330001)
  ]) await assert.rejects(ZapFeed.verify(malformed,pin,now));
  await assert.rejects(ZapFeed.verify(signed(),pin,now+864001));
  await assert.rejects(ZapFeed.verify(signed(),pin,now-3601));
  if (process.argv[3]) {
    const feed=await ZapFeed.verify(fs.readFileSync(process.argv[3]),read('web-filter.pub'));
    console.log('PASS signed web feed',feed.hosts.length,'hosts',feed.markers.length,'reader markers');
  }
  console.log('PASS package, delivery rules, signatures, bounds, malformed and expired feeds');
  const data={},messages=[];
  let fresh=verified,downloads=0,started,granted=false,host=true,dynamic=[],writes=0;
  const event={addListener(){}};
  global.ZapFeed={...ZapFeed,download:async()=>{downloads++;return fresh;}};
  global.browser={
    runtime:{getManifest:()=>manifest,getURL:n=>'moz-extension://test/'+n,id:'test',
      onMessage:{addListener(fn){messages.push(fn);}},onStartup:{addListener(fn){started=fn;}},onInstalled:event},
    alarms:{onAlarm:event,get:async()=>({})},
    declarativeNetRequest:{getDynamicRules:async()=>dynamic,updateDynamicRules:async({addRules,removeRuleIds})=>{
      dynamic=dynamic.filter(r=>!removeRuleIds.includes(r.id)).concat(addRules);writes++;
    }},
    permissions:{contains:async q=>q.data_collection?granted:host,onAdded:event,onRemoved:event},
    storage:{local:{
      get:async keys=>Object.fromEntries([].concat(keys).map(k=>[k,data[k]])),
      set:async values=>Object.assign(data,values),remove:async keys=>[].concat(keys).forEach(k=>delete data[k])
    },onChanged:event}
  };
  load('android.js');
  await started();
  assert.deepEqual(data.readerMarkers,raw.Markers);
  assert.ok(dynamic.some(r=>r.condition.requestDomains?.includes('trap.example.com')));
  assert.ok(dynamic.some(r=>r.action.type==='modifyHeaders'));
  const count=writes;
  await started();
  assert.equal(writes,count);assert.equal(downloads,1);
  fresh={...verified,version:String(now-1)};
  data.mobileFeedCheck=0;
  await started();
  assert.equal(data.webFeed.version,verified.version);
  const message={kind:'preference',key:'gpc',value:false};
  const popup={id:'test',url:browser.runtime.getURL('sponsor.html')};
  assert.equal(messages[0](message,{...popup,url:'https://example.com/'}),false);
  assert.equal(messages[0]({...message,value:'false'},popup),false);
  assert.ok((await messages[0](message,popup)).ok);
  assert.ok(!dynamic.some(r=>r.action.type==='modifyHeaders'));
  data.webFeed={...verified,version:String(now-864001)};
  await started();
  assert.ok(!data.webFeed && !data.readerMarkers && !dynamic.some(r=>r.condition.requestDomains));
  console.log('PASS rules, authenticated changes, refresh throttling, rollback prevention and expiry');
  load('sponsor-background.js');
  assert.equal((await ZapSponsors.refresh()).mode,'off');
  data.mobileSkips={paid:true,creator:true,community:false};
  assert.deepEqual(await ZapSponsors.refresh(),{desktop:'both',mode:'off',permission:''});
  data.mobileSkips.community=true;
  assert.equal((await ZapSponsors.refresh()).permission,'activity');
  granted=true;host=false;
  assert.equal((await ZapSponsors.refresh()).permission,'host');
  host=true;
  assert.equal((await ZapSponsors.refresh()).mode,'both');
  data.mobileSkips.creator=false;
  assert.equal((await ZapSponsors.refresh()).mode,'on');
  data.mobileSkips={creator:true,community:true};
  assert.equal((await ZapSponsors.refresh()).mode,'selfpromo');
  granted=false;
  assert.equal((await ZapSponsors.refresh()).mode,'off');
  console.log('PASS chapter categories, explicit community opt-in, Firefox permissions and revocation');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
