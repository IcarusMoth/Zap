import AppKit
@MainActor final class App: NSObject, NSApplicationDelegate {
    let panel = ProtectionController()
    func applicationDidFinishLaunching(_ note: Notification) {
        NSApp.appearance = NSAppearance(named:.darkAqua)
        panel.onClose = { if !LiveDNS.shared.running { NSApp.terminate(nil) } }
        panel.show()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panel.show()
        return true
    }
    func applicationWillTerminate(_ note: Notification) { LiveDNS.shared.stop() }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        panel.busy ? .terminateCancel : .terminateNow
    }
}
MainActor.assumeIsolated {
    let app = NSApplication.shared
    let controller = App()
    app.delegate = controller
    withExtendedLifetime(controller) { app.run() }
}
