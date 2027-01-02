import Foundation
import CryptoKit
import SafariServices

// Fixed endpoint and operation. No site, tab, account or video data crosses
// this boundary. A response contains only the signed host/marker projection.
@objc(ZapBrowserHandler)
final class ZapBrowserHandler: NSObject, NSExtensionRequestHandling {
    private struct Envelope: Decodable { let Payload, Signature: Data }
    private struct Feed: Decodable {
        let Schema, Published: Int
        let Repository, Version, Channel, Notice: String
        let Hosts, Markers: [String]
    }
    private static let limit = 330_000
    private static let endpoint = URL(string: "https://github.com/IcarusMoth/Zap/releases/download/zap-filters/Zap-web.json")!
    private static let host = try! NSRegularExpression(pattern: #"\A(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\z"#)
    private static let marker = try! NSRegularExpression(pattern: #"\A[a-z0-9][a-z0-9-]{4,62}[a-z0-9]\z"#)

    private static func valid(_ values: [String], limit: Int, pattern: NSRegularExpression) -> Bool {
        guard (1...limit).contains(values.count) else { return false }
        var previous = ""
        for value in values {
            guard value.utf8.count <= 253, value > previous,
                  pattern.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil else { return false }
            previous = value
        }
        return true
    }

    static func verify(_ data: Data, key: Data, now: Int) -> [String: Any]? {
        let decoder = JSONDecoder()
        guard data.count <= limit,
              let envelope = try? decoder.decode(Envelope.self, from: data),
              envelope.Payload.count <= 245_000,
              let pin = try? Curve25519.Signing.PublicKey(rawRepresentation: key),
              pin.isValidSignature(envelope.Signature, for: envelope.Payload),
              let feed = try? decoder.decode(Feed.self, from: envelope.Payload),
              feed.Schema == 1, feed.Repository == "IcarusMoth/Zap", feed.Channel == "web",
              feed.Version == String(feed.Published), (now-864_000...now+3600).contains(feed.Published),
              (100...4096).contains(feed.Notice.utf8.count),
              valid(feed.Hosts, limit: 8000, pattern: host),
              valid(feed.Markers, limit: 48, pattern: marker) else { return nil }
        return ["version": feed.Version, "hosts": feed.Hosts, "markers": feed.Markers, "notice": feed.Notice]
    }

    private static func download() async throws -> [String: Any]? {
        guard let url = Bundle.main.url(forResource: "web-filter", withExtension: "pub"),
              let key = try? Data(contentsOf: url), key.count == 32 else { return nil }
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let (stream, response) = try await session.bytes(from: endpoint)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url?.scheme == "https",
              ["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].contains(http.url?.host ?? ""),
              http.expectedContentLength <= Int64(limit) else { return nil }
        var data = Data()
        for try await byte in stream {
            guard data.count < limit else { return nil }
            data.append(byte)
        }
        return verify(data, key: key, now: Int(Date().timeIntervalSince1970))
    }

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any]
        Task {
            var result: [String: Any] = ["ok": false]
            if message?.count == 2, message?["v"] as? Int == 1, message?["webOnly"] as? Bool == true,
               let web = try? await Self.download() {
                result = ["ok": true, "web": web]
            }
            let output = NSExtensionItem()
            output.userInfo = [SFExtensionMessageKey: result]
            context.completeRequest(returningItems: [output])
        }
    }
}
