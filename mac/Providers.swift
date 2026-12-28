import Foundation

/// A resource link can be the click-through destination. An SDK identifier
/// cannot establish the network origin of a banner. Keep those separate.
struct ProviderClue: Equatable {
    let provider: String
    let evidence: String

    static func find(identifiers: [String], host: String?) -> ProviderClue? {
        let signatures: [(String,String)] = [
            ("adsjumbo-ad","AdsJumbo"), ("adsjumbobannerad","AdsJumbo"), ("owadview","Overwolf"),
            ("owad","Overwolf"), ("adviversead","Adviverse"), ("prebid","Prebid"),
            ("playwire","Playwire"), ("div-gpt-ad","Google Publisher Tag"),
            ("google-ads-iframe","Google Publisher Tag"),
            ("adviverse","Adviverse"), ("pubfinity","Pubfinity"),
            ("vungle","Vungle"), ("braze-content-card","Braze Content Cards")
        ]
        for id in identifiers where id.utf8.count <= 64 {
            let key = id.lowercased().replacingOccurrences(of: "_", with: "-").replacingOccurrences(of: ".", with: "-")
            for (mark, label) in signatures where key == mark || key.hasPrefix(mark + "-") {
                return ProviderClue(provider: label, evidence: "element ID")
            }
        }
        guard let host else { return nil }
        let providers = [
            "serve.adviverse.com":"Adviverse", "adsjumbo.com":"AdsJumbo",
            "securepubads.g.doubleclick.net":"Google Publisher Tag",
            "googleads.g.doubleclick.net":"Google Ads",
            "ad.doubleclick.net":"Google Ads",
            "pagead2.googlesyndication.com":"Google Ads",
            "ads.pubmatic.com":"PubMatic", "ib.adnxs.com":"Microsoft Advertising"
        ]
        let canonical = host.lowercased()
        return providers[canonical].map { ProviderClue(provider: $0,evidence: "link host") }
    }
}
