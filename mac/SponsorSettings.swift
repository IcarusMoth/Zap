import Foundation

/// The only shared preference is a short, fixed value. Browser clients read
/// this file through their native host. No playback details are written here.
struct SponsorSettings: Equatable {
    var paid = false
    var creator = false
    var enabled: Bool { paid || creator }
    var text: String {
        if paid { return creator ? "both\n" : "on\n" }
        return creator ? "selfpromo\n" : "off\n"
    }
    static var file: URL { LocalPolicy.local.folder.appendingPathComponent("sponsor-mode.txt") }

    static func read(from url: URL = file) -> Self {
        guard let meta = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
              meta.isRegularFile == true, meta.isSymbolicLink == false, (meta.fileSize ?? 11) <= 10,
              let data = try? Data(contentsOf: url) else { return Self() }
        switch data {
        case Data("on\n".utf8): return Self(paid: true)
        case Data("selfpromo\n".utf8): return Self(creator: true)
        case Data("both\n".utf8): return Self(paid: true, creator: true)
        default: return Self()
        }
    }

    func save(to url: URL = file) throws {
        let manager = FileManager.default
        let dir = url.deletingLastPathComponent()
        try manager.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions:0o700])
        let meta = try dir.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard meta.isDirectory == true, meta.isSymbolicLink == false else { throw CocoaError(.fileWriteNoPermission) }
        if manager.fileExists(atPath:url.path) {
            let old = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard old.isRegularFile == true, old.isSymbolicLink == false else { throw CocoaError(.fileWriteNoPermission) }
        }
        let bytes = Data(text.utf8)
        try bytes.write(to:url, options:.atomic)
        guard try Data(contentsOf:url) == bytes else { throw CocoaError(.fileWriteUnknown) }
    }
}
