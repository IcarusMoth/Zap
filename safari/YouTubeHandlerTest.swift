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
            let reply = ZapYouTubeHandler.reply(to: [item(request)]) { ZapYouTubeHandler.mode(at: file.path) }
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
            [item(["v": 1, "sponsorOnly": true, "path": "other"])]
        ]
        for items in bad {
            let reply = ZapYouTubeHandler.reply(to: items) { fatalError("invalid request must not read the file") }
            precondition(reply.userInfo?[SFExtensionMessageKey] as? [String: Bool] == ["ok": false])
        }
        print("PASS Safari desktop sponsor modes, malformed requests, missing settings and unsafe files.")
    }
}
