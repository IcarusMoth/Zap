import SafariServices
import Darwin

// The Safari web extension may ask for two desktop preferences. It cannot
// select a file or change those preferences, and it needs no video identifier.
@objc(ZapYouTubeHandler)
final class ZapYouTubeHandler: NSObject, NSExtensionRequestHandling {
    static let relative = "/Library/Application Support/Zap/sponsor-mode.txt"

    static func mode(at path: String) -> String {
        let fd = Darwin.open(path, O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { return errno == ENOENT ? "unset" : "off" }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_uid == getuid(), info.st_nlink == 1,
              (3...10).contains(info.st_size) else { return "off" }
        var bytes = [UInt8](repeating: 0, count: 11)
        let count = bytes.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress!, $0.count) }
        guard count == info.st_size else { return "off" }
        switch String(decoding: bytes.prefix(count), as: UTF8.self) {
        case "on\n": return "on"
        case "selfpromo\n": return "selfpromo"
        case "both\n": return "both"
        default: return "off"
        }
    }

    // The sandbox container has its own HOME. Resolve the account directory
    // independently, then open only the path in the read-only entitlement.
    private static func desktopMode() -> String {
        guard let user = getpwuid(getuid()) else { return "off" }
        return mode(at: String(cString: user.pointee.pw_dir) + relative)
    }

    static func reply(to items: [Any], read: () -> String) -> NSExtensionItem {
        let output = NSExtensionItem()
        guard items.count == 1, let item = items.first as? NSExtensionItem,
              let request = item.userInfo?[SFExtensionMessageKey] as? [String: Any],
              request.count == 2, let version = request["v"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              let flag = request["sponsorOnly"] as? NSNumber,
              CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue else {
            output.userInfo = [SFExtensionMessageKey: ["ok": false]]
            return output
        }
        output.userInfo = [SFExtensionMessageKey: ["ok": true, "sponsorMode": read()]]
        return output
    }

    func beginRequest(with context: NSExtensionContext) {
        let item = Self.reply(to: context.inputItems, read: Self.desktopMode)
        context.completeRequest(returningItems: [item])
    }
}
