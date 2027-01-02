// Use Chromium's compiled matcher in a temporary profile. No test request
// leaves the browser. Supply a different staged Chromium folder if needed.
const {chromium}=require('playwright');
const {mkdtempSync,rmSync,readFileSync,writeFileSync,cpSync,mkdirSync,renameSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const assert=require('node:assert/strict');
const ext=resolve(process.argv[2] || join(__dirname,'../dist/chromium'));
const read=name=>readFileSync(join(ext,name),'utf8');
const [removed]=read('known.txt').trim().split('\n');
const [[id,[root,sibling]]]=JSON.parse(read('filter-map.json'));
const home=mkdtempSync(join(tmpdir(),'zap-delta-'));
const fixture=process.argv[3];
const updates=join(home,'Library/Application Support/Zap/Updates');
(async()=>{
  if(fixture){
    cpSync(join(fixture,'Updates'),updates,{recursive:true});
    const hosts=join(home,'profile/NativeMessagingHosts');
    mkdirSync(hosts,{recursive:true});
    const name='com.zap.desktop', launcher=join(home,'host');
    const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
    writeFileSync(launcher,'#!/bin/sh\nexport HOME='+quote(home)+'\nexec '+quote(join(fixture,'ZapDNS'))+' "$@"\n',{mode:0o700});
    writeFileSync(join(hosts,name+'.json'),JSON.stringify({name,type:'stdio',path:launcher,
      description:'Disposable filter test',allowed_origins:['chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/']}));
  }
  const ctx=await chromium.launchPersistentContext(join(home,'profile'),{
    channel:'chromium',headless:true,env:{...process.env,HOME:home},offline:true,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-background-networking','--disable-sync']
  });
  try {
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker',{timeout:12000});
    const result=await worker.evaluate(async({removed,root,sibling,native})=>{
      await edits;
      await chrome.storage.local.remove('sharedSnapshot');
      const dnr=chrome.declarativeNetRequest;
      const filters={version:'1780000010',exact:['ads.freshslot.org'],suffix:['freshnetwork.org'],
        removedExact:[removed],removedSuffix:[root]};
      let reply={ok:true,rows:[],allowed:{},blocked:[],filters};
      const calls=[];
      const bridge=ZapSharing.create({
        declarativeNetRequest:dnr,storage:chrome.storage,action:chrome.action,alarms:chrome.alarms,
        runtime:{getURL:name=>chrome.runtime.getURL(name),sendNativeMessage:async(name,msg)=>{
          const data=native ? await chrome.runtime.sendNativeMessage(name,msg) : reply;
          calls.push([msg.filterVersion??null,data.filters?.version,!!data.filters?.unchanged]);
          return data;
        }}
      },ZapPolicy,()=>{});
      const match=async(host,type='image',site='publisher.org')=>{
        const {matchedRules}=await dnr.testMatchOutcome({
          url:'https://'+host+'/banner',type,initiator:'https://'+site});
        const headers=new Set((await dnr.getDynamicRules()).filter(r=>r.action.type==='modifyHeaders').map(r=>r.id));
        return matchedRules.filter(r=>r.rulesetId!=='_dynamic' || !headers.has(r.ruleId)).map(r=>r.rulesetId);
      };
      const step=async()=>{
        await bridge.check(async()=>{});
        return {status:bridge.status(),disabled:await dnr.getDisabledRuleIds({rulesetId:'delivery'}),
          exact:await match(removed),root:await match('img.'+root),sibling:await match('img.'+sibling),
          added:await match('ads.freshslot.org'),other:await match('other.ads.freshslot.org'),
          third:await match('ad.freshnetwork.org'),first:await match('ad.freshnetwork.org','image','freshnetwork.org'),
          navigation:await match('ad.freshnetwork.org','main_frame')};
      };
      const update=await step();
      reply={...reply,filters:{version:filters.version,unchanged:true}};
      const again=await step();
      reply={...reply,filters:null};
      globalThis.testReset=step;
      return {update,again,calls};
    },{removed,root,sibling,native:!!fixture});
    const {update,again,calls}=result;
    assert(calls[0][1]);
    assert.deepEqual(calls,[[null,calls[0][1],false],[calls[0][1],calls[0][1],true]]);
    if(fixture) renameSync(join(updates,'filters.json'),join(updates,'old.json'));
    const reset=await worker.evaluate(()=>testReset());
    assert.deepEqual(update,again);
    assert.equal(update.status,'Shared rules synced');
    assert.deepEqual(update.disabled.sort((a,b)=>a-b),[1,2,id]);
    for(const field of ['exact','root','other','first','navigation']) assert.deepEqual(update[field],[]);
    for(const field of ['added','third','sibling']) assert.deepEqual(update[field],['_dynamic']);
    assert.deepEqual(reset.disabled,[]);
    for(const field of ['exact','root','sibling']) assert.deepEqual(reset[field],['delivery']);
    assert.deepEqual(reset.added,[]);
    assert.deepEqual(reset.third,[]);
    console.log('PASS Chromium exact and third-party filter updates, sibling coverage and rollback',
      fixture?'with signed native fixture':'with mock bridge');
  } finally {
    await ctx.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>rmSync(home,{recursive:true,force:true}));
