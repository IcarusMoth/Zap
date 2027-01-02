import AppKit

extension CoverTint {
    var color: NSColor {
        switch self {
        case .ink: return NSColor(srgbRed: 0.075, green: 0.078, blue: 0.09, alpha: 1)
        case .slate: return NSColor(srgbRed: 0.173, green: 0.181, blue: 0.203, alpha: 1)
        case .light: return NSColor(srgbRed: 0.955, green: 0.958, blue: 0.965, alpha: 1)
        }
    }
}

func zapCocoaRect(_ box: CGRect) -> NSRect {
    let mainHeight = NSScreen.screens.first?.frame.height ?? 0
    return NSRect(x: box.minX, y: mainHeight - box.maxY, width: box.width, height: box.height)
}

struct TargetWindow: Equatable {
    let pid: pid_t
    let id: CGWindowID
    let rect: CGRect
    var layer: Int = 0

    static func visible() -> [TargetWindow] {
        // Only geometry, owner PID and visibility. Never request an image or read titles.
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        return (info as? [[String: Any]] ?? []).compactMap { item in
            guard let layer = item[kCGWindowLayer as String] as? Int, zapContentLayer(layer),
                  let pid = item[kCGWindowOwnerPID as String] as? pid_t,
                  pid != getpid(),
                  let id = item[kCGWindowNumber as String] as? CGWindowID,
                  let dict = item[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: dict),
                  rect.width > 1, rect.height > 1,
                  (item[kCGWindowAlpha as String] as? CGFloat ?? 1) > 0 else { return nil }
            return TargetWindow(pid: pid, id: id, rect: rect, layer: layer)
        }
    }

    static func checked(_ id: CGWindowID, pid: pid_t) -> TargetWindow? {
        visible().first { $0.layer == 0 && $0.id == id && $0.pid == pid }
    }

    static func unobstructed(_ area: CGRect, window: TargetWindow, order: [TargetWindow]) -> Bool {
        guard window.rect.contains(area),
              let i = order.firstIndex(where: { $0.pid == window.pid && $0.id == window.id }) else { return false }
        return !order[..<i].contains(where: { $0.rect.intersects(area) })
    }
}

func zapVersion(_ app: NSRunningApplication) -> String? {
    guard let url = app.bundleURL?.appendingPathComponent("Contents/Info.plist"),
          let plist = NSDictionary(contentsOf: url) else { return nil }
    return (plist["CFBundleVersion"] ?? plist["CFBundleShortVersionString"]) as? String
}

private final class ShieldView: NSView {
    var remove: (() -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {}
    override func rightMouseDown(with event: NSEvent) {
        guard remove != nil else { return }
        let menu = NSMenu()
        let item = menu.addItem(withTitle: "Remove cover…", action: #selector(removeClick), keyEquivalent: "")
        item.target = self
        NSMenu.popUpContextMenu(menu, with: event, for: self)
    }
    @objc private func removeClick() { remove?() }
}

final class Shield {
    private let panel: NSPanel
    private let surface: ShieldView
    var frame: NSRect { panel.frame }
    var isVisible: Bool { panel.isVisible }
    init() {
        panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        surface = ShieldView()
        panel.contentView = surface
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        panel.isOpaque = false
        panel.hasShadow = false
        panel.animationBehavior = .none
        panel.isMovable = false
        surface.wantsLayer = true
    }

    func present(_ area: CGRect, tint: CoverTint, outline: Bool = false, remove: (() -> Void)? = nil) {
        surface.remove = remove
        panel.ignoresMouseEvents = outline
        panel.backgroundColor = outline ? ZapAim.accent.withAlphaComponent(0.14) : tint.color
        surface.layer?.borderWidth = outline ? 2 : 0
        surface.layer?.borderColor = ZapAim.accent.cgColor
        let frame = zapCocoaRect(area)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        if !panel.isVisible { panel.orderFrontRegardless() }
    }
    func hide() { panel.orderOut(nil) }
    deinit { hide() }
}

final class CoverCoordinator {
    private var panels: [UUID: Shield] = [:]
    private var bindings: [UUID: TargetWindow] = [:]
    private var rules: [CoverRule] = []
    private var timer: Timer?
    private var tokens: [NSObjectProtocol] = []
    private var current: NSRunningApplication?
    private var version: String?
    var paused = false { didSet { if oldValue != paused { updateFront() } } }
    var onRemove: ((UUID) -> Void)?
    var visibleCount: Int { panels.values.filter(\.isVisible).count }

    private func observe() {
        guard tokens.isEmpty else {return}
        let nc = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification,
                     NSWorkspace.didWakeNotification, NSWorkspace.didHideApplicationNotification,
                     NSWorkspace.didUnhideApplicationNotification] {
            tokens.append(nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                self?.updateFront()
            })
        }
    }
    deinit {
        timer?.invalidate()
        for token in tokens { NSWorkspace.shared.notificationCenter.removeObserver(token) }
    }
    func apply(_ items: [CoverRule], binding: (UUID, TargetWindow)? = nil) {
        rules = items
        let valid = Set(items.map(\.id))
        bindings = bindings.filter { valid.contains($0.key) }
        if let (key, target) = binding { bindings[key] = target }
        updateFront()
    }
    private func updateFront() {
        timer?.invalidate()
        timer = nil
        panels.removeAll()
        current = nil
        guard !paused, rules.contains(where: { $0.enabled }) else {
            for token in tokens { NSWorkspace.shared.notificationCenter.removeObserver(token) }
            tokens.removeAll()
            return
        }
        observe()
        guard let app = NSWorkspace.shared.frontmostApplication,
              let id = app.bundleIdentifier, rules.contains(where: { $0.enabled && $0.bundle == id }) else { return }
        current = app
        version = zapVersion(app)
        guard rules.contains(where: { $0.enabled && $0.bundle == id && $0.version == version }) else { return }
        tick()
        // Only while an app with a saved cover is frontmost. No AX reads,
        // cursor monitoring, system-wide input taps or display recording.
        let clock = Timer(timeInterval: 0.20, repeats: true) { [weak self] _ in self?.tick() }
        clock.tolerance = 0.04
        RunLoop.main.add(clock, forMode: .common)
        timer = clock
    }
    private func tick() {
        guard let app = current, !app.isTerminated, app.isActive, !app.isHidden,
              app.processIdentifier == NSWorkspace.shared.frontmostApplication?.processIdentifier else {
            panels.removeAll()
            return
        }
        let all = TargetWindow.visible()
        let owned = all.filter { $0.layer == 0 && $0.pid == app.processIdentifier && $0.rect.width >= 48 && $0.rect.height >= 48 }
        var live = Set<UUID>()
        for rule in rules where rule.enabled && rule.bundle == app.bundleIdentifier && rule.version == version {
            guard let target = Self.resolve(binding: bindings[rule.id], owned: owned,
                                            reference: rule.placement.reference, scope: rule.scope),
                  let area = rule.placement.safeRect(in: target.rect),
                  TargetWindow.unobstructed(area, window: target, order: all) else { continue }
            bindings[rule.id] = target
            let panel = panels[rule.id] ?? Shield()
            if !panel.isVisible || panel.frame != zapCocoaRect(area) {
                panel.present(area, tint: rule.tint) { [weak self] in self?.onRemove?(rule.id) }
            }
            panels[rule.id] = panel
            live.insert(rule.id)
        }
        panels = panels.filter { live.contains($0.key) }
    }

    static func resolve(binding: TargetWindow?, owned: [TargetWindow], reference: CGSize,
                        scope: CoverScope? = nil) -> TargetWindow? {
        if scope != .matching, let binding, owned.contains(where: { $0.pid == binding.pid }) {
            return owned.first { $0.pid == binding.pid && $0.id == binding.id }
        }
        // No titles or document matching. Ambiguous relaunches remain uncovered.
        guard scope != .session, owned.count == 1 || scope == .matching, let candidate = owned.first,
              abs(candidate.rect.width - reference.width) < 2,
              abs(candidate.rect.height - reference.height) < 2 else { return nil }
        return candidate
    }
}

private final class DrawingPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

final class RegionEditor: NSView {
    private var panel: NSPanel?
    private var start: CGPoint?
    private var area = CGRect.zero
    private var done: ((CGRect?) -> Void)?
    private let windowFrame: CGRect
    private var timeout: Timer?
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    init(target: TargetWindow, complete: @escaping (CGRect?) -> Void) {
        windowFrame = target.rect
        done = complete
        super.init(frame: CGRect(origin: .zero, size: target.rect.size))
        let p = DrawingPanel(contentRect: zapCocoaRect(target.rect),
                             styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isReleasedWhenClosed = false
        p.backgroundColor = NSColor.black.withAlphaComponent(0.13)
        p.hasShadow = false
        p.isOpaque = false
        p.hidesOnDeactivate = false
        p.isMovable = false
        p.level = .popUpMenu
        p.collectionBehavior = [.fullScreenAuxiliary, .moveToActiveSpace]
        p.contentView = self
        panel = p
        p.makeKeyAndOrderFront(nil)
        p.makeFirstResponder(self)
        ZapAim.cursor.set()
        timeout = Timer.scheduledTimer(withTimeInterval: 30, repeats: false) { [weak self] _ in self?.finish(nil) }
    }
    required init?(coder: NSCoder) { fatalError() }

    override func resetCursorRects() { addCursorRect(bounds, cursor: ZapAim.cursor) }
    override func keyDown(with event: NSEvent) { if event.keyCode == 53 { finish(nil) } }
    override func rightMouseDown(with event: NSEvent) { finish(nil) }
    override func mouseDown(with event: NSEvent) { start = convert(event.locationInWindow, from: nil) }
    override func mouseDragged(with event: NSEvent) {
        guard let start else { return }
        let p = convert(event.locationInWindow, from: nil)
        area = CGRect(x: min(start.x,p.x), y: min(start.y,p.y),
                      width: abs(start.x-p.x), height: abs(start.y-p.y)).intersection(bounds)
        needsDisplay = true
    }
    override func mouseUp(with event: NSEvent) {
        mouseDragged(with: event)
        finish(area.isEmpty ? nil : area.offsetBy(dx: windowFrame.minX, dy: windowFrame.minY).integral)
    }
    func finish(_ box: CGRect?) {
        guard let action = done else { return }
        timeout?.invalidate()
        done = nil
        panel?.orderOut(nil)
        NSCursor.arrow.set()
        panel?.contentView = nil
        panel = nil
        action(box)
    }
    override func draw(_ dirtyRect: NSRect) {
        if !area.isEmpty {
            ZapAim.accent.withAlphaComponent(0.18).setFill()
            area.fill()
            ZapAim.accent.setStroke()
            let path = NSBezierPath(rect: area.insetBy(dx: 1, dy: 1))
            path.lineWidth = 2
            path.stroke()
        } else {
            let cue = NSAttributedString(string: "Drag to cover · Esc to cancel",
               attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium), .foregroundColor: NSColor.white])
            let s = cue.size()
            let box = CGRect(x: max(4,(bounds.width-s.width-28)/2), y: 12, width: s.width+28, height: s.height+16)
            NSColor.black.withAlphaComponent(0.83).setFill()
            NSBezierPath(roundedRect: box, xRadius: 9, yRadius: 9).fill()
            cue.draw(at: CGPoint(x: box.minX+14, y: box.minY+8))
        }
    }
}
