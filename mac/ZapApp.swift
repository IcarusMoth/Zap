import AppKit
import SwiftUI
import ApplicationServices
import ServiceManagement
import Combine

private final class CommandWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

private final class InspectorWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private final class PanelContent<Content: View>: NSHostingView<Content> {
    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

@MainActor
final class ZapApp: NSObject, NSApplicationDelegate, ObservableObject, NSMenuDelegate {
    @Published var rules = [CoverRule]()
    @Published private(set) var temporary = false
    @Published var matchSimilar = false
    @Published private(set) var coverOnly = Set(UserDefaults.standard.stringArray(forKey:"CoverOnlyApps") ?? [])
    @Published private(set) var hiddenApps = Set(UserDefaults.standard.stringArray(forKey:"PausedCoverApps") ?? [])
    @Published var blocked = [String]()
    @Published var automaticCount: Int? = 0
    @Published var alreadyAutomatic = Set<String>()
    @Published var learningStatus: String?
    private let protection = ProtectionController()
    private let updates = UpdateController()
    @Published private(set) var sponsors = SponsorSettings.read()
    @Published var paused = false
    @Published var busy = false
    var working: Bool { busy || protection.busy || LiveDNS.shared.configuring }
    @Published private(set) var trusted = false
    @Published var area: CGRect?
    @Published var choice: Int?
    @Published var tint: CoverTint = .ink
    @Published var filled = false
    private var status: NSStatusItem?
    private let safariSync=SafariSync()
    private var dnsStatus: AnyCancellable?
    private var maintenance: Timer?
    private var bridgeError = false
    private var needsRepair = false
    private func updateStatus() {
        let warning=needsRepair || bridgeError || automaticCount == nil
        status?.button?.image=NSImage(systemSymbolName:warning ? "exclamationmark.triangle.fill" : "bolt.fill",
                                     accessibilityDescription:warning ? "Check Zap protection" : "Zap")
        status?.button?.toolTip = needsRepair ? LiveDNS.shared.message : bridgeError ? "Check Zap’s browser connection" :
                                  automaticCount == nil ? "Check system hosts" : nil
    }
    private func repairConnections() {
        guard RouteSetup.supported, let binary=Bundle.main.url(forAuxiliaryExecutable:"ZapDNS") else {return}
        safariSync.start()
        DispatchQueue.global(qos:.utility).async {
            let failed=(try? BrowserBridge.install(in:LocalPolicy.support,worker:binary)) == nil
            DispatchQueue.main.async {
                self.bridgeError=failed
                self.updateStatus()
            }
        }
    }
    private let checkAccess: () -> Bool
    private var accessTimer: Timer?
    private var home: NSWindow?
    private var inspectPanel: NSPanel?
    private var region: RegionEditor?
    private let preview = Shield()
    private var previewTimer: Timer?
    private(set) var target: ZapSelection?
    private(set) var snapshot: TargetWindow?
    private let picker = ZapPicker()
    let coordinator = CoverCoordinator()
    private let store: RuleStore
    private var readFailed = false
    init(store: RuleStore = .local, checkAccess: @escaping () -> Bool = { AXIsProcessTrusted() }) {
        self.store = store
        self.checkAccess = checkAccess
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        NSApp.appearance = NSAppearance(named: .darkAqua)
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        status = item
        item.button?.image = NSImage(systemSymbolName: "bolt.fill", accessibilityDescription: "Zap")
        item.button?.imagePosition = .imageOnly
        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false
        item.menu = menu
        coordinator.onRemove = { [weak self] id in self?.remove(id) }
        protection.onUpdate = { [weak self] count in self?.automaticCount = count }
        protection.onClose = { [weak self] in self?.reload(); self?.showHome() }
        updates.onFilters = { [weak self] pack in
            self?.protection.updateFilters(pack)
            self?.safariSync.updateFilters(pack)
        }
        updates.ready = { [weak self] in
            guard let self else {return false}
            let dns = LiveDNS.shared
            return !self.working && !self.picker.isArmed && self.target == nil && self.region == nil &&
                self.home?.isVisible != true && self.protection.window?.isVisible != true && NSApp.modalWindow == nil &&
                !dns.starting && (!dns.active || dns.automatic)
        }
        do {try LoginStartup.migrateIfNeeded()}
        catch {warn("Couldn’t transfer launch at login",error.localizedDescription)}
        paused = UserDefaults.standard.bool(forKey: "CoversPaused")
        coordinator.paused = paused
        reload()
        menuNeedsUpdate(menu)
        dnsStatus = LiveDNS.shared.$needsRepair.removeDuplicates().sink { [weak self] warning in
            self?.needsRepair=warning
            self?.updateStatus()
        }
        repairConnections()
        maintenance=Timer.scheduledTimer(withTimeInterval:300,repeats:true) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.repairConnections()
                self?.updates.installWhenIdle()
            }
        }
        maintenance?.tolerance=30
        if CommandLine.arguments.contains(MacUpgrade.completed),
           LiveDNS.shared.automatic, !RouteSetup.enrolled {
            LiveDNS.shared.repairHelper()
        } else {LiveDNS.shared.launched()}
        if CommandLine.arguments.contains("--protection") { showProtection() }
        else if !CommandLine.arguments.contains("--background") && !LoginStartup.configured { showHome() }
        updates.launch()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if protection.window?.isVisible == true { protection.show(); return true }
        showHome()
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        working ? .terminateCancel : .terminateNow
    }
    func applicationWillTerminate(_ notification: Notification) {
        maintenance?.invalidate()
        updates.stop()
        LiveDNS.shared.stop()
        accessTimer?.invalidate()
        picker.cancel()
        endPreview()
        coordinator.paused = true
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        refreshInspectionAccess()
    }

    // This reads only our own authorization bit. Don't inspect other applications
    // or leave a background poller running once access is granted or the UI closes.
    func refreshInspectionAccess() {
        let granted = checkAccess()
        if trusted != granted { trusted = granted }
        let visible = [home, inspectPanel].contains { $0?.isVisible == true && $0?.isMiniaturized == false }
        guard !granted && visible else {
            accessTimer?.invalidate()
            accessTimer = nil
            return
        }
        guard accessTimer == nil else { return }
        let timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] timer in
            MainActor.assumeIsolated {
                guard let self else { timer.invalidate(); return }
                self.refreshInspectionAccess()
            }
        }
        timer.tolerance = 0.25
        accessTimer = timer
    }
    func reload() {
        refreshInspectionAccess()
        do {
            rules = try store.read() + rules.filter(\.temporary)
            readFailed = false
            applyCovers()
        } catch {
            readFailed = true
            warn("Couldn’t read saved covers", "No stored cover will be overwritten. " + error.localizedDescription)
        }
        do { blocked = try HostRules.active() }
        catch { warn("Couldn’t read host rules", error.localizedDescription) }
        refreshCount()
    }
    private func refreshCount() {
        let summary = try? Automatic.summary()
        automaticCount = summary?.count
        alreadyAutomatic = summary?.manual ?? []
        updateStatus()
    }
    @objc func showProtection() {
        guard !working else { return }
        picker.cancel()
        endPreview()
        closeHome()
        protection.show()
    }
    func setSkip(_ key: WritableKeyPath<SponsorSettings,Bool>, _ enabled: Bool) {
        var next = SponsorSettings.read()
        if enabled && !next.enabled {
            guard confirm("Enable YouTube skips?",
              "All connected browsers will use SponsorBlock community timestamps. SponsorBlock receives your IP address and four characters of a video ID hash. Firefox and Safari may need permission in the Zap extension. Reload open videos to apply changes immediately.",
              "Enable") else { return }
        }
        next[keyPath:key] = enabled
        do {
            try next.save()
            sponsors = next
        } catch {
            sponsors = SponsorSettings.read()
            warn("Couldn’t save YouTube settings", error.localizedDescription)
        }
    }
    @objc private func togglePaid() { setSkip(\.paid, !sponsors.paid) }
    @objc private func toggleCreator() { setSkip(\.creator, !sponsors.creator) }

    func menuNeedsUpdate(_ menu: NSMenu) {
        sponsors = SponsorSettings.read()
        refreshInspectionAccess()
        menu.removeAllItems()
        func add(_ title: String, _ symbol: String, _ method: Selector) {
            let item = menu.addItem(withTitle: title, action: method, keyEquivalent: "")
            item.target = self
            item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            item.isEnabled = !working
        }
        add("Arm Zap", "scope", #selector(arm))
        add("Temporary Zap", "timer", #selector(armTemporary))
        add("Automatic protection…", "shield", #selector(showProtection))
        add("Manage rules…", "slider.horizontal.3", #selector(showHome))
        add("Protection report…", "chart.bar", #selector(report))
        let backups = NSMenu(title:"Cover backup")
        backups.autoenablesItems = false
        for (label, action) in [("Back up saved covers…", #selector(backupCovers)),
                                ("Restore missing covers…", #selector(restoreCovers))] {
            let item = backups.addItem(withTitle:label, action:action, keyEquivalent:"")
            item.target = self
            item.isEnabled = !working && !readFailed
        }
        let backup = menu.addItem(withTitle:"Cover backup",action:nil,keyEquivalent:"")
        backup.submenu = backups
        backup.image = NSImage(systemSymbolName:"externaldrive", accessibilityDescription:nil)
        add(paused ? "Show covers" : "Pause covers", paused ? "eye" : "eye.slash", #selector(togglePause))
        if !rules.isEmpty { add("Remove last cover…", "arrow.uturn.backward", #selector(removeLast)) }
        menu.addItem(.separator())
        let skips = NSMenu(title: "YouTube skips")
        skips.autoenablesItems = false
        for (label, enabled, action) in [("Paid sponsorships", sponsors.paid, #selector(togglePaid)),
                                         ("Creator promotions", sponsors.creator, #selector(toggleCreator))] {
            let item = skips.addItem(withTitle: label, action: action, keyEquivalent: "")
            item.target = self
            item.state = enabled ? .on : .off
            item.isEnabled = !working
        }
        let youtube = menu.addItem(withTitle: "YouTube skips", action: nil, keyEquivalent: "")
        youtube.image = NSImage(systemSymbolName: "forward.end", accessibilityDescription: nil)
        youtube.submenu = skips
        menu.addItem(updates.menuItem(enabled:!working))
        if !trusted { add("Enable element inspection…", "accessibility", #selector(requestAccessibility)) }
        if MacUpgrade.installedHere {
            let approval = LoginStartup.needsApproval, configured = LoginStartup.configured
            if approval {
                add("Review login permission…", "exclamationmark.circle", #selector(loginSettings))
            }
            if configured || !approval {
                add(configured ? "Disable launch at login…" : "Launch at login…",
                    "power.circle", #selector(login))
            }
        }
        add("Quit Zap", "power", #selector(quit))
    }
    @objc private func loginSettings() {SMAppService.openSystemSettingsLoginItems()}
    @objc private func login() {
        let disable = LoginStartup.configured
        guard confirm(disable ? "Stop launching at login?" : "Launch Zap at login?",
            disable ? "Saved covers will appear after you start Zap manually." : "Open the installed Zap in the background when you log in. This setting follows app updates.",
            disable ? "Disable" : "Enable") else { return }
        do {try LoginStartup.set(!disable)}
        catch {warn("Couldn’t change login settings",error.localizedDescription)}
    }
    @objc private func quit() { NSApp.terminate(nil) }
    @objc private func removeLast() { if let last = rules.last { remove(last.id) } }
    @objc private func togglePause() { pause(!paused) }
    func pause(_ value: Bool) {
        paused = value
        UserDefaults.standard.set(value, forKey: "CoversPaused")
        coordinator.paused = paused || target != nil || picker.isArmed
    }
    func toggle(_ key: UUID, _ value: Bool) {
        var items = rules
        guard let i = items.firstIndex(where: { $0.id == key }) else { return }
        items[i].enabled = value
        _ = commit(items)
    }
    func toggleLearning(_ bundle: String) {
        if !coverOnly.insert(bundle).inserted { coverOnly.remove(bundle) }
        UserDefaults.standard.set(coverOnly.sorted(), forKey:"CoverOnlyApps")
    }
    func toggleApp(_ bundle: String) {
        if !hiddenApps.insert(bundle).inserted { hiddenApps.remove(bundle) }
        UserDefaults.standard.set(hiddenApps.sorted(), forKey:"PausedCoverApps")
        applyCovers()
    }
    private func applyCovers(binding: (UUID,TargetWindow)? = nil) {
        coordinator.apply(rules.map { item in
            var copy = item
            if hiddenApps.contains(item.bundle) { copy.enabled = false }
            return copy
        }, binding: binding)
    }
    @objc private func report() {
        let dns = LiveDNS.shared
        let health = dns.needsRepair ? "Needs repair" : dns.active ? "On" : dns.starting ? "Starting" : "Off"
        let exceptions = (try? LocalPolicy.local.entries().count).map(String.init) ?? "Unavailable"
        let manual = (try? HostRules.active().count).map(String.init) ?? "Unavailable"
        let automatic = (try? Automatic.summary().count).map(String.init) ?? "Unavailable"
        let temporaryCount = rules.filter(\.temporary).count
        let lines = ["Live DNS · \(health)", "Automatic host rules · \(automatic)", "Manual host rules · \(manual)",
                     "Active exceptions · \(exceptions)", "Element inspection · \(trusted ? "On" : "Off")",
                     "Window covers · \(rules.count - temporaryCount) saved, \(temporaryCount) temporary",
                     "Paused apps · \(hiddenApps.count)", "Apps excluded from picker learning · \(coverOnly.count)"]
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "Protection report"
        alert.informativeText = lines.joined(separator:"\n")
        alert.runModal()
    }
    @objc private func backupCovers() {
        let saved = rules.filter { !$0.temporary }
        guard !saved.isEmpty else { warn("No saved covers", "Temporary covers stay in memory."); return }
        guard confirm("Back up \(saved.count) saved covers?", "Replace the local cover backup on this Mac. Host rules and temporary covers are excluded.", "Back up") else { return }
        do {
            guard try store.read() == saved else { reload(); warn("Saved covers changed", "Review the updated rules and try again."); return }
            try store.backup.write(saved)
        } catch { warn("Backup failed", error.localizedDescription) }
    }
    @objc private func restoreCovers() {
        do {
            let missing = try store.backup.missing(from:rules)
            guard !missing.isEmpty else { warn("No missing covers", "No additional saved covers were found in the local backup."); return }
            guard confirm("Restore \(missing.count) covers?", "Keep existing covers and add missing ones from this Mac’s backup.", "Restore") else { return }
            _ = commit(rules + missing)
        } catch { warn("Restore failed", error.localizedDescription) }
    }
    func remove(_ id: UUID) {
        guard let item = rules.first(where: { $0.id == id }),
              confirm("Remove this cover?", item.summary, "Remove") else { return }
        _ = commit(rules.filter { $0.id != id })
    }
    private func commit(_ items: [CoverRule], binding: (UUID,TargetWindow)? = nil) -> Bool {
        do {
            let before = rules.filter { !$0.temporary }
            let after = items.filter { !$0.temporary }
            if before != after {
                guard !readFailed else { warn("Saved covers unavailable","Refresh the saved rules and try again."); return false }
                guard try store.read() == before else { reload(); warn("Saved covers changed", "Review the updated rules and try again."); return false }
                try store.write(after)
            }
            rules = items
            applyCovers(binding:binding)
            return true
        } catch { warn("Couldn’t save the cover", error.localizedDescription); return false }
    }
    @objc func showHome() {
        guard !working else { return }
        sponsors = SponsorSettings.read()
        protection.hide()
        refreshCount()
        picker.cancel()
        endPreview()
        refreshInspectionAccess()
        if home == nil {
            let w = CommandWindow(contentRect: NSRect(origin: .zero, size: ZapHome.size),
                                  styleMask: .borderless, backing: .buffered, defer: false)
            w.isReleasedWhenClosed = false
            w.title = "Zap"
            w.isOpaque = false
            w.hasShadow = true
            w.backgroundColor = .clear
            w.appearance = NSAppearance(named: .darkAqua)
            w.isMovableByWindowBackground = true
            w.contentView = PanelContent(rootView: ZapHome(app: self))
            w.center()
            home = w
        }
        NSApp.activate(ignoringOtherApps: true)
        if home?.isMiniaturized == true { home?.deminiaturize(nil) }
        home?.makeKeyAndOrderFront(nil)
        refreshInspectionAccess()
    }
    func closeHome() {
        home?.orderOut(nil)
        refreshInspectionAccess()
    }
    @objc func requestAccessibility() {
        refreshInspectionAccess()
        guard !trusted else { return }
        endPreview()
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let granted = AXIsProcessTrustedWithOptions(options)
        refreshInspectionAccess()
        if !granted, !trusted, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc func arm() { armPicker(temporary:false) }
    @objc func armTemporary() { armPicker(temporary:true) }
    private func armPicker(temporary:Bool) {
        guard !working else { return }
        protection.hide()
        endPreview()
        home?.orderOut(nil)
        if NSApp.isActive { NSApp.deactivate() }
        coordinator.paused = true
        picker.arm { [weak self] result in
            guard let self else { return }
            if let result {
                self.temporary = temporary
                self.begin(result)
                if self.target != nil && !temporary && !self.coverOnly.contains(result.bundleID) { self.learn(result) }
            }
            else { self.coordinator.paused = self.paused }
        }
    }

    func begin(_ selection: ZapSelection) {
        coordinator.paused = true
        refreshInspectionAccess()
        guard let id = selection.windowNumber,
              !selection.bundleID.isEmpty,
              let w = TargetWindow.checked(id, pid: selection.pid),
              w.rect.width >= 48, w.rect.height >= 48, w.rect.contains(selection.point),
              w.rect == selection.windowBounds else {
            coordinator.paused = paused
            warn("Choose an app window","The selected area is outside a supported desktop window. Arm Zap again and right-click inside the app.")
            return
        }
        matchSimilar = false
        learningStatus = temporary ? "Only this window until Zap quits. No host changes." :
            coverOnly.contains(selection.bundleID) ? "Host learning skipped for this app." : nil
        target = selection
        snapshot = w
        area = nil
        choice = nil
        filled = false
        tint = .ink
        if let element = suitableElements.first { select(element.bounds, index: 0) }
        else { showInspection() }
    }
    // Only called by the completed reticle gesture. The browser, app and
    // clicked element may expose a landing page, so avoid promoting it blindly.
    private func learn(_ selection: ZapSelection) {
        guard !working else {return}
        guard let raw = selection.host, Automatic.valid(raw.lowercased()) else {
            learningStatus = "No network source identified. Cover only."
            return
        }
        learningStatus = "Checking ad host…"
        busy = true
        DispatchQueue.global(qos:.userInitiated).async {
            let allowed = try? LocalPolicy.local.entries()
            let name = raw.lowercased()
            DispatchQueue.main.async {
                guard let allowed, allowed[name]==nil else {
                    self.busy=false
                    self.learningStatus=allowed == nil ? "Check exceptions before blocking." : "Allowed by an exception."
                    return
                }
                if LiveDNS.shared.active {
                    LiveDNS.shared.verify(name,learn:true) { result in
                        self.busy=false
                        switch result {
                        case "BLOCKED":self.learningStatus="Verified block · Live DNS"
                        case "REJECTED":self.learningStatus="No verified network block. Cover available."
                        default:self.learningStatus="Couldn’t confirm the DNS rule."
                        }
                    }
                    return
                }
                let filters = self.protection.filters
                DispatchQueue.global(qos:.userInitiated).async {
                    let r = Result { () throws -> String in
                        if LocalPolicy.playerHosts.contains(name), try LocalPolicy.local.playbackEnabled() {
                            return "Streaming compatibility uses Live DNS for this host."
                        }
                        guard let match=AdMatcher.current(filters), let host=match.candidate(name) else {
                            return "No verified ad source. Cover available."
                        }
                        let original = try Data(contentsOf:URL(fileURLWithPath:"/private/etc/hosts"))
                        guard let change = try match.change(for:host, original:original) else {
                            let saved = try Automatic(original:original,list:[])
                            if saved.active.contains(host) {return "Already blocked by automatic protection"}
                            if try HostRules.active(in:original).contains(host) {return "Already blocked by a manual rule"}
                            return "Existing system mapping preserved"
                        }
                        try change.apply(enable:true)
                        let shared = (try? LocalPolicy.local.record(host)) != nil
                        guard DNSGuard.routed(host,blocked:true) else {return "Host rule saved. DNS result unconfirmed."}
                        return shared ? "Verified block · System hosts" : "Host blocked. Browser sync unavailable."
                    }
                    DispatchQueue.main.async {
                        self.busy = false
                        self.refreshCount()
                        switch r {
                        case .success(let text): self.learningStatus = text
                        case .failure(let error): self.learningStatus = error.localizedDescription
                        }
                    }
                }
            }
        }
    }

    var suitableElements: [ZapElement] {
        guard let target, let snapshot else { return [] }
        return target.elements.filter { Placement(area:$0.bounds, window:snapshot.rect) != nil }
    }
    private func showInspection() {
        guard let target, let snapshot else { return }
        let app = NSRunningApplication(processIdentifier: target.pid)
        let view = PanelContent(rootView: Inspector(app: self, target: target, snapshot: snapshot,
                                                    elements: suitableElements, appIcon: app?.icon))
        let p = inspectPanel ?? InspectorWindow(contentRect: .zero, styleMask: [.borderless,.nonactivatingPanel],
                                         backing: .buffered, defer: false)
        p.isReleasedWhenClosed = false
        p.hidesOnDeactivate = false
        p.title = "Inspect element"
        p.isOpaque = false
        p.hasShadow = true
        p.backgroundColor = .clear
        p.appearance = NSAppearance(named: .darkAqua)
        p.isMovableByWindowBackground = true
        p.level = .popUpMenu
        p.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        p.contentView = view
        p.setContentSize(view.fittingSize)
        inspectPanel = p
        positionInspector()
        p.makeKeyAndOrderFront(nil)
        refreshInspectionAccess()
        previewTimer?.invalidate()
        previewTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.validatePreview() }
        }
        paint()
    }
    private func validatePreview() {
        guard let w = snapshot, !busy else { return }
        let order = TargetWindow.visible()
        let frontPID = NSWorkspace.shared.frontmostApplication?.processIdentifier
        let visible = region == nil ? area ?? CGRect(origin: target?.point ?? w.rect.origin, size: CGSize(width: 1,height: 1)) : w.rect
        if (frontPID != w.pid && frontPID != getpid()) || !order.contains(w) ||
            !TargetWindow.unobstructed(visible, window: w, order: order) {
            endPreview()
        }
    }
    private func positionInspector() {
        guard let panel = inspectPanel, let target else { return }
        let selected = zapCocoaRect(area ?? CGRect(origin: target.point, size: CGSize(width: 2,height: 2)))
        let screen = NSScreen.screens.max { $0.frame.intersection(selected).width < $1.frame.intersection(selected).width }
        guard let frame = screen?.visibleFrame.insetBy(dx: 12, dy: 12) else { return }
        let s = panel.frame.size
        let x = selected.maxX + s.width + 12 <= frame.maxX ? selected.maxX + 12 : selected.minX - s.width - 12
        var y = selected.midY - s.height / 2
        if x < frame.minX {
            if selected.minY - s.height - 12 >= frame.minY { y = selected.minY - s.height - 12 }
            else if selected.maxY + s.height + 12 <= frame.maxY { y = selected.maxY + 12 }
        }
        panel.setFrameOrigin(NSPoint(x: min(max(frame.minX,x), frame.maxX - s.width),
                                     y: min(max(frame.minY,y), frame.maxY - s.height)))
    }
    private func paint() {
        if let area { preview.present(area, tint: tint, outline: !filled) }
        else { preview.hide() }
    }
    func chooseTint(_ value: CoverTint) { tint = value; filled = true; paint() }
    func toggleFill() { filled.toggle(); paint() }

    func select(_ box: CGRect, index: Int?) {
        guard let w = snapshot, let placement = Placement(area: box, window: w.rect),
              let safe = placement.rect(in: w.rect) else { return }
        area = safe
        choice = index
        filled = index == nil
        showInspection()
    }
    func draw() {
        guard let w = snapshot else { return }
        preview.hide()
        inspectPanel?.orderOut(nil)
        region = RegionEditor(target: w) { [weak self] box in
            guard let self else { return }
            self.region = nil
            guard self.target != nil else { return }
            guard let box else { self.showInspection(); return }
            guard Placement(area: box, window: w.rect) != nil else {
                self.warn("Choose a smaller area", "The rectangle must be at least 8 × 8 points and cover at most 70% of the window.")
                self.showInspection()
                return
            }
            self.select(box, index:nil)
        }
    }
    func endPreview() {
        target = nil
        region?.finish(nil)
        region = nil
        previewTimer?.invalidate()
        previewTimer = nil
        preview.hide()
        inspectPanel?.orderOut(nil)
        inspectPanel?.contentView = nil
        inspectPanel = nil
        snapshot = nil
        area = nil
        choice = nil
        coordinator.paused = paused
    }
    func saveCover() {
        guard let w = snapshot, let target, let area,
              let app = NSRunningApplication(processIdentifier: w.pid),
              app.bundleIdentifier == target.bundleID, let version = zapVersion(app), !version.isEmpty,
              let placement = Placement(area: area, window: w.rect),
              TargetWindow.checked(w.id,pid: w.pid) == w,
              TargetWindow.unobstructed(area, window: w, order: TargetWindow.visible()) else {
            endPreview()
            warn("Target unavailable","The window changed, is obscured or cannot be identified. Select it again.")
            return
        }
        var saved = CoverRule(bundle: target.bundleID,version: version,app: target.appName,placement: placement,tint: tint)
        saved.scope = temporary ? .session : matchSimilar ? .matching : nil
        var updated = rules
        if let index = updated.firstIndex(where: { $0.sameSlot(saved) }) {
            saved.id = updated[index].id
            updated.remove(at:index)
        }
        updated.append(saved)
        guard commit(updated, binding: (saved.id,w)) else { return }
        endPreview()
        if paused { warn("Cover saved while paused", "Choose Show covers from the Zap menu to display it.") }
        else if hiddenApps.contains(saved.bundle) { warn("Covers paused for this app", "Resume them from the cover’s menu in Manage rules.") }
        app.activate(options: [])
    }
    func confirmDismiss() {
        guard let target, let dismiss = target.dismiss else { return }
        guard confirm("Dismiss this ad once?", "Ask \(target.appName) to use its own dismissal control. This does not create a saved rule.", "Dismiss once") else { return }
        endPreview()
        if !dismiss() { warn("Dismissal unavailable", "The item changed or the app declined the action. No rule was saved.") }
    }

    func review(_ host: String) {
        guard !working, HostRules.allowed.contains(host) else { return }
        if alreadyAutomatic.contains(host) { showProtection(); protection.page = 1; protection.search = host; return }
        let add = !blocked.contains(host)
        if add && (try? LocalPolicy.local.entries()[host] == nil) != true {
            warn("Check exceptions","Remove the exception for this host under Automatic protection first.")
            return
        }
        let message = add
            ? "This will block \(host) in the system hosts file for all apps on this Mac. It may affect other content and remains active after you quit Zap. A link alone cannot prove which host delivered an ad. You can undo this in Blocked hosts."
            : "Remove only Zap’s entries for \(host) from the system hosts file."
        guard confirm(add ? "Block this host?" : "Unblock this host?", message, add ? "Block host" : "Unblock") else { return }
        endPreview()
        busy = true
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result {
                try HostRules.set(host, blocked: add)
                if add {try LocalPolicy.local.record(host)}
                else {try LocalPolicy.local.reconcileDesktop(Set(try Automatic.read(list:[]).active + HostRules.active()))}
            }
            DispatchQueue.main.async {
                self.busy = false
                self.reload()
                if case let .failure(error) = result { self.warn("No verified change", error.localizedDescription) }
            }
        }
    }

    private func confirm(_ title: String, _ text: String, _ action: String) -> Bool {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: action)
        alert.window.level = .popUpMenu
        return alert.runModal() == .alertSecondButtonReturn
    }
    private func warn(_ title: String, _ text: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.window.level = .popUpMenu
        alert.runModal()
    }
}
