#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// Exercise the packaged JavaScript in separate WebKit worlds. No window,
// profile, player requests, media files or navigation to a real site.
@interface PlayerCheck : NSObject <WKNavigationDelegate>
@property BOOL streaming;
@property BOOL article;
@property (copy) NSArray<NSString *> *readerChecks;
@property (copy) NSString *readerHTML;
@property BOOL off;
@property BOOL toggle;
@end

@implementation PlayerCheck
- (void)checkReader:(WKWebView *)view {
    NSString *scenario = self.readerChecks.firstObject;
    NSString *test =
        @"const assert=(ok,message)=>{if(!ok)throw Error(message)};"
         "const headline=scenario==='headline',manual=scenario==='manual',intact=scenario==='intact',silent=scenario==='silent';"
         "const tick=()=>new Promise(r=>setTimeout(r,20));"
         "const reader=()=>document.querySelector('dialog[open][data-zap-reader]');"
         "const main=document.querySelector('main'), story=document.querySelector('article');"
         "const original=Array.from(story.querySelectorAll('p:not([hidden])'),p=>p.innerText);"
         "assert(original.length===32 && !reader(),'initial story');"
         "assert(window.settingKey==='articleOff:publisher.test','site permission');"
         "window.paint();"
         "const request=(kind,site='publisher.test',id='test')=>window.send({kind,site},id);"
         "if(off || manual){"
         " const status=await request('readerStatus');"
         " assert(!!status?.available===!off && !reader(),'checking availability changed the page');"
         " if(off)assert(!(await request('openReader'))?.opened && !reader(),'manual reader ignored opt-out');"
         "}"
         "let clicks=0;"
         "if(manual){"
         " await request('openReader','other.test');await request('openReader','publisher.test','foreign');"
         " assert(!reader(),'wrong tab or sender opened reader');"
         " assert((await request('openReader'))?.opened,'manual open failed');"
         " await tick();"
         "}else if(silent){"
         // Remove one substantive paragraph. Hidden markup remains, so raw
         // counts alone cannot distinguish this from the uncut article.
         " story.querySelectorAll('p:not([hidden])')[original.length-1].remove();"
         "}else{"
         // Emulate a publisher replacing the story immediately after the first render.
         "if(!intact)for(const p of [...story.querySelectorAll('p')].slice(headline?0:6))p.remove();"
         "if(headline)story.replaceWith(story.cloneNode(true));"
         "main.inert=true; main.style.cssText='position:fixed;inset:0;overflow:hidden';"
         "const signIn=document.createElement('section');"
         "signIn.setAttribute('role','dialog');signIn.style.cssText='position:fixed;inset:0';"
         "signIn.innerHTML='<h2>Sign in</h2><form><input type=password></form>';"
         "document.body.append(signIn);await tick();"
         "assert(!reader() && main.inert && signIn.getClientRects().length,'sign-in must remain visible');"
         "signIn.remove();"
         "const panel=document.createElement('section');"
         "panel.id='gateway-content';panel.setAttribute('role','dialog');"
         "panel.style.cssText='position:relative;top:50vh;height:50vh';"
         "panel.innerHTML='<h2>Choose a plan</h2><p>Subscribe to continue reading.</p>' +"
         "'<label><input name=term type=radio checked>Monthly $5 per month</label>' +"
         "'<label><input name=term type=radio>Annual $50 per year</label><button>Continue</button>' +"
         "'<small>Billing preferences</small>';"
         "panel.addEventListener('click',()=>clicks++);document.body.append(panel);"
         "await tick();window.paint();await tick();"
         "assert(panel.getClientRects().length && main.inert && !clicks,'publisher controls changed');"
         "if(off){assert(!reader() && !window.readerRoot,'reader ignored opt-out');return true;}"
         "}"
         "for(let n=0;!reader() && n<100;n++){await tick();window.paint()}"
         "const dialog=reader(), root=window.readerRoot;"
         "assert(dialog?.matches(':modal') && root?.mode==='closed','missing isolated reader');"
         "const lines=root.querySelectorAll('article p'),last=lines[lines.length-1];"
         "assert(lines.length===original.length && original.every((s,i)=>s===lines[i].innerText),'text changed');"
         "const style=getComputedStyle(last);"
         "assert(style.color==='rgb(230, 230, 231)' && style.webkitTextFillColor===style.color &&"
         " getComputedStyle(last.parentElement).backgroundColor==='rgb(11, 11, 12)' &&"
         " getComputedStyle(dialog).scrollBehavior==='auto','reader colors or scroll behavior');"
         "dialog.scrollTop=dialog.scrollHeight;await tick();"
         "const end=dialog.scrollTop;"
         "assert(end>innerHeight && last.getBoundingClientRect().bottom<=innerHeight+1 &&"
         " last.getBoundingClientRect().bottom>0,'last paragraph not reachable');"
         "for(let i=0;i<4;i++){main.className='version-'+i;await tick();window.paint();"
         " assert(reader()===dialog && Math.abs(dialog.scrollTop-end)<2,'reader moved');}"
         "root.querySelector('button').click();"
         "for(let i=0;i<20 && dialog.isConnected;i++)await tick();"
         "if(silent || intact){await new Promise(r=>setTimeout(r,700));window.paint()}"
         "assert(!dialog.isConnected && !reader() && !clicks,'return to page');"
         "const remaining=manual||intact?32:silent?31:headline?0:6;"
         "assert(main.querySelectorAll('article p:not([hidden])').length===remaining,'story was rewritten');"
         "return true;";
    [view callAsyncJavaScript:test arguments:@{@"off":@(self.off),@"scenario":scenario} inFrame:nil
        inContentWorld:WKContentWorld.defaultClientWorld completionHandler:^(id result,NSError *error) {
            if (error || ![result isEqual:@YES]) {
                NSLog(@"Reader check failed (%@): %@",scenario,error);
                exit(2);
            }
            puts(self.off ? "PASS WebKit reader site opt-out." :
                 [scenario isEqual:@"manual"] ? "PASS WebKit manual reader from the toolbar message through the final paragraph." :
                 [scenario isEqual:@"headline"] ? "PASS WebKit full reader after replacement with a headline only." :
                 [scenario isEqual:@"intact"] ? "PASS WebKit automatic reader for a paywall over an intact story." :
                 [scenario isEqual:@"silent"] ? "PASS WebKit automatic reader after one paragraph disappears without a popup." :
                 "PASS WebKit reader text through final paragraph, contrast, scrolling, protected login and return.");
            if (self.readerChecks.count > 1) {
                self.readerChecks = [self.readerChecks subarrayWithRange:NSMakeRange(1,self.readerChecks.count-1)];
                [view loadHTMLString:self.readerHTML baseURL:[NSURL URLWithString:@"https://publisher.test/article"]];
                return;
            }
            exit(0);
        }];
}

- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    if (self.readerChecks.count) { [self checkReader:view]; return; }
    if (self.article || self.toggle) {
        NSString *test = self.toggle ?
            @"const panel=document.getElementById('articlePanel'), button=document.getElementById('articleOption');"
             "const open=document.getElementById('openReader');"
             "const wait=()=>new Promise(r=>setTimeout(r,30));"
             "await wait();"
             "if(panel.hidden || open.hidden || opens!==0 || document.getElementById('site').textContent!=='publisher.test')return false;"
             "button.click();await wait();"
             "if(button.getAttribute('aria-checked')!=='false'||!settings['articleOff:publisher.test']"
             "||!open.hidden || document.getElementById('reload').hidden) return false;"
             "button.click();await wait();"
             "if(open.hidden || open.disabled || opens!==0) return false;"
             "open.click();await wait();"
             "return opens===1 && button.getAttribute('aria-checked')==='true'&&Object.keys(settings).length===0;"
        :
            @"const visible=e=>e && e.isConnected && getComputedStyle(e).visibility!=='hidden' && e.getClientRects().length>0;"
             "const wait=()=>new Promise(r=>setTimeout(r,35));"
             "const modal=document.getElementById('offer');"
             "if(!modal||!visible(document.querySelector('article')))return false;"
             "const reader=()=>document.querySelector('dialog[open][data-zap-reader]');"
             "for(let n=0;n<40&&!reader();n++){window.paint();await wait();if(off&&n===5)break;}"
             "if(window.settingKey!=='articleOff:publisher.test'||window.site!=='publisher.test')return false;"
             "if(off)return !reader()&&visible(modal)&&getComputedStyle(document.body).overflowY==='hidden';"
             "if(!reader()||window.readerRoot?.querySelectorAll('article p').length!==18)return false;"
             "window.readerRoot.querySelector('button').click();"
             "for(let n=0;n<20;n++){await wait();window.paint()}"
             "if(reader()||visible(modal)||getComputedStyle(document.body).overflowY==='hidden')return false;"
             "const signIn=document.createElement('div');"
             "signIn.setAttribute('role','dialog');signIn.setAttribute('aria-modal','true');"
             "signIn.style.cssText='position:fixed;inset:0';"
             "signIn.innerHTML='<h2>Sign in</h2><input type=password>';"
             "document.body.append(signIn);await wait();await wait();"
             "return visible(signIn)&&visible(document.querySelector('article'));";
        [view callAsyncJavaScript:test arguments:@{@"off":@(self.off)} inFrame:nil
            inContentWorld:WKContentWorld.defaultClientWorld completionHandler:^(id result,NSError *error) {
                if (error || ![result isEqual:@YES]) {
                    NSLog(@"Article check failed (off=%d, toolbar=%d): %@",self.off,self.toggle,error);
                    exit(2);
                }
                puts(self.toggle ? "PASS WebKit toolbar opt-out, restore and manual reader command." :
                     self.off ? "PASS WebKit article site opt-out." :
                     "PASS WebKit automatic reader for an initial overlay, scroll restoration and unaffected login.");
                exit(0);
            }];
        return;
    }
    if (self.streaming) {
        [view evaluateJavaScript:@"window.firstRead === false && window.hasAdBlocker === 'changed'"
            completionHandler:^(id result,NSError *error) {
                if (error || ![result isEqual:@YES]) { NSLog(@"Playback flag failed: %@",error); exit(2); }
                [view callAsyncJavaScript:@"return window.validRequest === true;"
                    arguments:@{} inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
                    completionHandler:^(id result, NSError *error) {
                        if (error || ![result isEqual:@YES]) { NSLog(@"Playback request failed: %@",error); exit(2); }
                        puts("PASS WebKit early playback flag, type safety and isolated DNS request.");
                        exit(0);
                    }];
            }];
        return;
    }
    NSString *test =
        @"const main = document.querySelector('video');"
         "const player = main.parentElement;"
         "const assert = (condition, msg) => { if (!condition) throw Error(msg); };"
         "assert(!('adSlots' in ytInitialPlayerResponse) && !('playerAds' in ytInitialPlayerResponse)"
         " && !('adPlacements' in ytInitialPlayerResponse), 'initial response');"
         "assert(ytInitialPlayerResponse.videoDetails.videoId === 'test', 'video data');"
         "assert(!JSON.parse('{\"videoDetails\":{},\"playerAds\":[]}').playerAds, 'player JSON');"
         "assert(JSON.parse('{\"playerAds\":[]}').playerAds, 'unrelated JSON');"
         "assert(!main.muted && !main.style.opacity, 'normal playback');"
         "player.classList.add('ad-showing');"
         "await Promise.resolve();"
         "assert(main.muted && main.style.opacity === '0' && main.playbackRate === 1, 'ad fallback');"
         "player.classList.remove('ad-showing');"
         "await Promise.resolve();"
         "assert(!main.muted && !main.style.opacity && main.playbackRate === 1, 'restoration');"
         "const chapters=[[0,'Intro'],[80,'Paid promotion'],[102,'Explanation']].map(([start,title])=>"
         "({chapterRenderer:{timeRangeStartMillis:start*1000,title:{simpleText:title}}}));"
         "window.ytInitialData={currentVideoEndpoint:{watchEndpoint:{videoId:'zap-test-00'}},playerOverlays:"
         "{playerOverlayRenderer:{playerBar:{multiMarkersPlayerBarRenderer:{markersMap:[{key:'DESCRIPTION_CHAPTERS',value:{chapters}}]}}}}};"
         "return true;";
    [view callAsyncJavaScript:test arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
        completionHandler:^(id result, NSError *error) {
            if (error || ![result isEqual:@YES]) {
                NSLog(@"Player check failed: %@", error);
                exit(2);
            }
            NSString *sponsors =
                @"const video=document.querySelector('video');"
                 "Object.defineProperties(video,{duration:{value:300},paused:{value:false},"
                 "currentTime:{value:21,writable:true}});"
                 "video.dispatchEvent(new Event('playing'));"
                 "for(let n=0;n<20&&video.currentTime!==40;n++) await new Promise(r=>setTimeout(r,10));"
                 "if(video.currentTime!==40)return false;"
                 "video.currentTime=82;video.dispatchEvent(new Event('timeupdate'));"
                 "return video.currentTime===102;";
            [view callAsyncJavaScript:sponsors arguments:@{} inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
              completionHandler:^(id ok, NSError *problem) {
                if (problem || ![ok isEqual:@YES]) {
                    NSLog(@"Sponsor check failed: %@", problem);
                    exit(2);
                }
                puts("PASS WebKit player filtering, unrelated JSON, playback restoration, opt-in sponsor seeking and labeled chapter skipping.");
                exit(0);
              }];
        }];
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        BOOL streaming = argc==3 && strcmp(argv[2],"--streaming")==0;
        BOOL headline = argc==3 && strcmp(argv[2],"--reader-headline")==0;
        BOOL manual = argc==3 && strcmp(argv[2],"--reader-manual")==0;
        BOOL reader = headline || manual || (argc==3 && (strcmp(argv[2],"--reader")==0 || strcmp(argv[2],"--reader-off")==0));
        BOOL off = argc==3 && (strcmp(argv[2],"--article-off")==0 || strcmp(argv[2],"--reader-off")==0);
        BOOL article = reader || off || (argc==3 && strcmp(argv[2],"--article")==0);
        BOOL toggle = argc==3 && strcmp(argv[2],"--article-toggle")==0;
        if (argc != 2 && !streaming && !article && !toggle) return 1;
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        NSString *path = @(argv[1]);
        NSData *data = [NSData dataWithContentsOfFile:[path stringByAppendingPathComponent:@"manifest.json"]];
        NSDictionary *manifest = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (article) {
            // Offscreen WebKit has no foreground tab or animation frames. Supply
            // a deterministic first frame in the test's isolated world only.
            NSString *fixture =
                @"Object.defineProperty(document,'hidden',{value:false});"
                 "const frames=new Map();let nextFrame=0;"
                 "window.requestAnimationFrame=fn=>{frames.set(++nextFrame,fn);return nextFrame};"
                 "window.cancelAnimationFrame=id=>frames.delete(id);"
                 "window.paint=()=>{const batch=[...frames.values()];frames.clear();"
                 " for(const fn of batch)fn(performance.now())};"
                 "const attach=Element.prototype.attachShadow;"
                 "Element.prototype.attachShadow=function(options){"
                 " const root=attach.call(this,options);window.readerRoot=root;return root};";
            [config.userContentController addUserScript:[[WKUserScript alloc]
                initWithSource:fixture injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                forMainFrameOnly:YES inContentWorld:WKContentWorld.defaultClientWorld]];
        }
        for (NSDictionary *script in manifest[@"content_scripts"]) {
          for (NSString *name in script[@"js"]) {
            if (toggle || [name hasPrefix:@"playback"] != streaming || [name hasPrefix:@"articles"] != article) continue;
            NSString *file = [path stringByAppendingPathComponent:name];
            NSString *source = [NSString stringWithContentsOfFile:file encoding:NSUTF8StringEncoding error:nil];
            if (!source) return 1;
            // Supply the host and synthetic segment message for this view only.
            // No SponsorBlock connection, website load or live video.
            NSString *wrapped = [NSString stringWithFormat:
                @"((location) => {\n%@\n})({protocol:'https:',hostname:'www.youtube.com',"
                 "href:'https://www.youtube.com/watch?v=zap-test-00'});", source];
            if (streaming) {
                wrapped = [NSString stringWithFormat:
                    @"((location,browser)=>{globalThis.browser=browser;\n%@\n})({origin:'https://www.paramountplus.com'},"
                     "{runtime:{sendMessage:async m=>{window.validRequest=m.kind==='playerActive'"
                     "&&Object.keys(m).length===1;return {ok:true};}}});",source];
            }
            if (article) {
                wrapped = source;
                if ([name isEqual:@"articles-safari.js"]) {
                    wrapped = [NSString stringWithFormat:
                        @"globalThis.browser={runtime:{id:'test',onMessage:{addListener:fn=>{"
                         "window.send=async(msg,id)=>{let reply;const result=fn(msg,{id},v=>reply=v);"
                         "if(result===true)for(let i=0;i<20 && !reply;i++)await new Promise(r=>setTimeout(r,10));"
                         "return reply??result};"
                         "fn({kind:'articleSite'},{id:'test'},v=>window.site=v.site)}}},"
                         "storage:{local:{get:async key=>{window.settingKey=key;return {[key]:%@};}}}};\n%@",
                         off ? @"true" : @"false",source];
                }
            }
            if ([name isEqual:@"sponsor-player.js"]) {
                wrapped = [@"globalThis.browser={storage:{local:{get:async()=>({sponsorMode:'on'})},"
                           "onChanged:{addListener(){}}},runtime:{sendMessage:async m=>"
                           "m.kind==='sponsorStatus'?{mode:'on',desktop:'on'}:"
                           "m.kind==='sponsorSegments'&&m.id==='zap-test-00'&&m.mode==='on'?[[19,40,300]]:[]}};"
                           stringByAppendingString:wrapped];
            }
            WKContentWorld *world = [script[@"world"] isEqual:@"MAIN"] ?
                WKContentWorld.pageWorld : WKContentWorld.defaultClientWorld;
            [config.userContentController addUserScript:[[WKUserScript alloc]
                initWithSource:wrapped injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                forMainFrameOnly:![script[@"all_frames"] boolValue] inContentWorld:world]];
          }
        }
        if (toggle) {
            NSString *source = [NSString stringWithContentsOfFile:[path stringByAppendingPathComponent:@"articles-toggle.js"]
                                                           encoding:NSUTF8StringEncoding error:nil];
            if (!source) return 1;
            NSString *wrapped = [@"globalThis.settings={};globalThis.opens=0;globalThis.browser={"
                                 "tabs:{query:async()=>[{id:1}],sendMessage:async(id,msg,opts)=>{"
                                 "if(id!==1 || opts?.frameId!==0)throw Error('wrong tab or frame');"
                                 "if(msg.kind==='articleSite')return {site:'publisher.test'};"
                                 "if(msg.site!=='publisher.test')throw Error('wrong site');"
                                 "if(msg.kind==='readerStatus')return {available:true};"
                                 "if(msg.kind==='openReader'){opens++;return {opened:true}}}},"
                                 "storage:{local:{get:async()=>settings,set:async values=>Object.assign(settings,values),"
                                 "remove:async key=>delete settings[key]}}};\n" stringByAppendingString:source];
            [config.userContentController addUserScript:[[WKUserScript alloc]
                initWithSource:wrapped injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                forMainFrameOnly:YES inContentWorld:WKContentWorld.defaultClientWorld]];
        }
        __attribute__((objc_precise_lifetime)) PlayerCheck *delegate = [PlayerCheck new];
        __attribute__((objc_precise_lifetime)) WKWebView *view = [[WKWebView alloc]
            initWithFrame:NSMakeRect(0, 0, 480, 320) configuration:config];
        delegate.streaming = streaming;
        delegate.article = article;
        delegate.off = off;
        delegate.toggle = toggle;
        view.navigationDelegate = delegate;
        if (reader) {
            NSMutableString *html = [NSMutableString stringWithString:
              @"<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\">"
               "<style>dialog,dialog>div{background:white!important;color:white!important;"
               "-webkit-text-fill-color:white!important;scroll-behavior:smooth!important}</style>"
               "<main><article><h1>Route review</h1>"];
            for (int i=1;i<=32;i++) [html appendFormat:
               @"<p>At station %d, the council discussed plans for a wider platform and access to the new tram line. "
                "Residents requested a new crossing near the entrance.</p>",i];
            [html appendString:@"<p hidden>Hidden material must be excluded.</p></article></main>"];
            delegate.readerChecks = headline ? @[@"headline"] : manual ? @[@"manual"] : off ? @[@"off"] :
                @[@"preview", @"intact", @"silent"];
            delegate.readerHTML = html;
            [view loadHTMLString:html baseURL:[NSURL URLWithString:@"https://publisher.test/article"]];
        } else if (article) {
            NSMutableString *html = [NSMutableString stringWithString:
              @"<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\">"
               "<meta property='og:type' content='article'><body style='overflow:hidden'><article><h1>Test article</h1>"];
            for (int i=0;i<18;i++) [html appendFormat:
               @"<p>Test paragraph %d. This text is rendered with the initial page so the reader can scroll normally when the subscription popup is closed.</p>", i];
            [html appendString:@"</article><div id='offer' class='subscription-modal' role='dialog' aria-modal='true' "
                                "style='position:fixed;inset:0;background:white;z-index:1000'>"
                                "<h2>Subscribe to continue reading</h2><button aria-label='Close'>Close</button></div>"];
            [view loadHTMLString:html baseURL:[NSURL URLWithString:@"https://publisher.test/article"]];
        } else if (toggle) {
            NSString *html = [NSString stringWithContentsOfFile:[path stringByAppendingPathComponent:@"sponsor.html"]
                                                      encoding:NSUTF8StringEncoding error:nil];
            [view loadHTMLString:[html stringByReplacingOccurrencesOfString:@"<head>" withString:
                @"<head><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'\">"] baseURL:nil];
        } else if (streaming) {
            [view loadHTMLString:@"<!doctype html><script>window.hasAdBlocker=true;window.firstRead=window.hasAdBlocker;"
                                  "window.hasAdBlocker='changed';</script>" baseURL:nil];
        } else
        [view loadHTMLString:
            @"<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; script-src 'unsafe-inline'\">"
             "<script>var ytInitialPlayerResponse={videoDetails:{videoId:'test'},adSlots:[],adPlacements:[],playerAds:[]};</script>"
             "<div id='movie_player'><video class='html5-main-video'></video></div>" baseURL:nil];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:reader ? 65 : 25]];
        return 3;
    }
}
