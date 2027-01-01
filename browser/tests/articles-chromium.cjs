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

const copy = Array.from({length:16}, (_, i) =>
  '<p>At stop ' + (i + 1) + ', the new tram line will connect the station to the riverside path. ' +
  'The city plans to publish the weekday timetable after the next round of safety checks. ' +
  'A public meeting at the library will cover access to the platforms and nearby crossings.</p>').join('');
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
        if (event.target.matches('[data-action]')) actions.push('action');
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
  ['/next', documentHTML(story)],
  ['/index', documentHTML('<main><h1>News by region</h1><button>Choose a region</button></main>', subscription)],
  ['/excerpt', documentHTML('<main><article><h1>Subscriber report</h1><p>Preview only.</p></article></main>', subscription)],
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

async function readable(page) {
  await page.waitForFunction(() => {
    const hidden = id => {
      const el = document.getElementById(id);
      return !el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden';
    };
    return hidden('prompt') && hidden('shade') &&
      !!document.elementFromPoint(innerWidth/2, innerHeight/2)?.closest('article');
  }, null, {timeout:4000});
  assert.equal(await page.locator('article p').count(), 16);
  assert.ok(await page.locator('#inline').isVisible(), 'Inline offers must stay inside the article');
  assert.ok(!(await page.evaluate(() => actions.includes('action'))), 'An offer was accepted');
  const start = await page.evaluate(() => scrollY);
  await page.mouse.move(450, 300);
  await page.mouse.wheel(0, 520);
  await page.waitForFunction(y => scrollY > y + 100, start, {timeout:2500});
}
async function preserved(page, route) {
  await page.goto(origin + route);
  // Give any delayed scan time to run before asserting that the popup survived.
  await page.waitForTimeout(800);
  assert.ok(await page.locator('#prompt').isVisible(), route + ' dialog disappeared');
  assert.ok(await page.locator('#shade').isVisible(), route + ' backdrop disappeared');
  assert.deepEqual(await page.evaluate(() => [document.documentElement,document.body]
    .map(el => getComputedStyle(el).overflowY)), ['hidden','hidden'], route + ' scroll lock modified');
  assert.deepEqual(await page.evaluate(() => actions), [], route + ' control clicked');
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
    const errors = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if ([origin,other].includes(url.origin) && pages.has(url.pathname) && route.request().isNavigationRequest())
        return route.fulfill({contentType:'text/html', body:pages.get(url.pathname)});
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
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
        resolve(!!document.elementFromPoint(innerWidth/2,innerHeight/2)?.closest('article'));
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
    for (const route of ['/index','/excerpt','/account','/order','/privacy','/photo'])
      await preserved(page, route);
    await worker.evaluate(() => chrome.storage.local.set({'articleOff:publisher.test':true}));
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
    console.log('PASS Chromium article prompts, late overlays, native dialogs, scrolling, navigation, protected dialogs, per-site opt-out and pause');
  } finally {
    if (context) await context.close();
    fs.rmSync(home, {recursive:true, force:true});
  }
})().catch(error => {console.error(error); process.exitCode=1;});
