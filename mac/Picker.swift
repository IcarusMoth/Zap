import AppKit
import ApplicationServices

/// Minimal structural data for selecting a region. Does not retain any AX objects.
struct ZapElement {
    let role: String
    let identifier: String?
    let bounds: CGRect
}

/// The selected point and rectangles use global Quartz coordinates, in points.
/// A URL's host is a lead only. It may be a link destination rather than the ad source.
struct ZapSelection {
    static let accessIssue = "Allow Accessibility access to inspect elements, or draw a cover manually."
    let appName: String
    let bundleID: String
    let pid: pid_t
    let role: String
    let identifier: String?
    let host: String?
    let bounds: CGRect?
    let point: CGPoint
    let windowNumber: CGWindowID?
    let windowBounds: CGRect?
    let canDismiss: Bool
    let dismiss: (() -> Bool)?
    let issue: String?
    let elements: [ZapElement]
}

// MARK: - Temporary, local input surface. No global mouse monitors or screen images.

// The same center hotspot is used for a selection and a manual drag.
// This is a native cursor image. No mouse-motion monitor is required.
enum ZapAim {
    static let accent = NSColor(white: 0.98, alpha: 1)
    static let cursor: NSCursor = {
        let image = NSImage(size: NSSize(width: 32, height: 32), flipped: false) { _ in
            let lines = NSBezierPath(ovalIn: NSRect(x: 6.5, y: 6.5, width: 19, height: 19))
            lines.lineCapStyle = .round
            for (dx, dy): (CGFloat, CGFloat) in [(0,1), (0,-1), (1,0), (-1,0)] {
                lines.move(to: NSPoint(x: 16 + dx*5, y: 16 + dy*5))
                lines.line(to: NSPoint(x: 16 + dx*14, y: 16 + dy*14))
            }
            NSColor.black.withAlphaComponent(0.95).setStroke()
            lines.lineWidth = 3.3
            lines.stroke()
            NSColor.white.setStroke()
            lines.lineWidth = 1.45
            lines.stroke()
            NSColor.black.setFill()
            NSBezierPath(ovalIn: NSRect(x:14, y:14, width:4, height:4)).fill()
            NSColor.white.setFill()
            NSBezierPath(ovalIn: NSRect(x:15,y:15,width:2,height:2)).fill()
            return true
        }
        return NSCursor(image: image, hotSpot: NSPoint(x:16,y:16))
    }()
}

private final class ZapSurface: NSView {
    override func resetCursorRects() {
        addCursorRect(bounds, cursor: ZapAim.cursor)
    }

    override func draw(_ dirtyRect: NSRect) {
        ZapAim.accent.withAlphaComponent(0.65).setStroke()
        let edge = NSBezierPath(rect: bounds.insetBy(dx: 1, dy: 1))
        edge.lineWidth = 2
        edge.stroke()

        let cue = "Right-click an ad  ·  Esc to cancel" as NSString
        let style: [NSAttributedString.Key: Any] = [
            .foregroundColor: NSColor.white, .font: NSFont.systemFont(ofSize: 13, weight: .medium)
        ]
        let size = cue.size(withAttributes: style)
        let banner = NSRect(x: bounds.midX - size.width / 2 - 13, y: bounds.maxY - 51 - size.height,
                            width: size.width + 26, height: size.height + 14).integral
        NSColor.black.withAlphaComponent(0.82).setFill()
        NSBezierPath(roundedRect: banner, xRadius: 8, yRadius: 8).fill()
        cue.draw(at: NSPoint(x: banner.minX + 13, y: banner.minY + 7), withAttributes: style)
    }
}

private final class ZapPanel: NSPanel {
    weak var picker: ZapPicker?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    init(screen: NSScreen, picker: ZapPicker) {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                   backing: .buffered, defer: false)
        self.picker = picker
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        isOpaque = false
        hasShadow = false
        isMovable = false
        animationBehavior = .none
        backgroundColor = NSColor.black.withAlphaComponent(0.035)
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        level = .screenSaver
        setFrame(screen.frame, display: false)
        contentView = ZapSurface(frame: NSRect(origin: .zero, size: screen.frame.size))
    }

    // Consume the entire gesture, including release, before removing our windows.
    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .rightMouseDown:
            picker?.pressed(at: convertPoint(toScreen: event.locationInWindow))
        case .rightMouseUp:
            picker?.released(at: convertPoint(toScreen: event.locationInWindow))
        case .leftMouseDown, .otherMouseDown:
            picker?.cancel()
        case .keyDown:
            if event.keyCode == 53 { picker?.cancel() }
        case .rightMouseDragged, .leftMouseUp, .otherMouseUp, .scrollWheel:
            break
        default:
            super.sendEvent(event)
        }
    }

    override func cancelOperation(_ sender: Any?) { picker?.cancel() }
}

@MainActor
final class ZapPicker {
    private var panels = [ZapPanel]()
    private var completion: ((ZapSelection?) -> Void)?
    private var timeout: Timer?
    private var press: CGPoint?
    private var generation = 0
    private let expectedPID: pid_t?
    var isArmed: Bool { !panels.isEmpty }

    init(expectedPID: pid_t? = nil) {
        self.expectedPID = expectedPID
    }

    func arm(completion: @escaping (ZapSelection?) -> Void) {
        cancel()
        self.completion = completion
        let screens = NSScreen.screens
        guard !screens.isEmpty else { cancel(); return }
        panels = screens.map { ZapPanel(screen: $0, picker: self) }
        for panel in panels { panel.orderFrontRegardless() }
        panels.first?.makeKey()
        ZapAim.cursor.set()
        NotificationCenter.default.addObserver(self, selector: #selector(endSelection),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        let timer = Timer(timeInterval: 15, target: self, selector: #selector(endSelection),
                          userInfo: nil, repeats: false)
        timeout = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    @objc private func endSelection() { cancel() }

    private func removePanels() {
        timeout?.invalidate()
        timeout = nil
        NotificationCenter.default.removeObserver(self, name: NSApplication.didChangeScreenParametersNotification,
                                                  object: nil)
        for panel in panels {
            panel.picker = nil
            panel.orderOut(nil)
        }
        if !panels.isEmpty { NSCursor.arrow.set() }
        panels.removeAll()
        press = nil
    }

    func cancel() {
        generation += 1
        removePanels()
        deliver(nil)
    }

    private func deliver(_ selection: ZapSelection?) {
        let callback = completion
        completion = nil
        callback?(selection)
    }

    fileprivate func pressed(at point: CGPoint) {
        press = point
    }

    fileprivate func released(at point: CGPoint) {
        guard let press, abs(press.x - point.x) <= 6, abs(press.y - point.y) <= 6,
              let primary = NSScreen.screens.first else { cancel(); return }
        // AppKit uses a lower-left origin on the primary display. Do not scale for Retina.
        let target = CGPoint(x: press.x, y: primary.frame.maxY - press.y)
        let token = generation
        let expectedPID = self.expectedPID
        removePanels()
        // Let WindowServer process the order-out before querying the underlying window.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in
            guard self?.generation == token else { return }
            DispatchQueue.global(qos: .userInitiated).async {
                let selection = inspectZapPoint(target, expectedPID: expectedPID)
                DispatchQueue.main.async { [weak self] in
                    guard self?.generation == token else { return }
                    self?.deliver(selection)
                }
            }
        }
    }
}

// MARK: - One-shot inspection

// WindowServer can include the pointer sprite in its window list. It owns
// no app content and cannot obscure the item at the reticle's hotspot.
// Keep the system's other overlay layers in both hit and occlusion checks.
func zapContentLayer(_ layer: Int) -> Bool {
    layer >= 0 && layer != Int(CGWindowLevelForKey(.cursorWindow))
}

private struct ZapWindow {
    let pid: pid_t
    let number: CGWindowID
    let frame: CGRect

    static func at(_ point: CGPoint) -> ZapWindow? {
        // Read window identity and geometry only. No window titles or image APIs.
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                     kCGNullWindowID) as? [NSDictionary] else { return nil }
        for entry in list {
            guard let box = entry[kCGWindowBounds] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: box), frame.contains(point),
                  let pid = entry[kCGWindowOwnerPID] as? Int32, pid > 0,
                  let number = entry[kCGWindowNumber] as? UInt32,
                  let layer = entry[kCGWindowLayer] as? Int, zapContentLayer(layer),
                  let alpha = entry[kCGWindowAlpha] as? Double, alpha > 0.01 else { continue }
            return ZapWindow(pid: pid, number: number, frame: frame)
        }
        return nil
    }

    func stillVisible() -> Bool {
        guard let list = CGWindowListCopyWindowInfo(.optionIncludingWindow, number) as? [NSDictionary],
              let entry = list.first, entry[kCGWindowIsOnscreen] as? Bool == true,
              entry[kCGWindowOwnerPID] as? Int32 == pid,
              let box = entry[kCGWindowBounds] as? NSDictionary else { return false }
        return CGRect(dictionaryRepresentation: box) == frame
    }
}

func zapMatchesDismissal(_ mark: String) -> Bool {
    mark.utf8.count <= 48 &&
        mark.range(of: #"^(hide|close|dismiss)[ _-]?(this[ _-]?)?(ad|advertisement|promo|promotion|sponsored[ _-]?card)$"#,
                   options: [.caseInsensitive, .regularExpression]) != nil
}

private struct AXZapItem {
    let ref: AXUIElement
    let pid: pid_t
    let role: String

    init?(_ ref: AXUIElement, pid: pid_t) {
        var actual: pid_t = 0
        guard AXUIElementGetPid(ref, &actual) == .success, actual == pid else { return nil }
        AXUIElementSetMessagingTimeout(ref, 0.18)
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(ref, kAXRoleAttribute as CFString, &raw) == .success,
              let role = raw as? String, role.count < 64 else { return nil }
        self.ref = ref
        self.pid = pid
        self.role = role
    }

    func get(_ attribute: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(ref, attribute as CFString, &value) == .success else { return nil }
        return value
    }

    var parent: AXZapItem? {
        guard let raw = get(kAXParentAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        return AXZapItem(raw as! AXUIElement, pid: pid)
    }

    var frame: CGRect? {
        guard let p = get(kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
              let s = get(kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &origin),
              AXValueGetValue(s as! AXValue, .cgSize, &size),
              origin.x.isFinite, origin.y.isFinite, size.width.isFinite, size.height.isFinite,
              size.width > 0, size.height > 0 else { return nil }
        return CGRect(origin: origin, size: size)
    }

    var identifier: String? {
        guard let value = get(kAXIdentifierAttribute) as? String, value.utf8.count <= 64,
              value.range(of: #"^[a-zA-Z][a-zA-Z0-9_.-]*$"#, options: .regularExpression) != nil,
              value.range(of: #"[0-9]{6}|[a-fA-F0-9]{12}"#, options: .regularExpression) == nil
        else { return nil }
        return value
    }

    var host: String? {
        guard [kAXImageRole, "AXLink", kAXButtonRole].contains(role),
              let url = get(kAXURLAttribute) as? URL,
              ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              let host = url.host?.lowercased(), host.utf8.count <= 253,
              host.range(of: #"^[a-z0-9][a-z0-9.-]*$"#, options: .regularExpression) != nil
        else { return nil }
        return host
    }

    var isSensitive: Bool {
        [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, "AXSecureTextField",
         kAXMenuRole, kAXMenuItemRole, kAXMenuBarRole].contains(role)
    }

    // Never traverse whole windows. Only inspect immediate buttons in a marked ad group.
    var isAdContainer: Bool {
        guard role == kAXGroupRole || role == "AXGenericContainer",
              let id = identifier?.lowercased() else { return false }
        return id.range(of: #"(^|[-_.])(ad|ads|advert|advertisement|promo|promotion|sponsored|sponsor|adsjumbo)([-_.]|$)"#,
                        options: .regularExpression) != nil
    }

    var singleDismissButton: AXZapItem? {
        var refs: CFArray?
        guard isAdContainer,
              AXUIElementCopyAttributeValues(ref, kAXChildrenAttribute as CFString, 0, 9, &refs) == .success,
              let refs, CFArrayGetCount(refs) <= 8 else { return nil }
        var found: AXZapItem?
        for child in refs as NSArray {
            let raw = child as CFTypeRef
            guard CFGetTypeID(raw) == AXUIElementGetTypeID(),
                  let button = AXZapItem(raw as! AXUIElement, pid: pid),
                  button.isDismissButton else { continue }
            if found != nil { return nil }
            found = button
        }
        return found
    }

    var isDismissButton: Bool {
        guard role == kAXButtonRole, get(kAXSubroleAttribute) as? String != kAXCloseButtonSubrole,
              get(kAXEnabledAttribute) as? Bool == true, get(kAXURLAttribute) == nil else { return false }
        // Match only explicit ad-specific controls. Never use a generic Close, X or window button.
        let title = (get(kAXTitleAttribute) as? String) ?? ""
        let label = title.isEmpty ? (get(kAXDescriptionAttribute) as? String ?? "") : title
        let mark = label.isEmpty ? (identifier ?? "") : label
        guard zapMatchesDismissal(mark) else { return false }
        var actions: CFArray?
        return AXUIElementCopyActionNames(ref, &actions) == .success
            && (actions as? [String])?.contains(kAXPressAction) == true
    }
}

/// Capture an exact AX object, never an instruction to click a coordinate later.
private func makeZapDismissal(button: AXZapItem, group: AXZapItem?, target: AXZapItem,
                              window: ZapWindow, app: NSRunningApplication) -> (() -> Bool)? {
    guard let original = button.frame, window.frame.intersects(original),
          let selected = target.frame else { return nil }
    if let group {
        guard let area = group.frame, area.contains(original), area.intersects(selected) else { return nil }
    }
    let limit = ProcessInfo.processInfo.systemUptime + 60
    let lock = NSLock()
    var used = false
    return {
        lock.lock()
        defer { lock.unlock() }
        guard !used else { return false }
        used = true
        guard ProcessInfo.processInfo.systemUptime < limit, AXIsProcessTrusted(),
              !app.isTerminated, window.stillVisible(),
              let current = AXZapItem(button.ref, pid: window.pid),
              current.isDismissButton, current.frame == original, target.frame == selected else { return false }
        if let group {
            guard group.isAdContainer, let parent = current.parent, CFEqual(parent.ref, group.ref),
                  let sameButton = group.singleDismissButton, CFEqual(sameButton.ref, current.ref)
            else { return false }
        }
        return AXUIElementPerformAction(current.ref, kAXPressAction as CFString) == .success
    }
}

/// Call only after an explicit selection. No AX prompting, permission changes or persistent state.
func inspectZapPoint(_ point: CGPoint) -> ZapSelection {
    inspectZapPoint(point, expectedPID: nil)
}

/// A pinned PID keeps a test or diagnostic from inspecting another app if a window moves.
func inspectZapPoint(_ point: CGPoint, expectedPID: pid_t?) -> ZapSelection {
    let window = ZapWindow.at(point).flatMap { expectedPID == nil || $0.pid == expectedPID ? $0 : nil }
    let app = window.flatMap { NSRunningApplication(processIdentifier: $0.pid) }
    func result(_ issue: String? = nil, role: String = "AXUnknown", id: String? = nil,
                host: String? = nil, bounds: CGRect? = nil,
                dismiss: (() -> Bool)? = nil, elements: [ZapElement] = []) -> ZapSelection {
        ZapSelection(appName: app?.localizedName ?? "Unknown app", bundleID: app?.bundleIdentifier ?? "",
                     pid: window?.pid ?? 0, role: role, identifier: id, host: host, bounds: bounds, point: point,
                     windowNumber: window?.number, windowBounds: window?.frame,
                     canDismiss: dismiss != nil, dismiss: dismiss, issue: issue, elements: elements)
    }
    guard let window, let app, !app.isTerminated, window.pid != getpid() else {
        return result("No other app window was found at this point.")
    }
    guard AXIsProcessTrusted() else {
        return result(ZapSelection.accessIssue)
    }
    let application = AXUIElementCreateApplication(window.pid)
    AXUIElementSetMessagingTimeout(application, 0.5)
    var ref: AXUIElement?
    guard AXUIElementCopyElementAtPosition(application, Float(point.x), Float(point.y), &ref) == .success,
          let ref, let target = AXZapItem(ref, pid: window.pid) else {
        return result("The app did not expose an accessible item at this point.")
    }
    guard !target.isSensitive else { return result("This control is private or unsupported.", role: target.role) }
    let frame = target.frame
    if let frame, !frame.contains(point) {
        return result("The selected item moved. Please select it again.")
    }

    var identifier = target.identifier
    var host = target.host
    var dismissal: (() -> Bool)?
    var elements: [ZapElement] = []
    var node = target
    var foundSlot = false
    for depth in 0...3 {
        guard !node.isSensitive, ![kAXWindowRole, kAXApplicationRole, "AXWebArea"].contains(node.role) else { break }
        let id = depth == 0 ? identifier : node.identifier
        let bounds = depth == 0 ? frame : node.frame
        if let bounds {
            let region = bounds.intersection(window.frame)
            guard region.contains(point) else { break }
            if !elements.contains(where: { $0.bounds == region }) {
                elements.append(ZapElement(role: node.role, identifier: id, bounds: region))
            }
        }
        if depth > 0, host == nil { host = node.host }
        if depth == 0 && target.isDismissButton {
            dismissal = makeZapDismissal(button: target, group: nil, target: target, window: window, app: app)
        } else if !foundSlot && node.isAdContainer {
            identifier = id
            foundSlot = true
            if dismissal == nil, let button = node.singleDismissButton {
                dismissal = makeZapDismissal(button: button, group: node, target: target, window: window, app: app)
            }
        }
        guard depth < 3, let parent = node.parent else { break }
        node = parent
    }
    return result(role: target.role, id: identifier, host: host, bounds: frame,
                  dismiss: dismissal, elements: elements)
}
