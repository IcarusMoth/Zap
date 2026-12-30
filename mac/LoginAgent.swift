import Foundation
import CoreServices

/// One per-user, one-shot launchd job. Its label and target never contain a
/// version, build directory, code hash or installer path. No resident helper.
struct LoginAgent {
    static let label = "personal.zap.desktop.login"
    let home: URL
    var app: URL { home.appendingPathComponent("Applications/Zap.app", isDirectory:true) }
    var folder: URL { home.appendingPathComponent("Library/LaunchAgents", isDirectory:true) }
    var file: URL { folder.appendingPathComponent(Self.label + ".plist") }
    var specification: [String:Any] {
        ["Label":Self.label, "RunAtLoad":true, "LimitLoadToSessionType":"Aqua",
         "AssociatedBundleIdentifiers":[RoutePolicy.clientID],
         "ProgramArguments":["/usr/bin/open", "-g", app.path, "--args", "--background"]]
    }
    struct Conflict: LocalizedError {
        var errorDescription: String? {
            "Couldn’t verify Zap’s startup file in ~/Library/LaunchAgents. Check Login Items."
        }
    }

    /// Refuse to claim, rewrite or remove a different job, even at our path.
    func exists() throws -> Bool {
        guard folder.resolvingSymlinksInPath().path == folder.path,
              app.resolvingSymlinksInPath().path == app.path else {throw Conflict()}
        var info = stat()
        if lstat(file.path, &info) != 0 {
            if errno == ENOENT {return false}
            throw Conflict()
        }
        guard info.st_mode & S_IFMT == S_IFREG, info.st_nlink == 1, info.st_uid == getuid(),
              info.st_size <= 8192, info.st_mode & 0o022 == 0,
              let data = try? Data(contentsOf:file),
              let dict = try? PropertyListSerialization.propertyList(from:data, format:nil) as? NSDictionary,
              dict.isEqual(to:specification) else {throw Conflict()}
        return true
    }

    func set(_ enabled: Bool) throws {
        guard try exists() != enabled else {return}
        if !enabled {
            try FileManager.default.removeItem(at:file)
            return
        }
        try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:true,
                                                attributes:[.posixPermissions:0o700])
        let data = try PropertyListSerialization.data(fromPropertyList:specification, format:.xml, options:0)
        let temporary = folder.appendingPathComponent(".zap-" + UUID().uuidString)
        try data.write(to:temporary, options:.withoutOverwriting)
        defer {try? FileManager.default.removeItem(at:temporary)}
        guard chmod(temporary.path, 0o600) == 0,
              renamex_np(temporary.path, file.path, UInt32(RENAME_EXCL)) == 0,
              try exists() else {throw Conflict()}
    }

    /// First prepare the replacement. If the previous registration cannot be
    /// removed, leave that registration in charge and roll back our new file.
    func migrate(removePrevious: () throws -> Void) throws {
        let hadJob = try exists()
        try set(true)
        do {try removePrevious()}
        catch {
            if !hadJob {try set(false)}
            throw error
        }
    }
}

/// Pre-0.7.2 main-app registrations are tied to a local signing hash.
/// ServiceManagement cannot see the old hash once Installer swaps the app.
/// Use the shared list only for that migration, matching the exact local URL
/// without mounting volumes, resolving unrelated URLs or asking for UI access.
private enum EarlierLogin {
    static func matching(_ path: String) -> [() throws -> Void]? {
        guard let list = LSSharedFileListCreate(nil, kLSSharedFileListSessionLoginItems.takeUnretainedValue(), nil)?.takeRetainedValue(),
              let items = LSSharedFileListCopySnapshot(list,nil)?.takeRetainedValue() as? [LSSharedFileListItem] else {return nil}
        let flags = UInt32(kLSSharedFileListNoUserInteraction | kLSSharedFileListDoNotMountVolumes)
        return items.compactMap { item in
            let name = LSSharedFileListItemCopyDisplayName(item).takeRetainedValue() as String
            guard name == "Zap" || name == "Zap.app",
                  let url = LSSharedFileListItemCopyResolvedURL(item, flags, nil)?.takeRetainedValue() as URL?,
                  url.path == path else {return nil}
            return {
                let status = LSSharedFileListItemRemove(list, item)
                if status != noErr { throw NSError(domain:NSOSStatusErrorDomain,code:Int(status)) }
            }
        }
    }
}

extension LoginAgent {
    @discardableResult
    func migrateEarlierItems() throws -> Bool {
        guard let previous = EarlierLogin.matching(app.path) else {return false}
        if !previous.isEmpty {
            try migrate {
                for remove in previous {try remove()}
                if EarlierLogin.matching(app.path)?.isEmpty == false {throw Conflict()}
            }
        }
        return true
    }
}
