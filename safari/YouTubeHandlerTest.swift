import SafariServices
import Darwin

@main enum YouTubeHandlerTest {
    static func main() throws {
        let fm = FileManager.default
        // O_NOFOLLOW_ANY rejects even the system /var and /tmp aliases.
        let folder = URL(fileURLWithPath: "/private/tmp").appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: folder) }
        let file = folder.appendingPathComponent("sponsor-mode.txt")
        let request: [String: Any] = ["v": 1, "sponsorOnly": true]
        func item(_ request: [String: Any]) -> NSExtensionItem {
            let item = NSExtensionItem()
            item.userInfo = [SFExtensionMessageKey: request]
            return item
        }
        func expect(_ mode: String) {
            let reply = ZapYouTubeHandler.reply(to: [item(request)]) { folder.path + "/" }
            let data = reply.userInfo?[SFExtensionMessageKey] as? [String: Any]
            precondition(data?.count == 2 && data?["ok"] as? Bool == true && data?["sponsorMode"] as? String == mode)
        }
        expect("unset")
        for mode in ["on", "off", "selfpromo", "both"] {
            try Data((mode + "\n").utf8).write(to: file, options: .atomic)
            expect(mode)
        }
        for raw in ["", "on", "ON\n", "on\r\n", "on\n\0", "both\non\n", "selfpromo\n ", String(repeating: "x", count: 2048)] {
            try Data(raw.utf8).write(to: file, options: .atomic)
            expect("off")
        }
        try fm.removeItem(at: file)
        let real = folder.appendingPathComponent("other")
        try Data("both\n".utf8).write(to: real)
        try fm.createSymbolicLink(at: file, withDestinationURL: real)
        expect("off")
        try fm.removeItem(at: file)
        try fm.linkItem(at: real, to: file)
        expect("off")
        try fm.removeItem(at: file)
        precondition(mkfifo(file.path, 0o600) == 0)
        expect("off")
        try fm.removeItem(at: file)
        try fm.createDirectory(at: file, withIntermediateDirectories: false)
        expect("off")
        let bad: [[Any]] = [
            [], [item(request), item(request)], [NSExtensionItem()], [item(["v": 1])],
            [item(["v": 2, "sponsorOnly": true])], [item(["v": true, "sponsorOnly": true])],
            [item(["v": 1, "sponsorOnly": 1])], [item(["v": 1, "sponsorOnly": false])],
            [item(["v": 1, "sponsorOnly": true, "path": "other"])],
            [item(["v": 1, "playback": false])], [item(["v": 1, "playback": 1])],
            [item(["v": 1, "playback": "true"])], [item(["v": true, "playback": true])],
            [item(["v": 2, "playback": true])], [item(["v": 1, "other": true])],
            [item(["v": 1, "playback": true, "sponsorOnly": true])],
            [item(["v": 1, "playback": true, "playbackUntil": 9999999999])]
        ]
        for items in bad {
            let reply = ZapYouTubeHandler.reply(to: items) { fatalError("invalid request must not read the file") }
            precondition(reply.userInfo?[SFExtensionMessageKey] as? [String: Bool] == ["ok": false])
        }
        let enabled = folder.appendingPathComponent("playback-enabled.txt")
        let stamp = folder.appendingPathComponent("playback-until.txt")
        func renew(_ directory: URL) -> Int64? {
            let reply = ZapYouTubeHandler.reply(to: [item(["v": 1, "playback": true])]) { directory.path + "/" }
            let data = reply.userInfo?[SFExtensionMessageKey] as! [String: Any]
            if let until = data["playbackUntil"] as? Int64 {
                precondition(data.count == 2 && data["ok"] as? Bool == true)
                return until
            }
            precondition(data.count == 1 && data["ok"] as? Bool == false)
            return nil
        }
        precondition(renew(folder) == nil)
        for raw in ["", "0", "1\n", "01", "1\0", "true", " 1"] {
            try Data(raw.utf8).write(to: enabled)
            precondition(renew(folder) == nil && !fm.fileExists(atPath: stamp.path))
        }
        try fm.removeItem(at: enabled)
        try Data("1".utf8).write(to: real)
        for target in [enabled, stamp] {
            try fm.createSymbolicLink(at: target, withDestinationURL: real)
            precondition(renew(folder) == nil)
            try fm.removeItem(at: target)
            try fm.linkItem(at: real, to: target)
            precondition(renew(folder) == nil)
            try fm.removeItem(at: target)
            precondition(mkfifo(target.path, 0o600) == 0 && renew(folder) == nil)
            try fm.removeItem(at: target)
            try fm.createDirectory(at: target, withIntermediateDirectories: false)
            precondition(renew(folder) == nil)
            try fm.removeItem(at: target)
            if target == enabled { try Data("1".utf8).write(to: enabled) }
        }
        let untouched = try Data(contentsOf: real)
        precondition(untouched == Data("1".utf8))
        let alias = folder.appendingPathComponent("alias")
        try fm.createSymbolicLink(at: alias, withDestinationURL: folder)
        precondition(renew(alias) == nil)
        for prior in [nil, "1234567890123456789"] {
            if let prior { try Data(prior.utf8).write(to: stamp) }
            let start = Int64(Date().timeIntervalSince1970)
            guard let until = renew(folder) else { fatalError("playback renewal failed") }
            precondition(until >= start + 100 && until <= Int64(Date().timeIntervalSince1970) + 100)
            let saved = try Data(contentsOf: stamp)
            precondition(saved == Data(String(until).utf8))
        }
        try Data("unrelated".utf8).write(to: stamp)
        precondition(renew(folder) == nil)
        let saved = try Data(contentsOf: stamp)
        precondition(saved == Data("unrelated".utf8))
        print("PASS Safari sponsor modes, playback expiry, invalid messages and unsafe files.")
    }
}
