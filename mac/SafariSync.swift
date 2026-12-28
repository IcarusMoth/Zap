import Foundation
import AppKit

// The content blocker can read exactly this projection. The browser's selector
// records, initiator sites and all other Zap files stay outside its sandbox.
struct SafariSnapshot: Codable, Equatable {
    let blocked:[String]
    let allowed:[String:Int64]
    static let limit = 16384

    // The existing Safari projection accepts exact names only. Never widen a
    // domain to its descendants or promote a full URL to a network rule.
    static func additions(_ source: Automatic.Update, expanded: [String], suffixes: [String]) throws -> [String] {
        let initial = Set(expanded)
        let exact = Set(try source.hosts(.expanded)).subtracting(initial)
        let domains = Set(try source.hosts(.suffixes)).subtracting(suffixes).subtracting(initial).subtracting(exact)
        return Array((exact.sorted() + domains.sorted()).prefix(limit))
    }
    init(_ policy: LocalPolicy, now:Int64, additions:[String] = []) throws {
        allowed=try policy.entries(now:now)
        var names=Set<String>()
        for filename in ["learned-dns.txt","shared-hosts.txt","desktop-hosts.txt"] {
            let url=policy.folder.appendingPathComponent(filename)
            guard FileManager.default.fileExists(atPath:url.path) else {continue}
            let info=try url.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true,
                  let size=info.fileSize, size<=5*1024*1024 else {throw CocoaError(.fileReadCorruptFile)}
            let raw=try String(contentsOf:url,encoding:.ascii)
            for item in raw.split(separator:"\n") {
                let name=String(item)
                guard LocalPolicy.valid(name) else {throw CocoaError(.fileReadCorruptFile)}
                names.insert(name)
            }
        }
        // Preserve user and learned rules first, followed by the verified
        // Expanded additions and finally any remaining exact domain additions.
        if names.count < Self.limit {
            for item in additions {
                guard LocalPolicy.valid(item) else {throw CocoaError(.fileReadCorruptFile)}
                names.insert(item)
                if names.count == Self.limit {break}
            }
        }
        blocked=Array(names.sorted().prefix(Self.limit))
    }
    func publish(to file:URL) throws -> Bool {
        let encoder=JSONEncoder()
        encoder.outputFormatting=[.sortedKeys]
        let result=try encoder.encode(self)
        if (try? Data(contentsOf:file))==result {return false}
        try result.write(to:file,options:.atomic)
        return true
    }
}

/// One directory subscription. Coalesce DNS bursts and rebuild WebKit's
/// compiled pack only on changes. An explicit exception bypasses the delay.
@MainActor
final class SafariSync {
    private let policy=LocalPolicy.local
    private var listener:DispatchSourceFileSystemObject?
    private var job:Timer?
    private var due:Timer?
    private var expiry:Timer?
    private var next=Date.distantPast
    private var last:SafariSnapshot?
    private var running=false, dirty=false
    private var retries=0
    private var pendingDigest=""
    private var filters: Automatic.Update?
    private var additions = [String]()
    private var preparing = false
    private let digestKey="SafariReloadedSnapshot"
    private var wake:NSObjectProtocol?
    private var launch:NSObjectProtocol?
    func updateFilters(_ value: Automatic.Update?) {
        guard value != filters else {return}
        filters = value
        if listener != nil {prepareFilters()}
    }
    private func prepareFilters() {
        guard let source = filters else {
            preparing = false
            additions = []
            schedule()
            return
        }
        preparing = true
        DispatchQueue.global(qos:.utility).async {
            let extra = try? SafariSnapshot.additions(source, expanded:Automatic.bundled(),
                                                       suffixes:Automatic.bundled(suffixes:true))
            DispatchQueue.main.async {
                guard self.filters == source else {return}
                self.preparing = false
                self.additions = extra ?? []
                self.schedule()
            }
        }
    }
    private var executable:URL? {
        for base in [FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
                     URL(fileURLWithPath:"/Applications")] {
            let url=base.appendingPathComponent("Zap for Safari.app")
            guard let bundle=Bundle(url:url), bundle.bundleIdentifier=="personal.zap.safari",
                  let version=bundle.object(forInfoDictionaryKey:"CFBundleVersion") as? String,
                  (Int(version) ?? 0)>=60, let binary=bundle.executableURL,
                  FileManager.default.isExecutableFile(atPath:binary.path) else {continue}
            return binary
        }
        return nil
    }
    func start() {
        guard listener == nil, executable != nil else {return}
        try? FileManager.default.createDirectory(at:policy.folder,withIntermediateDirectories:true,
                                                 attributes:[.posixPermissions:0o700])
        let fd=open(policy.folder.path,O_EVTONLY | O_CLOEXEC)
        guard fd>=0 else {return}
        let watch=DispatchSource.makeFileSystemObjectSource(fileDescriptor:fd,eventMask:.write,queue:.main)
        watch.setEventHandler { [weak self] in self?.schedule() }
        watch.setCancelHandler { Darwin.close(fd) }
        listener=watch
        watch.resume()
        let center=NSWorkspace.shared.notificationCenter
        wake=center.addObserver(forName:NSWorkspace.didWakeNotification,object:nil,queue:.main) { [weak self] _ in
            MainActor.assumeIsolated {self?.schedule()}
        }
        launch=center.addObserver(forName:NSWorkspace.didLaunchApplicationNotification,object:nil,queue:.main) { [weak self] n in
            guard (n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.bundleIdentifier=="com.apple.Safari" else {return}
            MainActor.assumeIsolated {self?.schedule()}
        }
        prepareFilters()
    }
    private func schedule() {
        guard job==nil else {return}
        job=Timer.scheduledTimer(withTimeInterval:1.5,repeats:false) { [weak self] _ in
            MainActor.assumeIsolated {self?.job=nil; self?.refresh()}
        }
    }
    private func refresh() {
        guard !preparing else {return}
        let target=policy.folder.appendingPathComponent("safari-rules.json")
        let now=Int64(Date().timeIntervalSince1970)
        do {
            let snapshot=try SafariSnapshot(policy,now:now,additions:additions)
            let first=last==nil
            let existed=FileManager.default.fileExists(atPath:target.path)
            let changed=try snapshot.publish(to:target)
            let urgent=last?.allowed != snapshot.allowed
            last=snapshot
            if first || changed {
                pendingDigest=HostRules.digest(try Data(contentsOf:target))
                let empty = snapshot.allowed.isEmpty && snapshot.blocked.isEmpty
                if !existed && empty {UserDefaults.standard.set(pendingDigest,forKey:digestKey)}
                dirty=UserDefaults.standard.string(forKey:digestKey) != pendingDigest
                retries=0
            }
            expiry?.invalidate()
            if let t=snapshot.allowed.values.filter({$0>now}).min() {
                let delay=min(86400,Double(t)-Date().timeIntervalSince1970+0.2)
                expiry=Timer.scheduledTimer(withTimeInterval:max(0.1,delay),repeats:false) { [weak self] _ in
                    MainActor.assumeIsolated {self?.refresh()}
                }
            }
            if urgent {next = .distantPast}
            reload()
        } catch {
            if retries<3 {retries+=1;schedule()}
        }
    }
    private func reload() {
        guard dirty,!running,let binary=executable else {return}
        due?.invalidate()
        if next.timeIntervalSinceNow>0 {
            due=Timer.scheduledTimer(withTimeInterval:next.timeIntervalSinceNow,repeats:false) { [weak self] _ in
                MainActor.assumeIsolated {self?.reload()}
            }
            return
        }
        let digest=pendingDigest
        let p=Process()
        p.executableURL=binary
        p.arguments=["--reload-rules"]
        p.standardOutput=FileHandle.nullDevice
        p.standardError=FileHandle.nullDevice
        p.standardInput=FileHandle.nullDevice
        p.terminationHandler={ [weak self] process in
            DispatchQueue.main.async {
                guard let self else {return}
                self.running=false
                if process.terminationStatus==0 {
                    UserDefaults.standard.set(digest,forKey:self.digestKey)
                    self.dirty=self.pendingDigest != digest
                    self.retries=0
                } else if process.terminationStatus==2 {
                    // User permission is required. WebKit reads the latest
                    // snapshot on enable. Never override a disabled extension.
                    self.retries=0
                } else if process.terminationStatus != 0 && self.retries<3 {
                    self.retries+=1
                    self.dirty=true
                    self.next=Date().addingTimeInterval(60)
                }
                self.reload()
            }
        }
        do {
            try p.run()
            dirty=false
            running=true
            next=Date().addingTimeInterval(600)
        } catch {
            if retries<3 {retries+=1;schedule()}
        }
    }
}
