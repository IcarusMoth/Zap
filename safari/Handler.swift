import Foundation

@objc(ZapBlockerHandler)
final class ZapBlockerHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        guard let file = Bundle.main.url(forResource:"blockerList", withExtension:"json") else {
            context.cancelRequest(withError: CocoaError(.fileReadNoSuchFile))
            return
        }
        let provider: NSItemProvider?
        if let data = SafariRules.snapshot(),
           let base = try? Data(contentsOf:file,options:.mappedIfSafe),
           let merged = SafariRules.merged(base:base,data:data,now:Int64(Date().timeIntervalSince1970)) {
            provider = SafariRules.provider(merged)
        } else {
            provider = NSItemProvider(contentsOf:file)
        }
        guard let provider else {
            context.cancelRequest(withError: CocoaError(.fileReadNoSuchFile))
            return
        }
        let list = NSExtensionItem()
        list.attachments = [provider]
        context.completeRequest(returningItems:[list])
    }
}
