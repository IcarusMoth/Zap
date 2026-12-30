import Foundation

/// Each native host is dedicated to the Zap extension. Browsers launch the
/// unprivileged worker for one framed message, without a listening web server.
enum BrowserBridge {
    static let host = "com.zap.desktop"
    static let chrome = "chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/"
    // Unpacked legacy profiles use a path-derived extension ID. Compute it
    // locally and keep the account path and its identifier out of releases.
    static let legacy: String = {
        let folder = LocalPolicy.support.appendingPathComponent("Zap/Chrome").resolvingSymlinksInPath()
        let alphabet = Array("abcdefghijklmnop")
        let id = HostRules.digest(Data(folder.path.utf8)).prefix(32).compactMap {
            $0.hexDigitValue.map { alphabet[$0] }
        }
        return "chrome-extension://" + String(id) + "/"
    }()
    static func install(in support: URL, worker: URL) throws {
        guard worker.isFileURL, FileManager.default.isExecutableFile(atPath:worker.path) else {
            throw Automatic.Failure("Browser connection unavailable. Reinstall Zap.")
        }
        for (base,clients) in [("Google/Chrome",[chrome,legacy]),("Microsoft Edge",[chrome]),
                               ("Mozilla",["companion@zap.desktop"])] {
            let folder = support.appendingPathComponent(base + "/NativeMessagingHosts",isDirectory:true)
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true,
                                                     attributes:[.posixPermissions:0o700])
            let url = folder.appendingPathComponent(host+".json")
            let fields: [String:Any] = ["type":"stdio","path":worker.path,"description":"Zap shared rules",
                "name":host,base=="Mozilla" ? "allowed_extensions" : "allowed_origins":clients]
            let data = try JSONSerialization.data(withJSONObject:fields,options:[.sortedKeys,.withoutEscapingSlashes])
            if (try? Data(contentsOf:url)) != data {try data.write(to:url,options:.atomic)}
        }
    }
}

/// One exact name per line. A second field is an absolute expiry in seconds.
/// Restore metadata is separate so the worker never has authority over hosts.
struct LocalPolicy {
    static let support = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
    static let local = LocalPolicy(folder:support.appendingPathComponent("Zap",isDirectory:true))
    let folder: URL
    var file: URL {folder.appendingPathComponent("exceptions.txt")}
    var history: URL {folder.appendingPathComponent("restore-hosts.json")}
    var desktop: URL {folder.appendingPathComponent("desktop-hosts.txt")}
    static let playerHosts: Set<String> = ["imasdk.googleapis.com","pubads.g.doubleclick.net"]
    var playbackFlag: URL {folder.appendingPathComponent("playback-enabled.txt")}
    private var playbackRestore: URL {folder.appendingPathComponent("playback-restore.txt")}
    private let invalid = Automatic.Failure("Couldn’t verify local rules. Check Zap’s Application Support folder.")
    private func read(_ url:URL) throws -> Data? {
        do {
            let info = try url.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey,.isSymbolicLinkKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true,
                  let size=info.fileSize, size<=5*1024*1024 else {throw invalid}
            return try Data(contentsOf:url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
    }
    private func save(_ data:Data,_ url:URL) throws {
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        try data.write(to:url,options:.atomic)
        guard try read(url)==data else {throw invalid}
    }
    func playbackEnabled() throws -> Bool {
        guard let flag = try read(playbackFlag) else {return false}
        guard flag == Data("1".utf8) else {throw invalid}
        return true
    }
    private func removeIfPresent(_ url:URL) throws {
        if try read(url) != nil {try FileManager.default.removeItem(at:url)}
    }
    // Remember only mappings we actually moved, including a custom subset.
    // The marker never becomes a browser or DNS allow-list entry.
    func rememberPlayback(_ names:Set<String>) throws {
        guard names.isSubset(of:Self.playerHosts) else {throw invalid}
        try save(Data(names.sorted().joined(separator:"\n").utf8),playbackRestore)
    }
    func changePlayback(_ enabled:Bool,current:Automatic,
                        apply:(Automatic)throws->Void = {try $0.apply(enable:!$0.available.isEmpty)}) throws {
        guard try playbackEnabled() != enabled else {throw invalid}
        let before=Set(current.active)
        let allowed=try entries()
        var after=before
        if enabled {
            try rememberPlayback(before.intersection(Self.playerHosts))
            after.subtract(Self.playerHosts)
        } else {
            guard let data=try read(playbackRestore), let text=String(data:data,encoding:.ascii) else {throw invalid}
            let restore=Set(text.split(separator:"\n").map(String.init))
            guard restore.isSubset(of:Self.playerHosts) else {throw invalid}
            after.formUnion(restore.subtracting(allowed.keys))
        }
        let draft=try Automatic(original:current.original,list:after.sorted())
        guard draft.skipped==0 else {throw Automatic.Failure("An existing mapping conflicts with the player hosts. Review hosts.")}
        try removeIfPresent(folder.appendingPathComponent("playback-until.txt"))
        // Stage the preference before the privileged edit. A declined prompt
        // must not enable playback or strand a previously approved setting.
        if enabled {try save(Data("1".utf8),playbackFlag)}
        else {try removeIfPresent(playbackFlag)}
        do {
            if after != before {try apply(draft)}
        } catch {
            if enabled {try removeIfPresent(playbackFlag)}
            else {try save(Data("1".utf8),playbackFlag)}
            throw error
        }
    }
    static func valid(_ host:String) -> Bool {
        Automatic.valid(host) && !["blocked.zap.invalid","health.zap.invalid"].contains(host)
    }
    func entries(now:Int64 = Int64(Date().timeIntervalSince1970)) throws -> [String:Int64] {
        guard let bytes=try read(file) else {return [:]}
        guard let text=String(data:bytes,encoding:.ascii) else {throw invalid}
        var result = [String:Int64]()
        var seen = Set<String>()
        for line in text.split(separator:"\n") {
            let fields=line.components(separatedBy:" ")
            let host=fields[0]
            guard fields.count<=2, Self.valid(host), seen.insert(host).inserted, seen.count<=16384,
                  let until = Int64(fields.count==2 ? fields[1] : "0"), until>=0,
                  fields.count==1 || String(until)==fields[1] else {throw invalid}
            if until==0 || until>now {result[host]=until}
        }
        return result
    }
    func write(_ entries:[String:Int64]) throws {
        guard entries.count<=16384,entries.allSatisfy({Self.valid($0.key) && $0.value>=0}) else {throw invalid}
        let text=entries.keys.sorted().map { name in
            let t=entries[name]!
            return name+(t>0 ? " "+String(t) : "")+"\n"
        }.joined()
        try save(Data(text.utf8),file)
    }
    func record(_ name:String) throws {
        guard Self.valid(name) else {throw invalid}
        var hosts = try desktopNames()
        if hosts.insert(name).inserted {try saveDesktop(hosts)}
    }
    private func desktopNames() throws -> Set<String> {
        let data=try read(desktop) ?? Data()
        guard let text=String(data:data,encoding:.ascii) else {throw invalid}
        let hosts=Set(text.split(separator:"\n").map(String.init))
        guard hosts.allSatisfy(Self.valid) else {throw invalid}
        return hosts
    }
    private func saveDesktop(_ hosts:Set<String>) throws {
        guard hosts.count<=16384 else {throw invalid}
        try save(Data(hosts.sorted().map{$0+"\n"}.joined().utf8),desktop)
    }
    func reconcileDesktop(_ active:Set<String>) throws {
        let stored=try desktopNames()
        let next=stored.intersection(active)
        if stored != next {try saveDesktop(next)}
    }

    // Turning off the system pack must also retire its pending restorations.
    // Manual mappings keep their own history.
    func resetAutomaticRestores() throws {
        guard let data=try read(history) else {return}
        let old=try JSONDecoder().decode([String:String].self,from:data)
        let other=old.filter{$0.value != "automatic"}
        if other != old {try save(JSONEncoder().encode(other),history)}
    }

    // Never present a timed override if it would outlive OS authorization.
    // Only restore mappings that this operation actually removed.
    func change(_ host:String, until:Int64?, apply: (String,Bool,Bool) throws -> Void,
                automatic:Bool, manual:Bool) throws {
        var overrides=try entries()
        let old=overrides
        guard Self.valid(host), (until != nil) != (overrides[host] != nil) else {
            throw Automatic.Failure("Choose a valid hostname and refresh the rules.")
        }
        let previous=try read(history) ?? Data("{}".utf8)
        var prior=try JSONDecoder().decode([String:String].self,from:previous)
        let adding=until != nil
        if adding && (automatic || manual) && until != 0 {
            throw Automatic.Failure("This host has a system rule. Use Always to remove it with administrator approval.")
        }
        if adding && automatic && manual { throw invalid }
        let kind = adding ? (automatic ? "automatic" : manual ? "manual" : "") : prior[host] ?? ""
        guard ["automatic","manual",""].contains(kind) else {throw invalid}
        if adding && !kind.isEmpty {prior[host]=kind} else {prior.removeValue(forKey:host)}
        overrides[host]=until
        try save(JSONEncoder().encode(prior),history)
        do {
            try write(overrides)
            if !kind.isEmpty {try apply(host,kind=="automatic",!adding)}
        } catch {
            do {try write(old); try save(previous,history)}
            catch {throw Automatic.Failure("Check exceptions and system hosts. Zap couldn’t undo an incomplete change.")}
            throw error
        }
    }
    func update(_ host:String,until:Int64?) throws {
        let current = try Automatic.read(list:[])
        let isManual = try HostRules.active(in:current.original).contains(host)
        try change(host,until:until,apply:{ name,automatic,restore in
            if automatic {
                if restore, Self.playerHosts.contains(name), try playbackEnabled() {
                    let data=try read(playbackRestore) ?? Data()
                    let names=Set(String(decoding:data,as:UTF8.self).split(separator:"\n").map(String.init))
                    try rememberPlayback(names.union([name]))
                    return
                }
                var hosts=Set(current.active)
                if restore {hosts.insert(name)} else {hosts.remove(name)}
                if hosts==Set(current.active) {return}
                let draft=try Automatic(original:current.original,list:hosts.sorted())
                guard draft.skipped==0 else {throw Automatic.Failure("An existing mapping conflicts with this host. Review hosts.")}
                try draft.apply(enable:!hosts.isEmpty)
            } else {
                try HostRules.set(name,blocked:restore)
            }
        },automatic:current.active.contains(host),manual:isManual)
    }
}
