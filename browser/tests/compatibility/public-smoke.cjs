// Compare a public homepage with and without Zap’s page filters. One anonymous GET
// per entry. Chromium stays offline. No sign-in, follow-up requests, script
// execution from a site, screenshots, extracts, profiles or uploaded files.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const extension=path.resolve(__dirname,'../../dist/chromium');
// Exercise the packaged page code with its default options and no bridge or
// storage. Worker startup, DNR and site pauses have dedicated offline suites.
const filters=['policy','web-protection','preferences','articles','media-player']
  .map(name=>fs.readFileSync(path.join(extension,name+'.js'),'utf8')).join('\n');
const pages=[
  'https://www.w3.org/',
  'https://developer.mozilla.org/en-US/',
  'https://www.python.org/',
  'https://www.wikipedia.org/',
  'https://www.theguardian.com/international',
  'https://www.pbs.org/',
  'https://www.bbc.com/',
  'https://www.npr.org/'
];
const fixture='https://sample.test/';
const sample='<!doctype html><title>Test</title><script>window.siteScriptRan=true</script><main><h1>Home</h1>'+
  '<nav><a href="/one">One</a> <a href="/two">Two</a> <a href="/three">Three</a></nav>'+
  '<section style="height:1200px"></section></main>';
const csp="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
const maxBytes=3*1024*1024;
async function load(url) {
  if (url===fixture) return {body:sample};
  const controller=new AbortController();
  const limit=setTimeout(()=>controller.abort(),10000);
  try {
    const response=await fetch(url,{signal:controller.signal,redirect:'manual',credentials:'omit',
      headers:{accept:'text/html','user-agent':'ZapCompatibility/1.0 (+https://github.com/IcarusMoth/Zap)'}});
    if (response.status!==200) return {skip:'HTTP '+response.status};
    if (!/^text\/html\b/i.test(response.headers.get('content-type')||'')) return {skip:'Non-HTML response'};
    const chunks=[];
    let bytes=0;
    for await (const chunk of response.body) {
      bytes+=chunk.length;
      if (bytes>maxBytes) return {skip:'Response exceeds size limit'};
      chunks.push(chunk);
    }
    return {body:Buffer.concat(chunks)};
  } catch {return {skip:'Public endpoint unavailable'};}
  finally {controller.abort();clearTimeout(limit);}
}

async function measure(context,url,body,protectedPage) {
  const page=await context.newPage();
  try {
    if (protectedPage) await page.addInitScript({content:filters});
    let sent=false;
    await page.route('**/*',route=>{
      const request=route.request();
      if (sent || !request.isNavigationRequest() || request.url()!==url) return route.abort();
      sent=true;
      return route.fulfill({body,headers:{'content-type':'text/html; charset=utf-8',
        'cache-control':'no-store','content-security-policy':csp,'referrer-policy':'no-referrer'}});
    });
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:6500});
    if (protectedPage) await page.evaluate(()=>{
      const style=document.createElement('style');
      style.textContent=ZapPolicy.appearance(location.hostname,[]);
      document.documentElement.append(style);
      ZapWeb.start(ZapPrefs.defaults);
      ZapMedia.start(ZapPrefs.defaults);
      ZapArticles.start();
    });
    // Confirm that the real rule set hides a known ad slot.
    await page.evaluate(()=>{
      const marker=document.createElement('div');
      marker.id='zap-compatibility-probe';
      marker.setAttribute('data-ad-unit-id','test');
      marker.style.cssText='width:2px;height:2px;position:fixed;top:0';
      document.body.append(marker);
    });
    await page.waitForTimeout(300);
    return await page.evaluate(()=>{
      const visible=el=>el.getClientRects().length>0 && getComputedStyle(el).visibility!=='hidden';
      const marker=document.getElementById('zap-compatibility-probe');
      const locked=[document.documentElement,document.body].some(el=>['hidden','clip'].includes(getComputedStyle(el).overflowY));
      return {
        siteScriptRan:window.siteScriptRan===true,
        blocked:!!document.querySelector('#challenge-running,#cf-challenge-running,form#challenge-form') ||
          /access denied|just a moment|verify you are human|captcha/i.test(document.title),
        probe:marker && getComputedStyle(marker).display==='none',
        links:Array.from(document.links).slice(0,300).filter(visible).length,
        main:Array.from(document.querySelectorAll('main,[role="main"]')).some(visible),
        scroll:!locked && document.documentElement.scrollHeight>innerHeight+40,
        reader:!!document.querySelector('dialog[open][data-zap-reader]')
      };
    });
  } finally {await page.close();}
}

function compare(before,after) {
  if (before.blocked || before.links<3 || before.probe!==false) return 'Unavailable baseline';
  if (!after.probe) return 'Probe remained visible';
  if (after.reader) return 'Reader opened on homepage';
  if (before.main && !after.main) return 'Main content disappeared';
  if (after.links<before.links/2) return 'Navigation links disappeared';
  if (before.scroll && !after.scroll) return 'Scrolling lost';
  return 'Passed';
}
async function main() {
  const live=process.argv.includes('--public');
  const browser=await chromium.launch({channel:'chromium',headless:true,
    args:['--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
  const rows=[];
  try {
    const context=await browser.newContext({offline:true,serviceWorkers:'block'});
    for (const url of [fixture,...(live?pages:[])]) {
      const label=url===fixture?'Offline control':new URL(url).hostname;
      const {body,skip}=await load(url);
      if (skip) {rows.push([label,'Skipped',skip]);continue;}
      let before,after;
      try {
        before=await measure(context,url,body,false);
        after=await measure(context,url,body,true);
      } catch (error) {
        if (url===fixture) throw error;
        rows.push(before ? [label,'Failed','Protected page did not settle'] :
          [label,'Skipped','Baseline did not settle']);
        continue;
      }
      const result=compare(before,after);
      if (url===fixture) {
        assert.equal(before.siteScriptRan || after.siteScriptRan,false);
        assert.equal(result,'Passed');
        assert.equal(compare({...before,blocked:true},after),'Unavailable baseline');
        assert.equal(compare(before,{...after,links:0}),'Navigation links disappeared');
        assert.equal(compare(before,{...after,reader:true}),'Reader opened on homepage');
        assert.equal(compare(before,{...after,scroll:false}),'Scrolling lost');
      } else {
        if (result==='Unavailable baseline') rows.push([label,'Skipped',result]);
        else if (result==='Passed') rows.push([label,'Passed','Ad probe hidden and layout retained']);
        else rows.push([label,'Failed',result]);
      }
    }
  } finally {await browser.close();}
  if (!live) {console.log('PASS offline homepage control and comparison guards');return;}
  const count=value=>rows.filter(row=>row[1]===value).length;
  console.log('## Public homepage checks\n');
  console.log('Each static homepage was tested offline with and without the packaged page filters. Site scripts and additional requests were blocked.\n');
  console.log('| Site | Result | Check |\n|---|---|---|');
  for (const row of rows) console.log('| '+row.join(' | ')+' |');
  console.log('\n'+count('Passed')+' passed, '+count('Skipped')+' skipped, '+count('Failed')+' failed.');
  if (count('Skipped')===pages.length) console.log('No public baseline was available for this run.');
  if (count('Failed')) process.exitCode=1;
}
main().catch(()=>{console.error('The offline compatibility harness failed.');process.exitCode=1;});
