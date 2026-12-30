import Foundation
import ServiceManagement

enum LoginStartup {
    static let agent = LoginAgent(home:FileManager.default.homeDirectoryForCurrentUser)
    private static let migrated = "MigratedLoginToFixedPath"
    static var needsApproval: Bool {
        SMAppService.mainApp.status == .requiresApproval ||
            ((try? agent.exists()) == true && SMAppService.statusForLegacyPlist(at:agent.file) == .requiresApproval)
    }
    static var configured: Bool {
        (try? agent.exists()) == true || SMAppService.mainApp.status == .enabled
    }

    static func migrateIfNeeded() throws {
        guard MacUpgrade.installedHere else {return}
        let service = SMAppService.mainApp
        if service.status == .requiresApproval {return}
        if service.status == .enabled {
            try agent.migrate {try service.unregister()}
        }
        if !UserDefaults.standard.bool(forKey:migrated), try agent.migrateEarlierItems() {
            UserDefaults.standard.set(true, forKey:migrated)
        }
    }

    static func set(_ enabled: Bool) throws {
        guard MacUpgrade.installedHere else {throw LoginAgent.Conflict()}
        if enabled {
            guard !needsApproval else {SMAppService.openSystemSettingsLoginItems(); return}
            try migrateIfNeeded()
        } else if SMAppService.mainApp.status == .enabled {
            try SMAppService.mainApp.unregister()
        }
        try agent.set(enabled)
        UserDefaults.standard.set(true, forKey:migrated)
        if enabled && needsApproval {SMAppService.openSystemSettingsLoginItems()}
    }
}

/// Login, session restore and an explicit launch can race before AppKit sees
/// another process. Keep this advisory lock until exit, including DNS teardown.
enum DesktopSession {
    static func acquire(in folder: URL) throws -> FileHandle? {
        try FileManager.default.createDirectory(at:folder, withIntermediateDirectories:true,
                                                attributes:[.posixPermissions:0o700])
        let path = folder.appendingPathComponent("desktop.lock")
        let fd = open(path.path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0o600)
        guard fd >= 0 else {throw POSIXError(POSIXErrorCode(rawValue:errno) ?? .EIO)}
        let handle = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        var info = stat()
        guard fstat(fd,&info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == getuid(), info.st_nlink == 1 else {throw CocoaError(.fileReadNoPermission)}
        if flock(fd, LOCK_EX | LOCK_NB) == 0 {return handle}
        if errno == EWOULDBLOCK {return nil}
        throw POSIXError(POSIXErrorCode(rawValue:errno) ?? .EIO)
    }
}
