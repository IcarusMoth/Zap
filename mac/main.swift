import AppKit

MainActor.assumeIsolated {
    let session: FileHandle
    do {
        guard let lock = try DesktopSession.acquire(in:LocalPolicy.local.folder) else {return}
        session = lock
    } catch {
        NSAlert(error:error).runModal()
        return
    }
    let desktop = NSApplication.shared
    let controller = ZapApp()
    desktop.delegate = controller
    withExtendedLifetime((session,controller)) { desktop.run() }
}
