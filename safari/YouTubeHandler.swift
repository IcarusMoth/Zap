import SafariServices
import Darwin

// These operations use fixed local files. The browser cannot supply a hostname,
// path, video identifier, duration or preference value.
@objc(ZapYouTubeHandler)
final class ZapYouTubeHandler: NSObject, NSExtensionRequestHandling {
    static let relative = "/Library/Application Support/Zap/"

    private static func regularSize(_ fd: Int32) -> Int? {
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_uid == getuid(), info.st_nlink == 1 else { return nil }
        return Int(info.st_size)
    }

    static func mode(at path: String) -> String {
        let fd = Darwin.open(path, O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { return errno == ENOENT ? "unset" : "off" }
        defer { Darwin.close(fd) }
        guard let size = regularSize(fd), (3...10).contains(size) else { return "off" }
        var bytes = [UInt8](repeating: 0, count: 11)
        let count = bytes.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress!, $0.count) }
        guard count == size else { return "off" }
        switch String(decoding: bytes.prefix(count), as: UTF8.self) {
        case "on\n": return "on"
        case "selfpromo\n": return "selfpromo"
        case "both\n": return "both"
        default: return "off"
        }
    }

    static func webPolicy(in folder: String) -> [String:Any]? {
        let fd=Darwin.open(folder + "browser-web.json", O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        guard let size=regularSize(fd), (1...245760).contains(size) else { return nil }
        var data=Data(count:size)
        let now=Int64(Date().timeIntervalSince1970)
        guard data.withUnsafeMutableBytes({ Darwin.read(fd,$0.baseAddress!,size) }) == size,
              let payload=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let version=payload["version"] as? String, let stamp=Int64(version),
              (now-864000...now+3600).contains(stamp),
              let hosts=payload["hosts"] as? [String], hosts.count<=8000,
              let markers=payload["markers"] as? [String], markers.count<=48 else { return nil }
        return ["version":version,"hosts":hosts,"markers":markers]
    }

    static func playback(in folder: String) -> Int64? {
        let flags = O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK
        let enabled = Darwin.open(folder + "playback-enabled.txt", O_RDONLY | flags)
        guard enabled >= 0 else { return nil }
        defer { Darwin.close(enabled) }
        var marker: UInt8 = 0
        guard regularSize(enabled) == 1, Darwin.read(enabled, &marker, 1) == 1,
              marker == UInt8(ascii: "1") else { return nil }

        // A file-scoped entitlement cannot rename a sibling temporary file.
        // Validate the opened descriptor before replacing any bytes.
        let fd = Darwin.open(folder + "playback-until.txt", O_RDWR | O_CREAT | flags, 0o600)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        guard let size = regularSize(fd), (0...19).contains(size) else { return nil }
        if size > 0 {
            var bytes = [UInt8](repeating: 0, count: size)
            let count = bytes.withUnsafeMutableBytes { Darwin.pread(fd, $0.baseAddress!, size, 0) }
            guard count == size, bytes.allSatisfy({ (48...57).contains($0) }) else { return nil }
        }
        let until = Int64(Date().timeIntervalSince1970) + 100
        let bytes = Array(String(until).utf8)
        let written = bytes.withUnsafeBytes { Darwin.pwrite(fd, $0.baseAddress!, $0.count, 0) }
        guard written == bytes.count, ftruncate(fd, off_t(written)) == 0 else { return nil }
        return until
    }

    static func reply(to items: [Any], folder: () -> String?) -> NSExtensionItem {
        let output = NSExtensionItem()
        output.userInfo = [SFExtensionMessageKey: ["ok": false]]
        guard items.count == 1, let item = items.first as? NSExtensionItem,
              let request = item.userInfo?[SFExtensionMessageKey] as? [String: Any],
              request.count == 2, let version = request["v"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              let flag = (request["sponsorOnly"] ?? request["playback"] ?? request["webOnly"]) as? NSNumber,
              CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue,
              let folder = folder() else { return output }
        if request["sponsorOnly"] != nil {
            let mode = mode(at: folder + "sponsor-mode.txt")
            output.userInfo = [SFExtensionMessageKey: ["ok": true, "sponsorMode": mode]]
        } else if request["webOnly"] != nil {
            if let web = webPolicy(in:folder) {
                output.userInfo = [SFExtensionMessageKey: ["ok":true,"web":web]]
            }
        } else if let until = playback(in: folder) {
            output.userInfo = [SFExtensionMessageKey: ["ok": true, "playbackUntil": until]]
        }
        return output
    }

    func beginRequest(with context: NSExtensionContext) {
        // A sandbox container has its own HOME. Resolve the account directory.
        let item = Self.reply(to: context.inputItems) {
            guard let user = getpwuid(getuid()) else { return nil }
            return String(cString: user.pointee.pw_dir) + Self.relative
        }
        context.completeRequest(returningItems: [item])
    }
}
