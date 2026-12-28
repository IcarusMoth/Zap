import Foundation

/// An AX URL can be a store or landing page. Only promote exact ad endpoints,
/// descendants of ad networks, and unambiguous ad-delivery subdomains.
struct AdMatcher {
    let exact: Set<String>
    let suffix: Set<String>
    static let shared: AdMatcher? = try? AdMatcher(
        exact: Set(Automatic.bundled(maximum: true)), suffix: Set(Automatic.bundled(suffixes: true)))
    // Only needed for an explicit Zap when the live resolver isn't running.
    static func current(_ update: Automatic.Update?) -> AdMatcher? {
        guard let update else {return shared}
        return (try? AdMatcher(exact:Set(update.hosts(.maximum)), suffix:Set(update.hosts(.suffixes)))) ?? shared
    }
    static let networks: Set<String> = ["doubleclick.net","googlesyndication.com","googleadservices.com",
        "adsrvr.org","nitropay.com","adnxs.com","openx.net","smartadserver.com","pubmatic.com",
        "rubiconproject.com","amazon-adsystem.com","applovin.com","applvn.com","admob.com",
        "inmobi.com","vungle.com","adcolony.com","unityads.unity3d.com","criteo.net","adviverse.com","adsjumbo.com","prebid.org","advertising.com","adform.net","ad-delivery.net","yieldmo.com","mopub.com","adtilt.com"]
    static let labels = Set("adserver adservers ad-serving adserving adservice adservices adexchange adnetwork ad-delivery adservercdn ad-bidder ad-bid adtag bannerads banner-ads googleads mobileads videoads video-ads adsdk prebid adsrv adslot adslots adassets ad-banner adrender adclick ads ad-server ad-servers ad-service ad-services adcdn ad-cdn adscdn adimages ad-assets adcreative adcreatives ad-banners audioads audio-ads instreamads inappads adunit adunits ad-unit ad-units ad-render pagead headerbidding openrtb".split(separator:" "))
    static let excluded = Set("www oauth auth login account accounts billing consent update updates install download downloads mail support developer help docs payments status identity api sso settings".split(separator:" "))
    static let local = Set("local localhost localdomain lan internal intranet corp home private invalid onion arpa test example".split(separator:" "))

    private static let protectedNames = Set("ads.google.com ads.apple.com ads.microsoft.com ads.amazon.com ads.facebook.com ads.twitter.com ads.tiktok.com ads.linkedin.com ads.reddit.com ads.x.com ads.spotify.com ads.pinterest.com ads.yahoo.com ads.snapchat.com".split(separator:" ").map(String.init))
    private static let publicSuffixes = Set("co.uk org.uk com.au net.au co.nz co.jp co.in co.za co.kr com.cn com.br com.mx".split(separator:" ").map(String.init))
    static let edgeLabels = Set("edge cdn delivery serve serving static render media secure banner video audio mobile native display interstitial preroll midroll us eu apac na emea asia us-east us-west eu-west eu-central ap-south ap-southeast".split(separator:" "))
    private static func deliveryLabel(_ part: Substring) -> Bool {
        let stem = part.dropLast(part.reversed().prefix(while:{ $0.isNumber }).count)
        guard part.count - stem.count <= 4 else {return false}
        let normalized = stem.count < part.count && stem.last == "-" ? stem.dropLast() : stem
        if labels.contains(normalized) {return true}
        for hyphen in normalized.indices where normalized[hyphen]=="-" {
            let a=normalized[..<hyphen], b=normalized[normalized.index(after:hyphen)...]
            if (edgeLabels.contains(a) && labels.contains(b)) || (labels.contains(a) && edgeLabels.contains(b)) {return true}
        }
        return false
    }

    func candidate(_ raw: String?) -> String? {
        guard let raw, raw.utf8.count <= 254, raw.utf8.allSatisfy({$0 < 128}) else { return nil }
        let name = (raw.hasSuffix(".") ? String(raw.dropLast()) : raw).lowercased()
        guard Automatic.valid(name), !Self.protectedNames.contains(name) else { return nil }
        if exact.contains(name) { return name }
        let parts = name.split(separator:".")
        guard parts.count >= 3, !Self.excluded.contains(parts[0]), !Self.local.contains(parts.last!) else { return nil }
        guard !parts.dropLast().contains(where: { ["auth","login","accounts","checkout","payments","license","licensing","updates","download","signin"].contains($0) }) else {return nil}
        let baseCount = Self.publicSuffixes.contains(parts.suffix(2).joined(separator:".")) ? 3 : 2
        if parts.dropLast(baseCount).contains(where: Self.deliveryLabel) {return name}
        var remaining = name[...]
        while let dot = remaining.firstIndex(of: ".") {
            remaining = remaining[remaining.index(after:dot)...]
            if suffix.contains(String(remaining)) || Self.networks.contains(String(remaining)) { return name }
        }
        return nil
    }

    // Rebuild from the exact installed set. Never re-enable deselected hosts.
    func change(for raw: String?, original: Data) throws -> Automatic? {
        guard let name = candidate(raw) else { return nil }
        let current = try Automatic(original:original, list:[name])
        guard !current.active.contains(name), !current.available.isEmpty else { return nil }
        return try Automatic(original: original, list: current.active + [name])
    }
}
