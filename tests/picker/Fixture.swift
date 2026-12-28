import AppKit

/// Two synthetic placements with deliberately different buttons. No network or user data.
@main
@MainActor
final class Fixture: NSObject {
    private let output: URL
    private let panel: NSPanel
    private var dismissed = false

    init(output: URL, screen: NSScreen) {
        self.output = output
        panel = NSPanel(contentRect: NSRect(x: screen.visibleFrame.midX - 160, y: screen.visibleFrame.midY - 77,
                                            width: 320, height: 154),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        // Stay above desktop widgets during the test but below the reticle.
        panel.level = .popUpMenu
        panel.animationBehavior = .none
        addCard(y: 80, canDismiss: true)
        addCard(y: 6, canDismiss: false)
    }

    private func addCard(y: CGFloat, canDismiss: Bool) {
        let card = NSView(frame: NSRect(x: 8, y: y, width: 304, height: 68))
        card.setAccessibilityElement(true)
        card.setAccessibilityRole(.group)
        card.setAccessibilityIdentifier("sponsored-card")
        let image = NSView(frame: NSRect(x: 4, y: 4, width: 165, height: 60))
        image.wantsLayer = true
        image.layer?.backgroundColor = NSColor.systemBlue.withAlphaComponent(0.2).cgColor
        image.setAccessibilityElement(true)
        image.setAccessibilityRole(.image)
        image.setAccessibilityLabel("Test placement")
        image.setAccessibilityIdentifier("test-artwork")
        let button = NSButton(title: canDismiss ? "Dismiss ad" : "Close", target: self,
                              action: #selector(action(_:)))
        button.tag = canDismiss ? 1 : 2
        button.frame = NSRect(x: 178, y: 19, width: 120, height: 30)
        card.addSubview(image)
        card.addSubview(button)
        panel.contentView!.addSubview(card)
    }

    @objc private func action(_ sender: NSButton) {
        let result = !dismissed && sender.tag == 1 ? "dismissed" : "invalid"
        dismissed = true
        try? result.write(to: output.appendingPathComponent("action"), atomically: true, encoding: .utf8)
    }

    private func show() {
        panel.orderFrontRegardless()
        panel.displayIfNeeded()
        let top = NSScreen.screens[0].frame.maxY
        let rect = panel.frame
        let geometry = [rect.minX, top - rect.maxY, CGFloat(panel.windowNumber)]
        try! JSONEncoder().encode(geometry).write(to: output.appendingPathComponent("ready"), options: .atomic)
    }

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        guard let screen = NSScreen.screens.first else { exit(2) }
        let fixture = Fixture(output: URL(fileURLWithPath: CommandLine.arguments[1]), screen: screen)
        DispatchQueue.main.async { fixture.show() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { exit(0) }
        withExtendedLifetime(fixture) { app.run() }
    }
}
