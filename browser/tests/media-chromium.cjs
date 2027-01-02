// Local HTML player and browser-generated WebVTT cues, no extension install
// or external requests. Exercise the actual trusted click on the Undo control.
const {chromium} = require('playwright');
const path = require('node:path');
const assert = require('node:assert/strict');

function silence() {
  const n=8000*30;
  const wav=Buffer.alloc(n+44,128);
  wav.write('RIFF',0); wav.writeUInt32LE(36+n,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24); wav.writeUInt32LE(8000,28);
  wav.writeUInt16LE(1,32); wav.writeUInt16LE(8,34);
  wav.write('data',36); wav.writeUInt32LE(n,40);
  return wav.toString('base64');
}
(async()=>{
  const browser=await chromium.launch({channel:'chromium',headless:true,
    args:['--disable-background-networking','--disable-sync']});
  try {
    const context=await browser.newContext({offline:true});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(4000);
    await page.setContent('<!doctype html><div class="video-js">'+
      '<audio src="data:audio/wav;base64,'+silence()+'"></audio>'+
      '<span class="vjs-promo-overlay">Promotion</span>'+
      '<span class="vjs-endscreen-recommendations">More</span>'+
      '<span class="vjs-controls">Controls</span></div>');
    const file=path.resolve(__dirname,'../src/media-player.js');
    await page.addScriptTag({path:file});
    await page.evaluate(async()=>{
      window.requests=[];
      window.browser={runtime:{sendMessage:async msg=>{
        requests.push(msg);
        return {desktop:'on',mode:'off'};
      }}};
      window.audio=document.querySelector('audio');
      audio.volume=0;
      const track=audio.addTextTrack('chapters');
      track.mode='hidden';
      track.addCue(new VTTCue(1,9,'Patrocinio'));
      ZapMedia.start({hidePromos:true,hideEndScreens:true,muteCommercials:true});
      await audio.play();
    });
    await page.addScriptTag({path:file});
    await page.evaluate(()=>{audio.currentTime=1.1;});
    await page.waitForFunction(()=>audio.currentTime>=9);
    const undo=page.locator('[data-zap-undo-skip]');
    assert.equal(await undo.count(),1);
    await undo.click();
    await page.waitForFunction(()=>audio.currentTime<5 && !audio.seeking);
    assert.deepEqual(await page.evaluate(()=>requests),[{kind:'sponsorStatus'}]);
    assert.equal(await undo.count(),0);
    assert.equal(await page.locator('.vjs-promo-overlay').isVisible(),false);
    assert.equal(await page.locator('.vjs-endscreen-recommendations').isVisible(),false);
    assert.equal(await page.locator('.vjs-controls').isVisible(),true);
    await page.evaluate(()=>audio.parentElement.classList.add('vjs-ad-playing'));
    await page.waitForFunction(()=>audio.muted);
    await page.evaluate(()=>audio.parentElement.classList.remove('vjs-ad-playing'));
    await page.waitForFunction(()=>!audio.muted);
    assert(await page.evaluate(()=>audio.currentTime<8));
    await page.evaluate(()=>{audio.pause(); ZapMedia.start({});});
    assert.equal(await page.locator('.vjs-promo-overlay').isVisible(),true);
    assert.equal(await page.locator('.vjs-endscreen-recommendations').isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium local audio chapter, Undo skip, overlay controls, commercial mute and restore');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
