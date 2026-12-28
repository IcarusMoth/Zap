#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 3) return 1;
        NSString *text = [NSString stringWithContentsOfFile:@(argv[1]) encoding:NSUTF8StringEncoding error:nil];
        if (!text) return 1;
        NSURL *url = [NSURL fileURLWithPath:@(argv[2]) isDirectory:YES];
        WKContentRuleListStore *store = [WKContentRuleListStore storeWithURL:url];
        [store compileContentRuleListForIdentifier:@"Zap-Safari-Test" encodedContentRuleList:text completionHandler:^(WKContentRuleList *rules, NSError *error) {
            if (!rules) { NSLog(@"Rule check failed: %@",error); exit(2); }
            puts("PASS WebKit compiled the Safari content blocker in the project test store.");
            exit(0);
        }];
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:120]];
        return 3;
    }
}
