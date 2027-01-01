// Run against a packaged extension. All publisher pages are local fixtures.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const extension = path.resolve(process.argv[2] || path.join(__dirname, '../dist/chromium'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zap-article-'));
const origin = 'https://publisher.test';
const other = 'https://other.test';

const articleCopy = count => Array.from({length:count}, (_, i) =>
  '<p>At stop ' + (i + 1) + ', the new tram line will connect the station to the riverside path. ' +
  'The city plans to publish the weekday timetable after the next round of safety checks. ' +
  'A public meeting at the library will cover access to the platforms and nearby crossings.</p>').join('');
const copy = articleCopy(16);
const story = '<main><article><h1>Tram route expansion enters final review</h1>' +
  '<div itemprop="articleBody">' + copy + '</div>' +
  '<aside id="inline" class="subscription-offer">Subscribe for unlimited access</aside>' +
  '<a id="next" href="/next">Next story</a></article></main>';
const offer = '<h2>Subscribe to continue reading</h2><p>Get unlimited access to all our articles.</p>' +
  '<button type="button" data-action>Subscribe now</button>';
const modal = (name, contents) =>
  '<div id="shade" class="modal-backdrop"></div>' +
  '<section id="prompt" class="' + name + '" role="dialog" aria-modal="true">' +
  '<button type="button" aria-label="Close" id="close">×</button>' + contents + '</section>';
const subscription = modal('subscription-modal', offer);
const late = '<div id="shade" class="paywall-overlay"><section id="prompt" class="paywall-modal" ' +
  'role="dialog" aria-modal="true">' + offer + '</section></div>';
// The headings and buttons here have no intervening whitespace in the DOM.
const gateway = '<div id="shade" class="scrim"></div>' +
  '<section id="prompt" data-testid="gateway-content"><h2>Keep reading</h2>' +
  '<button data-action>Subscribe</button><button id="close">Not now</button></section>';
const plans = '<h2>Subscribe to continue reading</h2>' +
  '<div role="radiogroup" aria-label="Choose your subscription">' +
  '<label><input type="radio" name="plan" value="monthly" checked><span>Monthly</span> <b>$5 per month</b></label>' +
  '<label><input type="radio" name="plan" value="annual"><span>Annual</span> <b>$48 per year</b></label></div>' +
  '<button type="button" data-action><span>Subscribe</span></button>';
const disclosure = '<small>Includes our weekly newsletter. Your payment renews each billing cycle. ' +
  'You can cancel your subscription at any time.</small>';
const planPanel = contents => '<div id="shade" class="scrim"></div>' +
  '<section id="prompt" data-testid="gateway-content" role="dialog" aria-modal="true">' +
  contents + '</section>';
const readerPanel = '<section data-testid="gateway-content" role="dialog" aria-modal="true" ' +
  'style="position:relative;top:50vh;height:50vh;overflow:auto;background:white">' +
  '<p>Subscribe to continue reading this article.</p>' +
  '<label><input type="radio" name="term" checked>Monthly <b>$6 per month</b></label>' +
  '<label><input type="radio" name="term">Annual <b>$60 per year</b></label>' +
  '<button data-action>Continue</button><small>Your payment renews automatically. ' +
  '<a data-action href="/preferences">Preferences</a></small></section>';
const protectedSteps = {
  checkout: '<h2>Complete your subscription</h2><form><input autocomplete="cc-number">' +
    '<button data-action>Pay now</button></form>',
  management: '<h2>Manage subscription</h2><form><select><option>Monthly</option></select>' +
    '<button data-action>Cancel your subscription</button></form>',
  payment: '<h2>Select a payment method</h2><label><input type="radio" name="method">Card</label>' +
    '<label><input type="radio" name="method">Bank account</label><button data-action>Subscribe now</button>',
  consent: '<h2>Review your privacy choices</h2><button data-action>Accept all</button>' +
    '<button data-action>Reject all</button>'
};
const framed = title => '<div id="shade" class="tp-backdrop"></div>' +
  '<div id="prompt" class="tp-modal"><iframe title="' + title + '"></iframe></div>';
function documentHTML(content, popup='') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <style>
      body {margin:0; font:18px/1.6 system-ui}
      main {max-width:640px;margin:auto}
      #shade {position:fixed;inset:0;background:#0009;z-index:1000}
      #prompt {position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);
        width:448px;padding:36px;background:white;z-index:1001}
    </style></head><body>
    <script>
      window.actions = [];
      document.addEventListener('click', event => {
        if (event.target.closest('[data-action],input[type=radio]')) actions.push('action');
        if (event.target.id === 'close') {
          actions.push('close');
          document.querySelector('#prompt').remove();
          document.querySelector('#shade')?.remove();
          document.documentElement.style.overflow = document.body.style.overflow = '';
        }
      });
      function lock() {
        document.documentElement.style.overflow = document.body.style.overflow = 'hidden';
      }
    </script>
    ${content}${popup ? '<script>lock()</script>' + popup : ''}</body></html>`;
}
const pages = new Map([
  ['/article', documentHTML(story, subscription)],
  ['/wall-email', documentHTML(story, modal('subscription-paywall',
    '<h2>Subscribe to continue reading</h2><a href="/subscribe">Subscribe</a><input type="email">'))],
  ['/next', documentHTML(story)],
  ['/hydrated', documentHTML(story.replace(copy,''), subscription)],
  ['/gateway', documentHTML(story, gateway)],
  ['/plans', documentHTML(story, planPanel(plans))],
  ['/disclosures', documentHTML(story, planPanel(plans + disclosure))],
  ...Object.entries(protectedSteps).map(([name, controls]) =>
    ['/step-' + name, documentHTML(story, planPanel(plans + disclosure + controls))]),
  ['/frame', documentHTML(story, framed('Subscription paywall'))],
  ['/frame-alone', documentHTML(story, '<iframe id="prompt" title="Subscribe to continue reading"></iframe>')],
  ['/link', documentHTML(story, '<section id="prompt"><h2>Read the rest of this story</h2>' +
    '<a href="/subscribe">Subscribe</a></section>')],
  ['/component', documentHTML(story.replace('itemprop="articleBody"', 'data-component="story-body"'),
    '<div id="prompt" data-component="reader-revenue"><h2>Membership</h2><button>Subscribe</button></div>')],
  ['/metadata', documentHTML('<meta property="og:type" content="article">' +
    story.replace('<article>', '<div class="copy">').replace('</article>', '</div>').replace('itemprop="articleBody"','') +
    '<article><p>Related story</p></article>', gateway)],
  ['/wrapper', documentHTML('<div style="height:100vh;overflow:hidden">' + story + '</div>', subscription)],
  ['/index', documentHTML('<main><h1>News by region</h1><button>Choose a region</button></main>', subscription)],
  ['/excerpt', documentHTML('<main><article><h1>Subscriber report</h1><p>Preview only.</p></article></main>', subscription)],
  ['/teaser', documentHTML(story.replace(copy, '<p>See the full report with a subscription.</p>'), gateway)],
  ['/framed-login', documentHTML(story, framed('Sign in to manage your subscription'))],
  ['/survey', documentHTML(story, modal('subscription-gateway',
    '<h2>Subscriber survey</h2><input type="radio">Subscribe for unlimited access'))],
  ['/plan-checkout', documentHTML(story, modal('subscription-gateway',
    '<h2>Select a payment method</h2><input type="radio">Subscribe for unlimited access'))],
  ['/registration', documentHTML(story, modal('subscription-gateway',
    offer + '<form><input type="email"><button data-action>Continue</button></form>'))],
  ['/consent', documentHTML(story, modal('subscription-gateway',
    offer + '<p>Review your privacy choices before continuing.</p><button data-action>Accept all</button>'))],
  ['/account', documentHTML(story, modal('login-modal',
    '<h2>Sign in to continue reading</h2><form><input type="password" autocomplete="current-password">' +
    '<button data-action>Sign in</button></form><a href="/order">Subscribe for unlimited access</a>'))],
  ['/order', documentHTML(story, modal('subscription-checkout',
    '<h2>Complete your subscription</h2><form><input autocomplete="cc-number">' +
    '<button data-action>Subscribe now</button></form>'))],
  ['/privacy', documentHTML(story, modal('cookie-consent',
    '<h2>Manage cookie preferences</h2><button data-action>Accept all</button>'))],
  ['/photo', documentHTML(story, modal('photo-viewer', '<h2>Route map</h2><button data-action>Zoom</button>'))]
]);

async function readable(page, storySelector='article') {
  const dialog = page.locator('dialog[open][data-zap-reader]');
  await dialog.waitFor({state:'visible',timeout:4000});
  assert.ok(await dialog.evaluate(el=>el.matches(':modal')), 'Missing automatic reader on '+page.url());
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached',timeout:2000});
  await page.waitForFunction(storySelector => {
    const hidden = id => {
      const el = document.getElementById(id);
      return !el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden';
    };
    return hidden('prompt') && hidden('shade') &&
      !!document.elementFromPoint(innerWidth/2, innerHeight/2)?.closest(storySelector);
  }, storySelector, {timeout:4000});
  const paragraphs = page.locator(storySelector + ' p');
  assert.equal(await paragraphs.count(), 16);
  assert.ok(await page.locator('#inline').isVisible(), 'Inline offers must stay inside the article');
  assert.ok(!(await page.evaluate(() => actions.includes('action'))), 'An offer was accepted');
  // A publisher may scroll an inner container instead of the document.
  const start = await paragraphs.first().evaluate(p => p.getBoundingClientRect().top);
  await page.mouse.move(450, 300);
  await page.mouse.wheel(0, 520);
  await page.waitForFunction(([selector,y]) => document.querySelector(selector+' p').getBoundingClientRect().top < y - 100,
    [storySelector,start], {timeout:2500});
  assert.equal(await dialog.count(),0,'Return to page reopened the reader');
}
async function preserved(page, route) {
  await page.goto(origin + route);
  // Give any delayed scan time to run before asserting that the popup survived.
  await page.waitForTimeout(800);
  await assertProtected(page, route);
}
async function assertProtected(page, route) {
  assert.equal(await page.locator('dialog[open][data-zap-reader]').count(),0,route+' opened a reader');
  assert.ok(await page.locator('#prompt').isVisible(), route + ' dialog disappeared');
  assert.ok(await page.locator('#shade').isVisible(), route + ' backdrop disappeared');
  assert.deepEqual(await page.evaluate(() => [document.documentElement,document.body]
    .map(el => getComputedStyle(el).overflowY)), ['hidden','hidden'], route + ' scroll lock modified');
  assert.deepEqual(await page.evaluate(() => actions), [], route + ' control clicked');
}

async function checkPlans(page) {
  // The same drawer can render disclosures immediately or after the plan picker.
  await page.goto(origin + '/disclosures');
  await readable(page);
  for (const [name, controls] of Object.entries(protectedSteps)) {
    await preserved(page, '/step-' + name);
    await page.goto(origin + '/plans');
    const panel = page.locator('#prompt');
    await page.locator('dialog[open][data-zap-reader]').waitFor({state:'visible',timeout:3000});
    await panel.evaluate((el, html) => el.insertAdjacentHTML('beforeend',html), disclosure);
    await readable(page);
    assert.deepEqual(await panel.locator('input[type=radio]').evaluateAll(inputs =>
      inputs.map(input => input.checked)), [true,false], 'Zap changed the selected plan');
    assert.deepEqual(await page.evaluate(() => actions), [], 'Zap clicked a subscription control');
    // Genuine controls can appear below the same offer without replacing its heading.
    await panel.evaluate((el, html) => el.insertAdjacentHTML('beforeend',html), controls);
    await panel.waitFor({state:'visible',timeout:2000});
    await assertProtected(page, name);
  }
}

async function checkReader(page, count, optedOut=false) {
  // Serve both the complete article and the preview at the same URL. No reader
  // content from one document should survive navigation to another.
  const hidden = '<p hidden>This hidden paragraph must never appear in the temporary reader.</p>';
  const publisherCSS = '<style>dialog,dialog>div{background:white!important;color:white!important;' +
    'scroll-behavior:smooth!important}</style>';
  pages.set('/reader', documentHTML(publisherCSS + '<div id="shell"><main><article><h1>Transit route review</h1>' +
    '<div itemprop="articleBody">' + articleCopy(count) + hidden + '</div></article></main></div>'));
  const requests = [];
  const track = request => {
    if (request.url()!==origin+'/favicon.ico') requests.push(request.url());
  };
  page.on('request',track);
  await page.goto(origin + '/reader');
  const reader = page.locator('dialog[open][data-zap-reader]');
  const original = page.locator('main article p:not([hidden])');
  await page.waitForTimeout(700);
  assert.equal(await reader.count(), 0);
  assert.equal(await original.count(), count);
  assert.ok(await original.first().isVisible());
  await page.evaluate(html => {
    const body = document.querySelector('[itemprop="articleBody"]');
    body.replaceChildren(...Array.from(body.children).slice(0,10));
    document.querySelector('main').inert = true;
    document.querySelector('#shell').style.cssText = 'position:fixed;inset:0;overflow:hidden';
    // A publisher may reapply styles or rebuild a suppressed panel. Bound the
    // simulation so even a hide/replace loop can finish and fail the test.
    window.panelRestores = 0;
    const observer = new MutationObserver(() => {
      if (!document.querySelector('dialog[open][data-zap-reader]')) return;
      const panel = document.querySelector('[data-testid="gateway-content"]');
      if (panel?.getClientRects().length && getComputedStyle(panel).visibility!=='hidden') return;
      if (++window.panelRestores === 6) observer.disconnect();
      if (!panel) document.body.insertAdjacentHTML('beforeend', html);
      else if (window.panelRestores % 2) panel.style.setProperty('display','block','important');
      else panel.outerHTML = html;
    });
    observer.observe(document.body, {subtree:true,childList:true,attributes:true,
      attributeFilter:['style','class','hidden','open']});
    document.body.insertAdjacentHTML('beforeend', html);
  }, readerPanel);
  if (optedOut) {
    await page.waitForTimeout(800);
    assert.equal(await reader.count(), 0, 'Reader opened after site opt-out');
    if (optedOut) assert.ok(await page.locator('[data-testid="gateway-content"]').isVisible());
  } else {
    await reader.waitFor({state:'visible', timeout:4000});
    assert.equal(await original.count(), 10);
    // Use Chromium's test driver to check the closed shadow tree on this fixture.
    const driver = await page.context().newCDPSession(page);
    try {
      const {root} = await driver.send('DOM.getDocument', {depth:-1,pierce:true});
      function find(node, predicate) {
        if (predicate(node)) return node;
        for (const child of node.children || []) {
          const match = find(child,predicate);
          if (match) return match;
        }
      }
      const dialog = find(root, n => n.nodeName==='DIALOG' && n.attributes.includes('data-zap-reader'));
      const host = find(dialog, n => n.nodeName==='DIV' && n.shadowRoots?.[0]?.shadowRootType==='closed');
      assert.ok(host, 'Expected an isolated reader');
      const contains = text => !!find(host.shadowRoots[0], n => n.nodeName==='#text' && n.nodeValue.includes(text));
      assert.ok(contains('At stop '+count+','), 'Reader lost the last rendered paragraph');
      assert.ok(!contains('This hidden paragraph'), 'Reader included hidden content');
      // Measure the paragraph against its nearest painted background, even
      // when the shadow content relies on the host or dialog for that color.
      const line = find(host.shadowRoots[0], n => n.nodeName==='P');
      const {object} = await driver.send('DOM.resolveNode',{nodeId:line.nodeId});
      const {result} = await driver.send('Runtime.callFunctionOn', {
        objectId:object.objectId, returnByValue:true,
        functionDeclaration:`function() {
          function luminance(css) {
            const [r,g,b] = css.match(/[0-9.]+/g).slice(0,3).map(c => Number(c)/255)
              .map(x => x<=0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4);
            return r*0.2126+g*0.7152+b*0.0722;
          }
          const text = luminance(getComputedStyle(this).color);
          for (let n=this; n; n=n.parentElement || n.getRootNode().host) {
            const color = getComputedStyle(n).backgroundColor;
            if (color==='rgba(0, 0, 0, 0)') continue;
            const bg = luminance(color);
            return (Math.max(text,bg)+0.05)/(Math.min(text,bg)+0.05);
          }
        }`
      });
      assert.ok(result.value>=4.5, 'Insufficient reader text contrast under publisher CSS');
    } finally { await driver.detach(); }
    assert.equal(await reader.evaluate(el => getComputedStyle(el).scrollBehavior),'auto');
    const box = await reader.boundingBox();
    await page.mouse.move(box.x+box.width/2, box.y+box.height/2);
    await page.mouse.wheel(0,500);
    await page.waitForFunction(() => document.querySelector('dialog[open][data-zap-reader]')?.scrollTop > 100,
      null, {timeout:2500});
    assert.ok(await page.evaluate(() => window.panelRestores <= 2), 'Reader repeatedly fought the subscription panel');
    await page.keyboard.press('Escape');
    await reader.waitFor({state:'hidden',timeout:2000});
  }
  page.off('request',track);
  assert.deepEqual(requests,[origin+'/reader'],'Reader requested additional resources');
  assert.equal(await original.count(), 10, 'Reader changed the publisher article');
  assert.deepEqual(await page.evaluate(() => actions), [], 'Reader triggered a publisher control');
}

// Test ordinary article pages where no popup or subscribe link existed at load.
// A preview may be too short to identify as a new article in its own right.
async function checkReaderLayouts(page, optedOut=false) {
  const layouts = [
    {name:'one-paragraph', left:1},
    {name:'headline-only', left:0, remount:true},
    {name:'body-only', left:1, bodyOnly:true},
    {name:'delayed-offer', left:3, delayed:true},
    {name:'offer-first', left:1, offerFirst:true},
    {name:'silent-last', left:15, silent:true},
    {name:'silent-style', left:15, silent:true, css:true},
    {name:'overflow-cut', left:16, silent:true, clip:true},
    {name:'inline-wall', left:16, silent:true, gate:true},
    {name:'text-cut', left:16, silent:true, textCut:true},
    {name:'silent-with-notice', left:2, silent:true, notice:true},
    {name:'silent-protected', left:2, silent:true, login:true},
    {name:'silent-remount', left:3, silent:true, remount:true},
    {name:'different-story', left:1, remount:true, unrelated:true}
  ];
  const reader = page.locator('dialog[open][data-zap-reader]');
  const failures = [];
  for (const layout of layouts) {
    const {name,left,bodyOnly,delayed,offerFirst,unrelated,silent,login}=layout;
    if (optedOut && name!=='one-paragraph') continue;
    const route = '/reader-' + name;
    const title = '<h1>Transit route review</h1>';
    const article = '<section data-component="story-body">' + copy + '</section>';
    pages.set(route, documentHTML('<main>' + (bodyOnly ? title + article :
      '<article>' + title + article + '</article>') + '</main>'));
    try {
      await page.goto(origin + route);
      await page.waitForTimeout(500);
      const original = await page.locator('main p').allInnerTexts();
      assert.equal(original.length, 16);
      assert.equal(await reader.count(), 0);
      const showOffer = () => page.evaluate(html => {
        lock();
        document.body.insertAdjacentHTML('beforeend', html);
      }, subscription);
      if (offerFirst) {
        await showOffer();
        await reader.waitFor({state:'visible',timeout:2000});
      }
      await page.evaluate(({left,remount,unrelated,notice,login,css,clip,gate,textCut}) => {
        if (notice) document.body.insertAdjacentHTML('beforeend',
          '<section role="dialog" style="position:fixed;bottom:0;left:0;width:100%;height:92px">Cookie preferences</section>');
        if (login) document.body.insertAdjacentHTML('beforeend',
          '<section role="dialog" id="login" style="position:fixed;inset:0"><form><input type="password"></form></section>');
        const body = document.querySelector('[data-component="story-body"]');
        if (css) body.lastElementChild.style.display='none';
        else if (clip) body.style.cssText='max-height:300px;overflow:hidden';
        else if (textCut) body.lastElementChild.firstChild.data=body.lastElementChild.innerText.slice(0,80)+'…';
        else if (gate) body.insertAdjacentHTML('afterend','<div data-paywall>Subscribe to continue reading</div>');
        else body.replaceChildren(...Array.from(body.children).slice(0,left));
        if (unrelated) {
          document.querySelector('h1').textContent = 'Beach access plan';
          body.firstElementChild.textContent = 'The council plans to add parking near the public beach.';
        }
        if (remount) {
          const story = document.querySelector('article');
          story.replaceWith(story.cloneNode(true));
        }
      }, layout);
      if (login) {
        await page.waitForTimeout(750);
        assert.equal(await reader.count(),0,'Reader interrupted a sign-in');
        await page.locator('#login').evaluate(el=>el.remove());
      }
      if (delayed) {
        await page.waitForTimeout(250);
        assert.equal(await reader.count(), 0, 'A shorter page alone triggered the reader');
      }
      if (!offerFirst && !silent) await showOffer();
      if (unrelated || optedOut) {
        await page.waitForTimeout(300);
        assert.equal(await reader.count(), 0, 'Reader opened on an unrelated story or after opt-out');
        if (optedOut) await assertProtected(page, route);
        continue;
      }
      await reader.waitFor({state:'visible',timeout:2000});
      assert.equal(await page.locator('main p:visible').count(),left);
      const driver = await page.context().newCDPSession(page);
      try {
        // The modal makes the underlying page inert. Check the complete
        // reading order exposed to assistive technology, including the end.
        const {nodes} = await driver.send('Accessibility.getFullAXTree');
        const rendered = nodes.filter(n => n.role?.value==='StaticText' && n.name?.value?.startsWith('At stop '))
          .map(n => n.name.value);
        assert.deepEqual(rendered,original,'Reader changed or dropped a rendered paragraph');
      } finally { await driver.detach(); }
      assert.deepEqual(await page.evaluate(() => actions), []);
      // Keep the document-level offer, if any, but remove in-story gates
      // when navigating to an ordinary story with the same headline.
      await page.evaluate(() => {
        history.pushState({},'', '/reader-reused');
        const main = document.querySelector('main');
        const fresh = main.cloneNode(true);
        fresh.querySelector('[data-paywall]')?.remove();
        main.replaceWith(fresh);
      });
      await reader.waitFor({state:'detached',timeout:2000});
      assert.equal(await reader.count(), 0);
      if (layout.gate) {
        // A newly issued wall on that next story must still work.
        await page.waitForTimeout(250);
        assert.equal(await reader.count(),0);
        await showOffer();
        await reader.waitFor({state:'visible',timeout:2000});
      }
    } catch (error) {
      failures.push(new Error(name + ' reader failed: '+error.stack, {cause:error}));
    }
  }
  if (failures.length) throw new AggregateError(failures,'Reader layout failures');
}

(async () => {
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(home, 'profile'), {
      channel:'chromium', headless:true, offline:true, env:{...process.env, HOME:home},
      viewport:{width:900, height:600},
      args:['--disable-extensions-except=' + extension, '--load-extension=' + extension,
        '--disable-background-networking', '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND']
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout:12000});
    // A new service worker target can appear before its scripts finish
    // importing. Start timing page filtering only after the cold start.
    assert.ok(await worker.evaluate(async () => {
      await indexRules();
      return chrome.runtime.onMessage.hasListeners();
    }), 'Zap did not register its message listener');
    const errors = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if ([origin,other].includes(url.origin) && pages.has(url.pathname) && route.request().isNavigationRequest())
        return route.fulfill({contentType:'text/html', body:pages.get(url.pathname)});
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/wall-email');
    const autoReader=page.locator('dialog[open][data-zap-reader]');
    await autoReader.waitFor({state:'visible',timeout:4000});
    await page.keyboard.press('Escape');
    await autoReader.waitFor({state:'detached',timeout:2000});
    await page.waitForTimeout(550);
    await assertProtected(page,'mixed subscription wall after return');
    await page.goto(origin + '/article');
    await readable(page);
    await page.locator('#next').click({timeout:3000});
    await page.waitForURL(origin + '/next', {timeout:3000});
    await page.waitForTimeout(600);
    assert.ok(await page.locator('#inline').isVisible());
    const firstFrame = await page.evaluate(async html => {
      lock();
      document.body.insertAdjacentHTML('beforeend', html);
      await Promise.resolve();
      return new Promise(resolve => requestAnimationFrame(() => {
        resolve(!!document.elementFromPoint(innerWidth/2,innerHeight/2)?.closest('dialog[data-zap-reader]'));
      }));
    }, late);
    assert.ok(firstFrame, 'Late overlay covered the article on the next frame');
    await readable(page);
    // A publisher can reuse the modal container for an account action.
    await page.evaluate(() => {
      document.querySelector('#prompt').innerHTML = '<h2>Sign in</h2><form><input type="password"></form>';
    });
    await page.locator('#prompt input').waitFor({state:'visible',timeout:2000});
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY),'hidden');
    await page.goto(origin + '/next');
    await page.evaluate(html => {
      lock();
      const native = document.createElement('dialog');
      native.className = 'subscription-modal';
      native.id = 'prompt';
      native.innerHTML = '<button type="button" aria-label="Close" id="close">×</button>' + html;
      document.body.append(native);
      native.showModal();
    }, offer);
    await readable(page);
    for (const route of ['/index','/excerpt','/account','/order','/privacy','/photo',
                         '/teaser','/framed-login','/registration','/consent','/survey','/plan-checkout'])
      await preserved(page, route);
    const unreadable = [];
    for (const route of ['/gateway','/frame','/frame-alone','/link','/component','/metadata','/wrapper','/hydrated']) {
      await page.goto(origin + route);
      if (route === '/hydrated') {
        // The modal is mounted first, then the publisher renders the article.
        await page.waitForTimeout(500);
        assert.ok(await page.locator('#prompt').isVisible(), 'Prompt hidden before article was delivered');
        await page.locator('[itemprop=articleBody]').evaluate((body, html) => { body.innerHTML = html; }, copy);
      }
      try { await readable(page,route==='/metadata' ? '.copy' : 'article'); }
      catch (error) { unreadable.push(new Error(route + ' was not readable after filtering', {cause:error})); }
    }
    if (unreadable.length) throw new AggregateError(unreadable, 'Publisher layout failures');
    await checkPlans(page);
    await checkReader(page, 64);
    await checkReader(page, 10);
    await checkReaderLayouts(page);
    // Keep a second dialog's lock intact and relinquish the scroll override
    // when the original publisher prompt is removed.
    await page.goto(origin + '/wrapper');
    await readable(page);
    const wrapper = page.locator('main').locator('..');
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
      '<div id="other" role="dialog" style="position:fixed;inset:0"><form><input type="password"></form></div>'));
    await page.waitForFunction(() => getComputedStyle(document.documentElement).overflowY==='hidden');
    assert.equal(await wrapper.evaluate(n=>getComputedStyle(n).overflowY),'hidden');
    await page.locator('#other').evaluate(el=>el.remove());
    await page.waitForFunction(() => getComputedStyle(document.querySelector('main').parentElement).overflowY==='auto');
    await page.locator('#prompt').evaluate(el=>el.remove());
    await page.waitForFunction(() => getComputedStyle(document.querySelector('main').parentElement).overflowY==='hidden');
    await worker.evaluate(() => chrome.storage.local.set({'articleOff:publisher.test':true}));
    await checkReader(page, 64, true);
    await checkReaderLayouts(page, true);
    await preserved(page, '/article');
    await page.goto(other + '/article');
    await readable(page);
    await worker.evaluate(() => chrome.storage.local.remove('articleOff:publisher.test'));
    await page.goto(origin + '/article');
    await readable(page);
    await worker.evaluate(() => setPause('publisher.test', true));
    await preserved(page, '/article');
    await worker.evaluate(() => setPause('publisher.test', false));
    await page.reload();
    await readable(page);
    assert.deepEqual(errors, []);
    console.log('PASS Chromium article prompts, temporary reader, plan disclosures, gateways, frames, late rendering, native dialogs, nested scrolling, navigation, protected dialogs, per-site opt-out and pause');
  } finally {
    if (context) await context.close();
    fs.rmSync(home, {recursive:true, force:true});
  }
})().catch(error => {console.error(error); process.exitCode=1;});
