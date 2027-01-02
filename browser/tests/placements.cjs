// No external sites or page data. Reproduce late overlays and inline ads on
// unrelated hosts. A banner size or the word "ads" alone is never a verdict.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({channel:'chromium',headless:true});
  try {
    for (const width of [390,1280]) {
      const ctx=await browser.newContext({viewport:{width,height:800}});
      const page=await ctx.newPage(), errors=[];
      page.setDefaultTimeout(3000);
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:
        '<!doctype html><style>.qx{position:fixed;inset:0;z-index:5}main{min-height:3600px}</style>'+
        '<main><article><h1>How to disable your ad blocker</h1><p>Article about blocking ads.</p>'+
        '<figure><img id="photo" width=300 height=250 alt="Article illustration"></figure></article></main>'}));
      const visit=async url=>{
        await page.goto('https://'+url);
        for(const file of ['policy','web-protection'])
          await page.addScriptTag({path:path.join(__dirname,'../src',file+'.js')});
        await page.evaluate(()=>{
          window.events=[];window.presses=0;
          document.addEventListener('click',()=>window.presses++);
          ZapWeb.start({compatibility:location.pathname!=='/off',onAction:type=>events.push(type)});
        });
      };
      const insert=html=>page.evaluate(html=>document.body.insertAdjacentHTML('beforeend',html),html);
      const seen=async (selector,on)=>page.locator(selector).first().waitFor({state:on?'visible':'hidden'});
      const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
      const counter=()=>page.evaluate(()=>window.presses);
      await visit('daily.example/story');
      await insert('<div class="qx"><div><span></span></div></div>');
      await settle();
      await page.evaluate(()=>{
        document.body.style.overflow='hidden';
        document.querySelector('main').inert=true;
        document.querySelector('.qx span').innerHTML='<h2>Please turn off your ad\u200b <b>blo</b>cker</h2><button>Disable</button><button>Continue</button>';
        document.querySelector('button').focus();
      });
      await seen('.qx',false);
      await page.evaluate(()=>document.querySelector('.qx').style.display='flex');
      await seen('.qx',false);
      assert.equal(await counter(),0);
      assert.ok(await page.evaluate(()=>{
        scrollTo(0,430);
        return scrollY>0 && !document.querySelector('main').inert && events.includes('compatibility');
      }));
      await page.evaluate(()=>document.querySelector('.qx').innerHTML='<h2>Sign in</h2><input type=password>');
      await seen('.qx',true);
      assert.equal(await page.evaluate(()=>document.body.style.overflowY),'hidden');
      await visit('regional.example/news');
      for(const html of [
        '<div role="alertdialog">We detected an ad blocker <button>Disable</button></div>',
        '<div class="qx">Ad blocker detected. Support our reporting.<button>Allow ads</button><span>Member login</span></div>',
        '<div class="qx">Ad blocker detected. <button>Allow ads</button><button>Login</button></div>',
        '<div class="qx"><h2>Support our journalism</h2><button>Allow ads on this site</button></div>',
        '<div class="qx"><h3>Support independent news</h3><button>Allow ads for this publication</button></div>',
        '<div class="qx"><h2>Vous utilisez un bloqueur de publicité</h2><button>Désactiver</button></div>',
        '<div class="qx"><h2>Bitte deaktivieren Sie Ihren Werbeblocker</h2></div>',
        '<dialog open><h2>Ad blocker detected</h2><button>Disable</button></dialog>',
        '<div style="position:fixed;inset:0"><button aria-label="Turn off ad blocking"></button></div>'
      ]){
        await insert('<section id="wrap">'+html+'</section>');
        await seen('#wrap > *',false);
        assert.equal(await counter(),0);
        await page.evaluate(()=>document.getElementById('wrap').remove());
      }
      await page.evaluate(()=>{
        const e=document.createElement('aside');e.className='qx';document.body.append(e);
        e.attachShadow({mode:'open'});
      });
      await settle();
      await page.evaluate(()=>document.querySelector('aside').shadowRoot.innerHTML=' \n <h2>It looks like your ad blocker is on</h2><button>Allow ads</button>');
      await seen('aside',false);
      await visit('events.example/delayed');
      await insert('<section id="delayed" class="qx" style="visibility:hidden">'+
        '<h2>We noticed you are using an ad blocker</h2><button>Allow ads</button><a href="/session">Login</a></section>');
      await settle();
      await page.evaluate(()=>document.querySelector('#delayed').style.visibility='visible');
      await page.waitForFunction(()=>document.querySelector('#delayed').style.display==='none');
      await page.evaluate(()=>{
        document.documentElement.style.overflow='hidden';
        document.body.style.overflow='hidden';
      });
      await page.waitForFunction(()=>[document.body,document.documentElement].every(n=>getComputedStyle(n).overflowY==='auto'));
      await insert('<aside id="tray" role="dialog" style="position:fixed;bottom:0;width:98%;height:165px">'+
        'Privacy choices<button>Settings</button><iframe title="Preferences" height=40></iframe></aside>');
      await page.evaluate(()=>{
        document.querySelector('#tray button').focus();
        document.documentElement.style.overflow=document.body.style.overflow='hidden';
      });
      await page.waitForFunction(()=>[document.body,document.documentElement].every(n=>getComputedStyle(n).overflowY==='auto'));
      await seen('#tray button',true);
      assert.equal(await counter(),0);
      await page.evaluate(()=>{
        document.querySelector('#tray').setAttribute('aria-modal','true');
        document.body.style.overflowY='hidden';
      });
      await settle();
      assert.equal(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
      await visit('events.example/credentials');
      await insert('<div class="qx">Ad blocker detected. Please allow ads</div>');
      await seen('.qx',false);
      await insert('<section role="dialog" id="payment"><h2>Payment</h2><input type="password"></section>');
      await page.evaluate(()=>document.body.style.overflowY='hidden');
      await settle();
      await seen('#payment',true);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
      for (const [handler,offset] of [['window',0],['document',360]]) {
        await visit('publishing.example/'+handler);
        await page.evaluate(y=>window.scrollTo(0,y),offset);
        await settle();
        await page.evaluate(([target,y])=>{
          window.resets=0;
          document.body.style.overflow='hidden';
          document.body.style.top=-y+'px';
          window[target].onscroll=()=>{
            if (scrollY!==y) {
              window.resets++;
              window.scrollTo(0,y);
            }
          };
        },[handler,offset]);
        await insert('<section class="qx"><h2>Turn off your ad blocker</h2><button>Allow ads</button></section>'+
          '<div id="inner" style="overflow:auto;height:80px"><div style="height:730px"></div></div>');
        await seen('.qx',false);
        await page.mouse.wheel(0,530);
        await page.waitForFunction(y=>window.resets>0 && window.scrollY>y+200,offset);
        await settle();
        assert.ok(await page.evaluate(y=>scrollY>y+200,offset));
        await page.evaluate(()=>{document.querySelector('#inner').scrollTop=150;});
        await settle();
        assert.equal(await page.evaluate(()=>document.querySelector('#inner').scrollTop),150);
        for (const y of [1600,950,offset,1130]) {
          await page.evaluate(y=>scrollTo(0,y),y);
          await settle();await settle();
          assert.equal(await page.evaluate(()=>scrollY),y);
        }
        await insert('<section role="dialog" aria-modal="true" id="access"><h2>Account</h2><input type=password></section>');
        await seen('#access',true);
        await settle();
        await page.evaluate(()=>{
          const dialog=document.querySelector('#access');
          dialog.replaceWith(dialog.cloneNode(true));
          document.body.style.overflow='hidden';
          scrollTo(0,700);
        });
        await page.waitForTimeout(500);
        await seen('#access',true);
        await settle();await settle();
        assert.equal(await page.evaluate(()=>scrollY),offset);
        assert.equal(await page.evaluate(()=>getComputedStyle(document.body).overflowY),'hidden');
        await page.evaluate(()=>document.querySelector('#access').remove());
        await page.waitForFunction(()=>scrollY===1130 && getComputedStyle(document.body).overflowY==='auto');
        await settle();
        await page.mouse.wheel(0,250);
        await page.waitForFunction(()=>scrollY>1250);
        await settle();
        assert.ok(await page.evaluate(()=>scrollY>1250));
        assert.equal(await counter(),0);
      }
      await visit('press.example/delayed');
      await page.evaluate(()=>{
        window.onscroll=()=>{if (scrollY) setTimeout(()=>scrollTo(0,0),32);};
      });
      await insert('<div class="qx"><h2>Ad blocker detected</h2><button>Disable</button></div>');
      await seen('.qx',false);
      await page.evaluate(()=>scrollTo(0,750));
      await page.waitForTimeout(250);
      assert.equal(await page.evaluate(()=>scrollY),750);
      await page.keyboard.press('Home');
      await page.waitForTimeout(250);
      assert.equal(await page.evaluate(()=>scrollY),0);
      await page.evaluate(()=>history.pushState({},'','/next-story'));
      await page.evaluate(()=>scrollTo(0,450));
      await page.waitForTimeout(250);
      assert.equal(await page.evaluate(()=>scrollY),0);
      await visit('local.example/early-dialog');
      await page.evaluate(()=>{
        document.body.style.overflow='hidden';
        window.onscroll=()=>scrollTo(0,0);
      });
      await insert('<div class="qx">Turn off your ad blocker<button>Disable</button></div>');
      await seen('.qx',false);
      await insert('<section role="dialog" aria-modal="true" id="early"><input type=password></section>');
      await page.waitForFunction(()=>getComputedStyle(document.body).overflowY==='hidden');
      await page.evaluate(()=>document.querySelector('#early').remove());
      await page.waitForFunction(()=>getComputedStyle(document.body).overflowY==='auto');
      await page.mouse.wheel(0,440);
      await page.waitForFunction(()=>scrollY>200);
      await settle();
      assert.ok(await page.evaluate(()=>scrollY>200));
      await visit('unrelated.example/app');
      await page.evaluate(()=>window.onscroll=()=>scrollTo(0,0));
      await page.mouse.wheel(0,720);
      await settle();await settle();
      assert.equal(await page.evaluate(()=>scrollY),0);
      await visit('events.example/replace-text');
      await insert('<div class="qx"><h2> </h2><button>Continue</button></div>');
      await settle();
      await page.evaluate(()=>document.querySelector('.qx h2').firstChild.data='Turn off your ad blocker');
      await seen('.qx',false);
      assert.equal(await counter(),0);
      await page.evaluate(()=>document.querySelector('main').outerHTML='<div id="app">Independent app</div>');
      await insert('<div id="notice" class="qx"><h2>Ad blocking detected</h2><button>Disable</button></div>');
      await seen('#notice',false);
      await visit('newsroom.example/news');
      for (const html of [
        '<h2>Sign in</h2><p>Ad blocker detected</p><input type=password>',
        '<h2>Login</h2><p>Ad blocker detected</p><a href="/login">Login</a>',
        '<h2>Payment details</h2><p>Turn off ad blocking</p>',
        '<h2>Cookie preferences</h2><button>Allow ads on this site</button>',
        '<h2>Verify your identity</h2><p>Turn off your ad blocker.</p>',
        '<h2>Advertise with us</h2><button>Contact us</button>',
        '<h2>Security options</h2><button>Continue without disabling security</button>',
        '<h2>Understanding your ad blocker</h2><button>More information</button>',
        '<h3>Support guide</h3>Allow ads for this publication<button>Next page</button>',
        '<h2>About this story</h2><button>Next</button><button>Close</button>',
        '<article>Ad blocker detected. Disable it</article>'
      ]){
        await insert('<section class="qx">'+html+'</section>');
        await settle();await seen('.qx',true);
        await page.evaluate(()=>document.querySelector('.qx').remove());
      }
      await seen('main article',true);await seen('#photo',true);
      assert.equal(await counter(),0);
      await visit('another.example/off');
      await insert('<div role=dialog>Turn off ad blocking</div>');
      await settle();await seen('[role=dialog]',true);
      await visit('science.example/review');
      await insert('<div class="sponsored-header" id="partner"><h2>Reviews</h2>'+
        '<a href="https://partner.example" id="brand"><img width=90 height=30></a></div>'+
        '<div class="sponsored-header"><h2>News</h2><a href="/about" id="internal"><img width=90 height=30></a></div>');
      await seen('#brand',false);
      await seen('#partner h2',true);
      await seen('#internal',true);
      await page.evaluate(()=>document.querySelector('#partner').className='section-header');
      await seen('#brand',true);
      await insert('<aside id="outer"><p>Advertisement</p><div id="ad123" aria-label="Inline"><iframe title="Inline" id="ad456"></iframe></div></aside>'+
        '<div id="list" class="ad-placeholder" style="height:250px;background:linear-gradient(#111,#333)"><span>Advertisement</span></div>'+
        '<article class="advertisement-module promo '+'visual-layout '.repeat(34)+'sponsored" id="card"><h2>Feature</h2><a href="/promo"><img width=220 height=140></a></article>'+
        '<section class="rail-sponsored" id="rail"><span>Sponsored</span><a href="/read"><img width=220 height=140></a></section>'+
        '<a href="https://out.example/promo"><img width=200 height=100 alt=Ads id="external"></a>'+
        '<a href="/offer"><img width=240 height=160 alt="Advertisement" id="asset" src="https://assets.example/ads/promotional.jpg"></a>'+
        '<article class="sponsored editorial" id="copy"><h2>Local news</h2><p>One</p><p>Two</p><a href="/news"><img width=240 height=110></a></article>'+
        '<div class="sticky-ads" id="grid"><article><h2>News section</h2><img width=728 height=90></article></div>'+
        '<a href="/club" class="ad"><img alt="Club" id="team" width=200 height=100></a>'+
        '<div class="leaderboard" id="scores">Scores</div>');
      for (const item of ['outer','list','card','rail','external','asset']) await seen('#'+item,false);
      for (const item of ['copy','grid','team','scores']) await seen('#'+item,true);
      await page.evaluate(()=>{
        document.querySelector('#list span').innerHTML='<a href="/other">Read the story</a>';
        document.querySelector('#card').className='article';
        document.querySelector('#external').alt='Logo';
      });
      for (const item of ['list','card','external']) await seen('#'+item,true);
      await insert('<iframe title="Advertisement" id="ad1"></iframe><iframe aria-label="AD" id="ad2"></iframe>'+
        '<div id="slot"><small>Advertisement</small><a href="/sponsor"><img height="250" width="300"></a></div>'+
        '<section class="rail-leaderboard"><a href="/campaign"><img width=300 height=250></a><iframe title="Advertisement"></iframe></section>'+
        '<div data-freestar-ad="slot"><img width=300 height=250></div><iframe id="widget" title="Article comments"></iframe>'+
        '<aside class="leaderboard"><h2>Scores</h2><iframe title="Advertisement"></iframe></aside>');
      for(const selector of ['#ad1','#ad2','#slot','.rail-leaderboard','[data-freestar-ad]','aside iframe'])await seen(selector,false);
      for(const selector of ['#widget','aside h2','#photo'])await seen(selector,true);
      await page.evaluate(()=>document.querySelector('#widget').title='Advertisement');
      await seen('#widget',false);
      await page.evaluate(()=>document.querySelector('#widget').title='Video player');
      await seen('#widget',true);
      await page.evaluate(()=>{
        const css=document.createElement('style');css.textContent=ZapPolicy.appearance(location.hostname,[]);
        document.head.append(css);
        for (const label of ['aDVeRTiSement','Sponsored content','Ad frame','Anzeige','Publicité','Publicidad',
          'Pubblicità','Publicidade','Advertentie','広告','广告','廣告']) {
          for (const attr of ['aria-label','title']) {
            const frame=document.createElement('iframe');
            frame.setAttribute(attr,label);
            document.body.append(frame);
            if (frame.getClientRects().length) throw Error('No immediate CSS protection for '+attr+' '+label);
            frame.remove();
          }
        }
      });
      assert.deepEqual(errors,[]);
      console.log('PASS',width,'px, delayed portals, focus, scroll resets, modal handoff, shadow DOM, safe dialogs, inline frames, fallback and element reuse');
      await ctx.close();
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
