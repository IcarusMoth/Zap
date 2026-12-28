import AppKit
import ApplicationServices

private struct Failure: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

@main
@MainActor
struct Runner {
    static func main() {
        do {
            try run()
        } catch {
            fputs("FAIL \(error)\n", stderr)
            exit(1)
        }
    }

    static func check(_ condition: Bool, _ message: String) throws {
        if !condition { throw Failure(message) }
    }

    /// Synthetic events go directly to our own panels, never the system event queue.
    static func testPicker(point: CGPoint, expectedPID: pid_t) throws -> ZapSelection {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.finishLaunching()
        guard let primary = NSScreen.screens.first else { throw Failure("No display") }
        let cocoa = CGPoint(x: point.x, y: primary.frame.maxY - point.y)
        let picker = ZapPicker(expectedPID: expectedPID)
        defer { picker.cancel() }
        var count = 0
        var selection: ZapSelection?
        func arm() throws -> NSWindow {
            picker.arm { count += 1; selection = $0 }
            guard picker.isArmed, let panel = app.windows.first(where: {
                $0.level == .screenSaver && $0.isVisible && $0.frame.contains(cocoa)
            }) else { throw Failure("Missing local picker panel") }
            return panel
        }
        let first = try arm()
        try check(NSCursor.current === ZapAim.cursor, "Missing armed cursor")
        try check(ZapAim.cursor.hotSpot == NSPoint(x:16,y:16), "Incorrect reticle hot spot")
        guard let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
                          windowNumber: first.windowNumber, context: nil, characters: "\u{1b}",
                          charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53)
        else { throw Failure("Unable to construct Escape") }
        first.sendEvent(escape)
        try check(!picker.isArmed && !first.isVisible && count == 1 && selection == nil, "Escape failed")
        try check(NSCursor.current !== ZapAim.cursor, "Reticle remained after Escape")
        let second = try arm()
        for kind in [NSEvent.EventType.rightMouseDown, .rightMouseUp] {
            guard let event = NSEvent.mouseEvent(with: kind, location: second.convertPoint(fromScreen: cocoa),
                    modifierFlags: [], timestamp: 0, windowNumber: second.windowNumber, context: nil,
                    eventNumber: 0, clickCount: 1, pressure: 1) else { throw Failure("Unable to construct mouse event") }
            second.sendEvent(event)
            if kind == .rightMouseDown { try check(picker.isArmed, "Ended before release") }
        }
        try check(!picker.isArmed && !second.isVisible, "Picker remained visible")
        try check(NSCursor.current !== ZapAim.cursor, "Reticle remained after mouse-up")
        print("PASS aiming reticle and reset on Escape or selection")
        let deadline = Date().addingTimeInterval(3)
        while count < 2 && Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
        guard count == 2, let selection, selection.point == point else { throw Failure("Picker result missing or incorrect") }
        print("PASS local Escape, right-click press and release, panel teardown and point conversion")
        return selection
    }

    static func run() throws {
        for positive in ["Dismiss ad", "hide this ad", "close-promotion", "dismissSponsoredCard"] {
            try check(zapMatchesDismissal(positive), "Expected dismissal for \(positive)")
        }
        for negative in ["Close", "X", "Purchase", "Download", "Dismiss", "Close window", "Dismiss ad and continue"] {
            try check(!zapMatchesDismissal(negative), "Unexpected dismissal for \(negative)")
        }
        print("PASS explicit dismissal allowlist and generic control rejection")
        let process = Process()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        process.executableURL = URL(fileURLWithPath: CommandLine.arguments[1])
        process.arguments = [folder.path]
        try process.run()
        defer {
            if process.isRunning { process.terminate() }
            process.waitUntilExit()
        }
        let ready = folder.appendingPathComponent("ready")
        for _ in 0..<150 where process.isRunning && !FileManager.default.fileExists(atPath: ready.path) {
            Thread.sleep(forTimeInterval: 0.025)
        }
        let geometry = try JSONDecoder().decode([CGFloat].self, from: Data(contentsOf: ready))
        let pid = process.processIdentifier
        let windowNumber = CGWindowID(geometry[2])
        let point = CGPoint(x: geometry[0] + 68, y: geometry[1] + 40)
        Thread.sleep(forTimeInterval: 0.15)
        let hit = try testPicker(point: point, expectedPID: pid)
        try check(hit.pid == pid && hit.windowNumber == windowNumber, "The fixture window was not topmost")
        try check(hit.windowBounds?.contains(point) == true, "Wrong global point conversion")
        print("PASS one-shot cross-process window and bounds selection")
        let rejected = inspectZapPoint(point, expectedPID: getpid())
        try check(rejected.pid == 0 && rejected.elements.isEmpty, "PID guard failed")
        guard AXIsProcessTrusted() else {
            try check(hit.issue != nil && hit.elements.isEmpty && hit.dismiss == nil && !hit.canDismiss,
                      "The untrusted path must not perform AX inspection")
            print("PASS permission-denied fallback, no AX prompts or actions")
            print("SKIP live AX elements and dismissal, runner lacks Accessibility access")
            return
        }
        let generic = inspectZapPoint(CGPoint(x: point.x, y: point.y + 74), expectedPID: pid)
        try check(generic.pid == pid && generic.dismiss == nil, "Generic Close was offered")
        try check(hit.elements.count <= 4 && hit.elements.contains { $0.identifier == "sponsored-card" },
                  "Expected bounded role and parent inspection (role \(hit.role), issue \(hit.issue ?? "none"))")
        try check(hit.canDismiss && hit.dismiss != nil, "No verified dismissal")
        try check(!FileManager.default.fileExists(atPath: folder.appendingPathComponent("action").path),
                  "Action ran before confirmation")
        try check(hit.dismiss?() == true, "Confirmed dismissal failed")
        try check(hit.dismiss?() == false, "One-shot dismissal repeated")
        Thread.sleep(forTimeInterval: 0.1)
        let action = try String(contentsOf: folder.appendingPathComponent("action"), encoding: .utf8)
        try check(action == "dismissed", "Unexpected fixture action")
        print("PASS AX inspection, exact button selection, explicit confirmation and replay prevention")
    }
}
