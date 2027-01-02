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
        '<div class="qx"><h2>Support our journalism</h2><button>Allow ads on this site</button></div>',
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
      await page.evaluate(()=>document.querySelector('main').outerHTML='<div id="app">Independent app</div>');
      await insert('<div id="notice" class="qx"><h2>Ad blocking detected</h2><button>Disable</button></div>');
      await seen('#notice',false);
      await visit('newsroom.example/news');
      for (const html of [
        '<h2>Sign in</h2><p>Ad blocker detected</p><input type=password>',
        '<h2>Payment details</h2><p>Turn off ad blocking</p>',
        '<h2>Cookie preferences</h2><button>Allow ads on this site</button>',
        '<h2>Verify your identity</h2><p>Turn off your ad blocker.</p>',
        '<h2>Advertise with us</h2><button>Contact us</button>',
        '<h2>Security options</h2><button>Continue without disabling security</button>',
        '<h2>Understanding your ad blocker</h2><button>More information</button>',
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
        document.body.insertAdjacentHTML('beforeend','<iframe title="aDVeRTiSement" id="cold"></iframe>');
        if (document.querySelector('#cold').getClientRects().length) throw Error('No immediate CSS protection');
      });
      assert.deepEqual(errors,[]);
      console.log('PASS',width,'px, delayed portals, focus, scroll, shadow DOM, safe dialogs, inline frames, fallback and element reuse');
      await ctx.close();
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
