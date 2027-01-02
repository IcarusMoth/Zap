import Foundation
import CryptoKit

// macOS host test. Use a temporary in-memory signing identity and no network.
@main
enum FeedCheck {
    static func main() throws {
        let signer = Curve25519.Signing.PrivateKey()
        let pin = signer.publicKey.rawRepresentation
        let now = Int(Date().timeIntervalSince1970)
        let doc: [String: Any] = [
            "Schema": 1, "Published": now, "Repository": "IcarusMoth/Zap",
            "Version": String(now), "Channel": "web", "Notice": String(repeating: "x", count: 128),
            "Hosts": ["blocked.example.org"], "Markers": ["sample-label"]
        ]
        func signed(_ changes: [String: Any]) throws -> Data {
            let data = try JSONSerialization.data(withJSONObject: doc.merging(changes) { _, new in new })
            return try JSONSerialization.data(withJSONObject: [
                "Payload": data.base64EncodedString(), "Signature": signer.signature(for: data).base64EncodedString()
            ])
        }
        let good = try signed([:])
        precondition(ZapBrowserHandler.verify(good, key: pin, now: now)?["version"] as? String == String(now))
        precondition(ZapBrowserHandler.verify(good, key: pin, now: now+864_001) == nil)
        precondition(ZapBrowserHandler.verify(good, key: pin, now: now-3601) == nil)
        precondition(ZapBrowserHandler.verify(good, key: Data(repeating: 1, count: 32), now: now) == nil)
        for change: [String: Any] in [["Repository": "other/repo"], ["Channel": "app"],
            ["Hosts": ["https://wrong.example.org/path"]], ["Markers": ["[class]"]],
            ["Markers": []], ["Hosts": ["b.org","b.org"]]] {
            let bad = try signed(change)
            precondition(ZapBrowserHandler.verify(bad, key: pin, now: now) == nil)
        }
        print("PASS signed feed, wrong key, age limits, repository, channel and invalid data")
        if CommandLine.arguments.count == 3 {
            let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
            let key = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
            guard let result = ZapBrowserHandler.verify(data, key: key, now: now),
                  let hosts = result["hosts"] as? [String] else { fatalError("Invalid feed") }
            print("PASS published web feed with \(hosts.count) verified hosts")
        }
    }
}
