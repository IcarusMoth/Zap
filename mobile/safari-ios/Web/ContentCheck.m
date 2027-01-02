#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// Offscreen WebKit harness for the packaged phone scripts, with an isolated
// page and no website requests, persistent profile or extension installation.
@interface Fixture : NSObject <WKNavigationDelegate>
@end
@implementation Fixture
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    NSString *test =
        @"const check = (ok,label)=>{if(!ok)throw Error(label)};"
         "const wait=()=>new Promise(r=>setTimeout(r,30));"
         "const visible=el=>el.isConnected&&el.getClientRects().length>0&&getComputedStyle(el).visibility==='visible';"
         "const modal=html=>{const el=document.createElement('section');"
         " el.setAttribute('role','dialog');el.style.cssText='position:fixed;inset:10px;background:white;z-index:6000';"
         " el.innerHTML=html;document.body.append(el);return el};"
         "async function gone(el){for(let n=0;n<60&&visible(el);n++)await wait();check(!visible(el),'modal is visible')}"
         "for(let n=0;n<30&&!window.ZapOptions;n++)await wait();check(window.ZapOptions?.cookies,'startup');"
         "const clicks=[];document.addEventListener('click',e=>{clicks.push(e.target.id);"
         " if(e.target.id==='reject')e.target.parentElement.remove()});"
         "const cookies=modal('<h2>We use cookies</h2><button id=accept>Accept all</button><button id=reject>Reject all</button>');"
         "await gone(cookies);check(clicks.join() === 'reject','cookie controls');"
         "document.body.style.overflow='hidden';"
         "const ad=modal('<h2>It looks like you are using an ad <span>blocker</span></h2><p>Please disable it to continue reading.</p><button id=allow>Allow ads</button>');"
         "await gone(ad);check(clicks.join() === 'reject','unexpected activation');"
         "check(getComputedStyle(document.body).overflowY!=='hidden','page lock');"
         "const slot=document.createElement('div');slot.className='leaderboard';"
         "slot.innerHTML='<iframe title=Advertisement src=\"\"></iframe><a href=#fallback><img width=150 height=70 alt=Advertisement></a>';"
         "document.body.append(slot);await gone(slot);check(!visible(slot.querySelector('img')),'fallback');"
         "const main=document.querySelector('main');main.inert=true;document.body.style.overflow='hidden';"
         "const portal=document.createElement('div');portal.style.cssText='position:fixed;inset:0';"
         "portal.innerHTML='<h2>It looks like you are using an ad <span>blocker</span></h2><p>Ads help us offer free content.</p><button>Please allow ads to continue</button>';"
         "document.body.append(portal);await gone(portal);check(!main.inert&&getComputedStyle(document.body).overflowY!=='hidden','fixed portal lock');"
         "const login=modal('<h2>Sign in</h2><input type=password><p>Disable your ad blocker</p>');"
         "await wait();await wait();check(visible(login)&&visible(document.querySelector('main')),'login');"
         "return true";
    [view callAsyncJavaScript:test arguments:@{} inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
         completionHandler:^(id ok,NSError *error) {
             if (![ok isEqual:@YES]) { NSLog(@"Content check failed %@", error); exit(1); }
             [view evaluateJavaScript:@"navigator.globalPrivacyControl===true" completionHandler:^(id signal, NSError *e) {
                 if (![signal isEqual:@YES]) { NSLog(@"Missing privacy signal %@",e); exit(2); }
                 puts("PASS mobile web scripts in macOS WebKit, privacy signal, cookie rejection, ad-blocker prompt, blank ad frame and fallback, fixed portal, scroll restoration and login");
                 exit(0);
             }];
         }];
}
@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 1;
        NSApplication.sharedApplication.activationPolicy = NSApplicationActivationPolicyProhibited;
        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        WKUserContentController *scripts = config.userContentController;
        NSString *base = @(argv[1]);
        NSData *data = [NSData dataWithContentsOfFile:[base stringByAppendingPathComponent:@"manifest.json"]];
        NSDictionary *manifest = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        NSString *stub =
            @"globalThis.browser={runtime:{id:'test',getURL:s=>'extension://test/'+s,"
             "getManifest:()=>({action:{default_popup:'sponsor.html'}}),onMessage:{addListener(){}}},"
             "storage:{local:{get:async()=>({})},onChanged:{addListener(){}}}};"
             "Object.defineProperty(document,'hidden',{value:false});"
             "window.requestAnimationFrame=fn=>setTimeout(fn,16);window.cancelAnimationFrame=clearTimeout;";
        [scripts addUserScript:[[WKUserScript alloc] initWithSource:stub injectionTime:WKUserScriptInjectionTimeAtDocumentStart
            forMainFrameOnly:YES inContentWorld:WKContentWorld.defaultClientWorld]];
        for (NSDictionary *entry in manifest[@"content_scripts"]) {
            if (![entry[@"matches"] containsObject:@"https://*/*"]) continue;
            WKContentWorld *world = [entry[@"world"] isEqual:@"MAIN"] ? WKContentWorld.pageWorld : WKContentWorld.defaultClientWorld;
            for (NSString *file in entry[@"js"]) {
                NSString *source = [NSString stringWithContentsOfFile:[base stringByAppendingPathComponent:file]
                    encoding:NSUTF8StringEncoding error:nil];
                if (!source) return 2;
                [scripts addUserScript:[[WKUserScript alloc] initWithSource:source injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                    forMainFrameOnly:YES inContentWorld:world]];
            }
        }
        __attribute__((objc_precise_lifetime)) Fixture *fixture = [Fixture new];
        __attribute__((objc_precise_lifetime)) WKWebView *view = [[WKWebView alloc]
            initWithFrame:NSMakeRect(0,0,390,844) configuration:config];
        view.navigationDelegate = fixture;
        [view loadHTMLString:@"<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\"><main><article>Local page</article></main>"
            baseURL:[NSURL URLWithString:@"https://fixture.test/article"]];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:25]];
        return 3;
    }
}
