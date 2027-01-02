// Isolated browser clients with one test-only native messaging directory.
// The native child has a temporary HOME for all shared rule data.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ext = path.resolve(__dirname,'../dist/chromium');
const binary=path.resolve(__dirname,'../../.build/combined/Zap.app/Contents/MacOS/ZapDNS');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'zap-context-'));
const local=path.join(root,'Library/Application Support/Zap');
const id='ifclpfiecmlbgiiedlnekcppeilhlnaj';
const contexts=[];
async function open(name) {
  const profile=path.join(root,name);
  fs.mkdirSync(path.join(profile,'NativeMessagingHosts'),{recursive:true});
  const launcher=path.join(root,'host');
  fs.writeFileSync(launcher,'#!/bin/sh\nexport HOME='+JSON.stringify(root)+'\nexec '+JSON.stringify(binary)+' "$@"\n',{mode:0o700});
  const manifest={name:'com.zap.desktop',description:'Zap temporary integration check',path:launcher,
    type:'stdio',allowed_origins:['chrome-extension://'+id+'/']};
  fs.writeFileSync(path.join(profile,'NativeMessagingHosts/com.zap.desktop.json'),JSON.stringify(manifest));
  const ctx = await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,
    env:{...process.env,HOME:root}, args:['--disable-extensions-except='+ext,'--load-extension='+ext,
    '--disable-background-networking','--disable-sync']});
  contexts.push(ctx);
  const w=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:10000});
  assert.equal(new URL(w.url()).hostname,id);
  await w.evaluate(async()=>{await edits;await chrome.runtime.sendNativeMessage('com.zap.desktop',{v:1,edits:[]});});
  assert(fs.existsSync(path.join(local,'.share.lock')));
  return w;
}
async function refresh(w){
  const result=await w.evaluate(async()=>{
    await edits;
    await sharing.check(updatePlayerScripts);
    return {status:sharing.status(),rules:await chrome.declarativeNetRequest.getDynamicRules(),
      css:(await chrome.storage.local.get('hidden:publisher.org'))['hidden:publisher.org']||[],
      pack:await chrome.declarativeNetRequest.getEnabledRulesets(),
      scripts:(await chrome.scripting.getRegisteredContentScripts()).length};
  });
  assert.equal(result.status,'Shared rules synced');
  return result;
}
(async()=>{
  const a=await open('first'),b=await open('second');
  const site='publisher.org', name='adverts.deliverysite.org';
  const entry={scheme:'https',host:name,role:'image',prefix:''};
  const pathRule={scheme:'https',host:'static.deliverysite.org',role:'script',prefix:'/ads/'};
  await a.evaluate(async ([site,entry,pathRule])=>{
    await learn(site,[entry,pathRule]);
    await chrome.storage.local.set({['hidden:'+site]:['aside.promo']});
  },[site,entry,pathRule]);
  await refresh(a);
  assert.equal(fs.readFileSync(path.join(local,'shared-hosts.txt'),'utf8'),name+'\n');
  let test=await refresh(b);
  assert.deepEqual(test.css,['aside.promo']);
  assert.equal(test.rules.filter(r=>r.priority===2).length,2);
  assert.equal(test.rules.filter(r=>r.priority===3).length,2);
  assert(test.rules.every(r=>!r.condition.urlFilter?.includes('static.') || r.condition.initiatorDomains?.[0]===site));
  // Simulate interrupted installation, stale dynamic rules and script removal.
  await b.evaluate(async()=>{
    const dnr=chrome.declarativeNetRequest;
    await dnr.updateEnabledRulesets({disableRulesetIds:['delivery','playback']});
    await dnr.updateDynamicRules({removeRuleIds:(await dnr.getDynamicRules()).map(r=>r.id)});
    await chrome.scripting.unregisterContentScripts();
  });
  test=await refresh(b);
  assert.deepEqual(test.pack.sort(),['delivery','playback']);assert.equal(test.scripts,3);assert.equal(test.rules.filter(r=>r.id>=1000000 || r.id<800000).length,4);
  assert(test.rules.some(r=>r.action.requestHeaders?.some(h=>h.header==='Sec-GPC' && h.value==='1')));
  assert(await a.evaluate(async()=> (await ZapNetwork.change('cookies',false)).shared));
  await refresh(b);
  assert.equal(await b.evaluate(async()=> (await chrome.storage.local.get('zapOptions')).zapOptions.cookies),false);
  assert(await b.evaluate(async()=> (await ZapNetwork.backup('save')).ok));
  assert(await a.evaluate(async()=> (await ZapNetwork.change('cookies',true)).shared));
  assert(await b.evaluate(async()=> (await ZapNetwork.backup('restore')).ok));
  await refresh(a);
  assert.equal(await a.evaluate(async()=> (await chrome.storage.local.get('zapOptions')).zapOptions.cookies),false);
  fs.writeFileSync(path.join(local,'exceptions.txt'),name+'\n');
  fs.writeFileSync(path.join(local,'learned-dns.txt'),'ads.requestsite.org\n');
  test=await refresh(b);
  assert.equal(test.rules.filter(r=>r.action.type==='allow'&&r.condition.urlFilter.endsWith(name+'^')).length,2);
  assert.equal(test.rules.filter(r=>r.priority===3&&r.condition.urlFilter.endsWith('ads.requestsite.org^')).length,2);
  const match=host=>b.evaluate(async host=>{
    const dnr=chrome.declarativeNetRequest;
    const {matchedRules}=await dnr.testMatchOutcome({url:'https://'+host+'/creative.png',type:'image',initiator:'https://publisher.org'});
    const rules=await dnr.getDynamicRules();
    return matchedRules.map(m=>rules.find(r=>r.id===m.ruleId)?.action.type).filter(action=>action!=='modifyHeaders');
  },host);
  assert.deepEqual(await match(name),['allow']);
  assert.deepEqual(await match('child.'+name),[]);
  assert.deepEqual(await match('ads.requestsite.org'),['block']);
  const now=Math.floor(Date.now()/1000);
  fs.writeFileSync(path.join(local,'exceptions.txt'),name+' '+(now+1000)+'\n');
  await refresh(b);
  assert.deepEqual(await match(name),['allow']);
  fs.writeFileSync(path.join(local,'exceptions.txt'),name+' '+(now-1)+'\n');
  await refresh(b);
  assert.deepEqual(await match(name),['block']);
  await a.evaluate(async ([site,entry])=>{
    await removeSelector(site,'aside.promo');
    await disableSources(site,[entry]);
  },[site,entry]);
  await refresh(a);
  fs.writeFileSync(path.join(local,'exceptions.txt'),'');
  test=await refresh(b);
  assert.deepEqual(test.css,[]);
  assert.equal(test.rules.filter(r=>r.condition.urlFilter?.includes(name)).length,0);
  assert.equal(test.rules.filter(r=>r.priority===2).length,1);
  assert.equal(fs.readFileSync(path.join(local,'shared-hosts.txt'),'utf8'),'');
  console.log('PASS two real Chromium profiles with ZapDNS, selective sharing, exceptions, DNS learning, Undo, static, dynamic and player repair');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
  for(const ctx of contexts) await ctx.close();
  fs.rmSync(root,{recursive:true,force:true});
});
