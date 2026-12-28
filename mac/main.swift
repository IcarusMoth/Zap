import AppKit

MainActor.assumeIsolated {
    let desktop = NSApplication.shared
    let controller = ZapApp()
    desktop.delegate = controller
    withExtendedLifetime(controller) { desktop.run() }
}
