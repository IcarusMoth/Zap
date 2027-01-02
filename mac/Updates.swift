import AppKit

/// Only the bundled worker reads GitHub. Its local status mode verifies cached
/// signed manifests too. No downloaded text is used as a path or a URL.
struct UpdateReport {
    enum State: String { case ok, offline, unconfigured, error }
    struct Installer: Equatable {
        let version: String
        let hash: String
        let file: URL

        func matches() -> Bool {
            guard let data = try? Automatic.updateBytes(file, limit:128 * 1024 * 1024) else {return false}
            return HostRules.digest(data) == hash
        }
    }
    let state: State
    let filters: Automatic.Update?
    let installer: Installer?
    let checked: Date?
    let line: String

    private static func version(_ text: String) -> [Int]? {
        let parts = text.components(separatedBy:".")
        guard parts.count == 3 else {return nil}
        let values = parts.compactMap(Int.init)
        guard values.count == 3, values.allSatisfy({(0...9999).contains($0)}),
              values.map(String.init) == parts else {return nil}
        return values
    }
    private static func digest(_ text: String) -> Bool {
        text.utf8.count == 64 && text.utf8.allSatisfy({(48...57).contains($0) || (97...102).contains($0)})
    }
    private static func time(_ text: String) -> Int64? {
        guard let value = Int64(text), (1..<253_402_300_800).contains(value), String(value) == text else {return nil}
        return value
    }
    init?(_ data: Data, current: String, folder: URL) {
        guard data.count <= 1024, data.last == 10,
              data.dropLast().allSatisfy({$0 == 9 || (32...126).contains($0)}) else {return nil}
        line = String(decoding:data.dropLast(), as:UTF8.self)
        let fields = line.components(separatedBy:"\t")
        guard fields.count == 9, let status = State(rawValue:fields[0]) else {return nil}
        state = status
        if fields[1] == "-" {
            guard fields[4...7].allSatisfy({$0 == "-"}) else {return nil}
            filters = nil
        } else {
            guard let stamp = Self.time(fields[1]), fields[4...7].allSatisfy(Self.digest) else {return nil}
            filters = Automatic.Update(version:stamp, folder:folder, hashes:Array(fields[4...7]))
        }
        if fields[2] == "-" {
            guard fields[3] == "-" else {return nil}
            installer = nil
        } else {
            guard let candidate = Self.version(fields[2]), let installed = Self.version(current),
                  installed.lexicographicallyPrecedes(candidate), Self.digest(fields[3]) else {return nil}
            installer = Installer(version:fields[2], hash:fields[3],
                file:folder.appendingPathComponent("Zap-\(fields[2])-macOS-Universal.pkg"))
        }
        if fields[8] == "-" {
            checked = nil
        } else {
            guard let stamp = Self.time(fields[8]) else {return nil}
            checked = Date(timeIntervalSince1970:Double(stamp))
        }
    }
}

struct UpdateClient {
    enum Request: String { case status, auto, check }
    let worker: URL
    let current: String
    let folder: URL

    static var local: Self? {
        guard RouteSetup.supported, let worker = Bundle.main.url(forAuxiliaryExecutable:"ZapDNS"),
              let current = Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String
        else {return nil}
        return Self(worker:worker, current:current,
                    folder:LocalPolicy.local.folder.appendingPathComponent("Updates", isDirectory:true))
    }

    // Run on a utility queue. Each response fits in one small pipe write.
    func read(_ request: Request) -> UpdateReport? {
        let process = Process(), pipe = Pipe(), done = DispatchSemaphore(value:0)
        process.executableURL = worker
        process.arguments = ["--updates", request.rawValue]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = pipe
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { _ in done.signal() }
        do {
            try process.run()
            guard done.wait(timeout:.now() + (request == .status ? 30 : 180)) == .success else {
                if process.isRunning {process.terminate()}
                return nil
            }
            guard process.terminationReason == .exit, process.terminationStatus == 0,
                  let response = try pipe.fileHandleForReading.read(upToCount:1025) else {return nil}
            return UpdateReport(response, current:current, folder:folder)
        } catch {return nil}
    }

    func verified(_ expected: UpdateReport.Installer) -> UpdateReport? {
        guard let fresh = read(.status), fresh.state == .ok,
              fresh.installer == expected, expected.matches() else {return nil}
        return fresh
    }
}

@MainActor
final class UpdateController: NSObject {
    private let disabled = "DisableAutomaticUpdates"
    private let attempted = "AttemptedAutomaticUpdate"
    private let defaults = UserDefaults.standard
    private var automatic: Bool { !defaults.bool(forKey:disabled) }
    private var timer: Timer?
    private var syncTimer: Timer?
    private var syncWorker: Process?
    private var busy = false
    private var stopped = false
    private var status = "No update check yet"
    private var latest: UpdateReport?
    private var waiting: UpdateReport.Installer?
    var onFilters: ((Automatic.Update?) -> Void)?
    var ready: () -> Bool = {false}

    func launch() {
        guard UpdateClient.local != nil else {return}
        schedule()
        syncTimer?.invalidate()
        syncTimer = Timer.scheduledTimer(withTimeInterval: 15 * 60, repeats:true) { [weak self] _ in
            MainActor.assumeIsolated { self?.syncIfConfigured() }
        }
        syncTimer?.tolerance = 60
        syncIfConfigured()
        // Local only, even with automatic updates off. Restore previously
        // verified filters before waiting on a potentially slow network check.
        check(.status)
    }
    func stop() {
        stopped = true
        syncTimer?.invalidate()
        syncTimer = nil
        if let syncWorker, syncWorker.isRunning { syncWorker.terminate() }
        syncWorker = nil
        timer?.invalidate()
        timer = nil
    }
    // Sync is separately opt-in. Never pass settings, keys or filenames on
    // the command line. The bundled resolver reads its own user configuration.
    private func syncIfConfigured() {
        guard !stopped, geteuid() != 0, syncWorker?.isRunning != true,
              let client = UpdateClient.local else { return }
        let config = LocalPolicy.local.folder.appendingPathComponent("sync-config.json")
        guard let meta = try? config.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey]),
              meta.isRegularFile == true, meta.isSymbolicLink != true else { return }
        let process = Process()
        process.executableURL = client.worker
        process.arguments = ["--sync-now"]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run(); syncWorker = process } catch { syncWorker = nil }
    }
    private func schedule() {
        timer?.invalidate()
        timer = nil
        guard automatic else {return}
        timer = Timer.scheduledTimer(withTimeInterval:12 * 3600, repeats:true) { [weak self] _ in
            MainActor.assumeIsolated {self?.check(.auto)}
        }
        timer?.tolerance = 300
    }

    func menuItem(enabled: Bool) -> NSMenuItem {
        let item = NSMenuItem(title:latest?.installer == nil ? "Updates" : "Update available", action:nil, keyEquivalent:"")
        item.image = NSImage(systemSymbolName:"arrow.triangle.2.circlepath", accessibilityDescription:nil)
        let menu = NSMenu(title:"Updates")
        item.submenu = menu
        menu.autoenablesItems = false
        func row(_ title: String, _ action: Selector? = nil) -> NSMenuItem {
            let option = menu.addItem(withTitle:title, action:action, keyEquivalent:"")
            option.target = self
            option.isEnabled = enabled && action != nil
            return option
        }
        if let version = UpdateClient.local?.current { _ = row("Zap \(version)") }
        if let version = latest?.filters?.version {
            let date = Date(timeIntervalSince1970:Double(version)).formatted(date:.abbreviated,time:.omitted)
            _ = row("Filters · \(date)")
        } else { _ = row("Filters · Built in") }
        _ = row(busy ? "Checking updates…" : status)
        menu.addItem(.separator())
        if let offer = latest?.installer {
            row("Open Zap \(offer.version) installer…", #selector(openInstaller)).isEnabled = enabled && !busy
        }
        row("Check for updates…", #selector(checkNow)).isEnabled = enabled && !busy
        row("Automatically update Zap and filters", #selector(toggle)).state = automatic ? .on : .off
        return item
    }

    @objc private func toggle() {
        defaults.set(automatic, forKey:disabled)
        waiting = nil
        schedule()
        if automatic {check(.auto)}
    }
    @objc private func checkNow() {check(.check)}
    private func check(_ request: UpdateClient.Request) {
        guard !busy, !stopped, request != .auto || automatic, let client = UpdateClient.local else {return}
        busy = true
        DispatchQueue.global(qos:.utility).async {
            let reply = client.read(request)
            DispatchQueue.main.async {
                self.busy = false
                if !self.stopped {self.accept(reply, request:request)}
            }
        }
    }

    private func accept(_ reply: UpdateReport?, request: UpdateClient.Request) {
        waiting = nil
        // Each channel is verified independently. If GitHub served only one,
        // the worker still reports the verified local state of both.
        if let reply {
            latest = reply
            onFilters?(reply.filters)
        }
        switch reply?.state {
        case .ok:
            if let date = reply?.checked {
                status = "Checked " + date.formatted(date:.abbreviated,time:.shortened)
            } else {status = "No update check yet"}
        case .unconfigured: status = "Update source unavailable"
        case .offline: status = "Offline · Check again later"
        case .error, nil: status = "Couldn’t verify updates"
        }
        let offer = reply?.state == .ok ? reply?.installer : nil
        switch request {
        case .status:
            if CommandLine.arguments.contains(MacUpgrade.failed), offer != nil {
                present("Automatic installation failed", "Open the verified package in macOS Installer to review any required approvals.", install:true)
            } else if automatic && reply?.state != .unconfigured {check(.auto)}
        case .check:
            guard reply?.state == .ok else {
                present(status, "Zap keeps using the last verified filters. Check again later.")
                return
            }
            if let offer {
                present("Zap \(offer.version) is ready", "Installer may ask you to quit Zap. Reopen it after setup to check Live DNS and Accessibility.", install:true)
            } else {
                present("Zap is up to date", reply?.filters == nil ? "Using the built-in filters." :
                        "The latest verified filters are available. Changes to the system hosts file still require approval.")
            }
        case .auto:
            if let offer, automatic, defaults.string(forKey:attempted) != offer.version, MacUpgrade.installedHere {
                waiting = offer
                installWhenIdle()
            }
        }
    }

    private func present(_ title: String, _ text: String, install: Bool = false) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle:install ? "Later" : "OK")
        if install {alert.addButton(withTitle:"Open Installer")}
        if alert.runModal() == .alertSecondButtonReturn, install {openInstaller()}
    }
    @objc private func openInstaller() {
        guard let offer = latest?.installer else {return}
        waiting = nil
        verify(offer, automatic:false)
    }

    // Reuse Zap's existing maintenance tick to defer a pending install while
    // a window, the picker, the Safari companion or an approval is active.
    func installWhenIdle() {
        guard let offer = waiting, automatic, !busy, !stopped, ready(), MacUpgrade.alone else {return}
        verify(offer, automatic:true)
    }
    private func verify(_ offer: UpdateReport.Installer, automatic background: Bool) {
        guard !busy, !stopped, let client = UpdateClient.local else {return}
        busy = true
        DispatchQueue.global(qos:.utility).async {
            let report = client.verified(offer)
            DispatchQueue.main.async {
                self.busy = false
                guard !self.stopped else {return}
                guard let report else {
                    self.waiting = nil
                    self.status = "Couldn’t verify the installer"
                    if !background {self.present(self.status, "Check for updates and try again.")}
                    return
                }
                self.install(report, offer:offer, automatic:background)
            }
        }
    }
    private func install(_ report: UpdateReport, offer: UpdateReport.Installer, automatic background: Bool) {
        if background {
            guard automatic, waiting == offer, ready(), MacUpgrade.alone else {return}
        }
        waiting = nil
        // A rejected or interrupted install must not cause a relaunch loop.
        defaults.set(offer.version, forKey:attempted)
        if background {
            do {
                try MacUpgrade.start(report)
                NSApp.terminate(nil)
            } catch {
                present("Automatic installation unavailable", "Use macOS Installer to update Zap.", install:true)
            }
        } else {
            let installer = URL(fileURLWithPath:"/System/Library/CoreServices/Installer.app")
            NSWorkspace.shared.open([offer.file], withApplicationAt:installer,
                                    configuration:NSWorkspace.OpenConfiguration()) { _,error in
                if error != nil {
                    DispatchQueue.main.async {self.present("Couldn’t open Installer", "Check for updates and try again.")}
                }
            }
        }
    }
}
