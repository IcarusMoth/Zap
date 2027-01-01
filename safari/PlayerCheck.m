#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// Exercise the packaged JavaScript in separate WebKit worlds. No window,
// profile, player requests, media files or navigation to a real site.
@interface PlayerCheck : NSObject <WKNavigationDelegate>
@property BOOL streaming;
@property BOOL article;
@property BOOL off;
@property BOOL toggle;
@end

@implementation PlayerCheck
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    if (self.article || self.toggle) {
        NSString *test = self.toggle ?
            @"const panel=document.getElementById('articlePanel'), button=document.getElementById('articleOption');"
             "const wait=()=>new Promise(r=>setTimeout(r,30));"
             "await wait();"
             "if(panel.hidden || document.getElementById('site').textContent!=='publisher.test')return false;"
             "button.click();await wait();"
             "if(button.getAttribute('aria-checked')!=='false'||!settings['articleOff:publisher.test']"
             "||document.getElementById('reload').hidden) return false;"
             "button.click();await wait();"
             "return button.getAttribute('aria-checked')==='true'&&Object.keys(settings).length===0;"
        :
            @"const visible=e=>e && e.isConnected && getComputedStyle(e).visibility!=='hidden' && e.getClientRects().length>0;"
             "const wait=()=>new Promise(r=>setTimeout(r,35));"
             "const modal=document.getElementById('offer');"
             "if(!modal||!visible(document.querySelector('article')))return false;"
             "for(let n=0;n<40&&visible(modal);n++){await wait(); if(off&&n===5)break;}"
             "if(window.settingKey!=='articleOff:publisher.test'||window.site!=='publisher.test')return false;"
             "if(off)return visible(modal)&&getComputedStyle(document.body).overflowY==='hidden';"
             "if(visible(modal)||getComputedStyle(document.body).overflowY==='hidden')return false;"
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
                puts(self.toggle ? "PASS WebKit toolbar opt-out and restore." :
                     self.off ? "PASS WebKit article site opt-out." :
                     "PASS WebKit article overlay, scroll restoration and unaffected login.");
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
        BOOL off = argc==3 && strcmp(argv[2],"--article-off")==0;
        BOOL article = off || (argc==3 && strcmp(argv[2],"--article")==0);
        BOOL toggle = argc==3 && strcmp(argv[2],"--article-toggle")==0;
        if (argc != 2 && !streaming && !article && !toggle) return 1;
        [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        NSString *path = @(argv[1]);
        NSData *data = [NSData dataWithContentsOfFile:[path stringByAppendingPathComponent:@"manifest.json"]];
        NSDictionary *manifest = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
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
                        @"globalThis.browser={runtime:{id:'test',onMessage:{addListener:fn=>"
                         "fn({kind:'articleSite'},{id:'test'},v=>window.site=v.site)}},"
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
            NSString *wrapped = [@"globalThis.settings={};globalThis.browser={"
                                 "tabs:{query:async()=>[{id:1}],sendMessage:async()=>({site:'publisher.test'})},"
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
        if (article) {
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
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:25]];
        return 3;
    }
}
