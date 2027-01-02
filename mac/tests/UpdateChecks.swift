import Foundation

// Offline only. Run with mac/[A-Z]*.swift. No real installer, preferences,
// live Zap instance, network, permissions or application data are used.
@main
struct UpdateChecks {
    static func main() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("Zap's tests \(UUID())")
        defer {try? fm.removeItem(at:home)}
        let app = home.appendingPathComponent("Applications/Zap.app")
        let worker = app.appendingPathComponent("Contents/MacOS/ZapDNS")
        let folder = home.appendingPathComponent("Library/Application Support/Zap/Updates")
        let filters = folder.appendingPathComponent("filters-1777777777")
        let package = folder.appendingPathComponent("Zap-0.8.3-macOS-Universal.pkg")
        let response = worker.deletingLastPathComponent().appendingPathComponent("response")
        try fm.createDirectory(at:filters, withIntermediateDirectories:true)
        try fm.createDirectory(at:worker.deletingLastPathComponent(), withIntermediateDirectories:true)
        // No service, account, real login entry or real application is touched.
        let startup = LoginAgent(home:home)
        func jobPresent() -> Bool {try! startup.exists()}
        precondition(!jobPresent() && startup.app.path == app.path)
        enum Cancel: Error {case cancelled}
        do {
            try startup.migrate {throw Cancel.cancelled}
            preconditionFailure()
        } catch Cancel.cancelled {}
        precondition(!jobPresent())
        var removedLogin = false
        try startup.migrate {removedLogin = true}
        precondition(removedLogin && jobPresent())
        let original = try Data(contentsOf:startup.file)
        let config = try PropertyListSerialization.propertyList(from:original,format:nil) as! [String:Any]
        precondition(config["ProgramArguments"] as? [String] == ["/usr/bin/open","-g",app.path,"--args","--background"])
        precondition(config["Label"] as? String == "personal.zap.desktop.login")
        precondition(config["RunAtLoad"] as? Bool == true && config["KeepAlive"] == nil)
        let before = try fm.attributesOfItem(atPath:startup.file.path)[.systemFileNumber] as! NSNumber
        for version in ["0.7.1", "0.7.2", "0.7.3", "0.7.2"] {
            try Data(version.utf8).write(to:worker,options:.atomic)
            try startup.set(true)
            precondition(jobPresent())
            let entries = try fm.contentsOfDirectory(atPath:startup.folder.path)
            let after = try fm.attributesOfItem(atPath:startup.file.path)[.systemFileNumber] as! NSNumber
            precondition(entries == [startup.file.lastPathComponent] && before == after)
        }
        try startup.set(false)
        try startup.set(false)
        precondition(!jobPresent())
        try fm.createSymbolicLink(at:startup.file,withDestinationURL:worker)
        for enabled in [true,false] {
            do {try startup.set(enabled); preconditionFailure()} catch is LoginAgent.Conflict {}
        }
        try fm.removeItem(at:startup.file)
        try Data("somebody else".utf8).write(to:startup.file)
        do {try startup.set(false); preconditionFailure()} catch is LoginAgent.Conflict {}
        try fm.removeItem(at:startup.file)
        let locks = home.appendingPathComponent("Locks")
        let first = try DesktopSession.acquire(in:locks)!
        let second = try DesktopSession.acquire(in:locks)
        precondition(second == nil)
        try first.close()
        let nextSession = try DesktopSession.acquire(in:locks)
        precondition(nextSession != nil)
        print("PASS one fixed login job through updates and rollback, refusal on conflicts, off switch and exclusive startup")
        let client = UpdateClient(worker:worker, current:"0.7.0", folder:folder)
        let body = Data("adcheck.example.org\n".utf8)
        let pkg = Data("synthetic package\n".utf8)
        try pkg.write(to:package)
        for list in Automatic.Update.List.allCases {try body.write(to:filters.appendingPathComponent(list.filename))}
        let fields = ["ok","1777777777","0.8.3",HostRules.digest(pkg)] +
            Array(repeating:HostRules.digest(body), count:4) + ["1777777778"]
        func line(_ parts:[String]) -> Data {Data((parts.joined(separator:"\t") + "\n").utf8)}
        func parse(_ data:Data) -> UpdateReport? { UpdateReport(data,current:client.current,folder:folder) }
        let raw = line(fields)
        let report = parse(raw)!
        let release = report.installer!
        precondition(release.file == package && release.matches())
        precondition(report.checked?.timeIntervalSince1970 == 1777777778)
        for list in Automatic.Update.List.allCases {
            let result = try report.filters!.hosts(list)
            precondition(result == ["adcheck.example.org"])
        }
        precondition(AdMatcher.current(report.filters)?.candidate("adcheck.example.org") == "adcheck.example.org")
        for state in ["ok","unconfigured","offline","error"] {
            precondition(parse(line([state] + Array(repeating:"-", count:8)))?.state.rawValue == state)
        }
        for (index,text) in [(0,"OK"),(1,"../../test"),(1,"-"),(2,"0.7.0"),(2,"0.6.9"),(2,"0.08.0"),
                             (2,"0.8.3;echo"),(2,"0.8.3-beta"),(2,"1.10000.1"),(3,"-"),(5,"X"),(8,"-1")] {
            var broken = fields
            broken[index] = text
            precondition(parse(line(broken)) == nil)
        }
        precondition(parse(raw.dropLast()) == nil && parse(raw + raw) == nil)
        print("PASS update framing, fixed paths, stable version checks and verified filter selection")

        let policy = LocalPolicy(folder:home.appendingPathComponent("Policy"))
        try policy.record("zz.user.example")
        try policy.write(["adcheck.example.org":0])
        let domains = Data("new.example.org\nold.example.org\n".utf8)
        try domains.write(to:filters.appendingPathComponent("suffixes.txt"))
        var next = fields
        next[7] = HostRules.digest(domains)
        let delta = try SafariSnapshot.additions(parse(line(next))!.filters!, expanded:[], suffixes:["old.example.org"])
        precondition(delta == ["adcheck.example.org","new.example.org"])
        let snapshot = try SafariSnapshot(policy, now:1777777778, additions:delta)
        precondition(snapshot.allowed["adcheck.example.org"] == 0 && snapshot.blocked.contains("zz.user.example"))
        let full = try SafariSnapshot(policy, now:1777777778, additions:(0...16384).map {"ad\($0).example.org"})
        precondition(full.blocked.count == 16384 && full.blocked.contains("zz.user.example"))
        let removed = try SafariSnapshot(policy, now:1777777778, additions:[])
        precondition(removed.blocked == ["zz.user.example"])
        try body.write(to:filters.appendingPathComponent("suffixes.txt"))
        print("PASS Safari filter additions, exceptions, capacity, user priority and withdrawal")

        let fixture = #"""
        #!/bin/sh
        [ "$1" = --updates ] || exit 2
        case "$2" in status|auto|check) /bin/cat "$(/usr/bin/dirname "$0")/response";; *) exit 2;; esac
        """#
        try Data(fixture.utf8).write(to:worker)
        try fm.setAttributes([.posixPermissions:0o700],ofItemAtPath:worker.path)
        try raw.write(to:response)
        for command in [UpdateClient.Request.status, .auto, .check] {
            precondition(client.read(command)?.installer == release)
        }
        precondition(client.verified(release) != nil)
        var offline = fields
        offline[0] = "offline"
        try line(offline).write(to:response)
        precondition(client.verified(release) == nil)
        try raw.write(to:response)
        let extra = home.appendingPathComponent("extra")
        try fm.linkItem(at:package,to:extra)
        precondition(!release.matches())
        try fm.removeItem(at:package)
        try fm.createSymbolicLink(at:package,withDestinationURL:extra)
        precondition(!release.matches())
        try fm.removeItem(at:package)
        try fm.moveItem(at:extra,to:package)
        let standard = filters.appendingPathComponent("automatic.txt")
        try Data("tampered.example.net\n".utf8).write(to:standard)
        precondition((try? report.filters?.hosts(.automatic)) == nil)
        print("PASS signed-status recheck, link rejection and filter tampering")

        // Substitute every action with an in-process shell stub before starting
        // the fixture. The script still re-reads the worker and hashes the file.
        var bodyScript = MacUpgrade.script
        for (name, command) in [("/usr/sbin/installer","simulate_install"),("/usr/bin/open","simulate_open"),
                                ("/usr/bin/codesign","simulate_sign"),("/usr/bin/plutil","simulate_version"),
                                ("/bin/kill","false")] {
            precondition(bodyScript.contains(name))
            bodyScript = bodyScript.replacingOccurrences(of:name,with:command)
            precondition(!bodyScript.contains(name))
        }
        let fixtureScript = #"""
        simulate_install() {
            [ "$1" = "-pkg" ] && [ "$2" = "$pkg" ] && [ "$3" = "-target" ] &&
            [ "$4" = "CurrentUserHomeDirectory" ] && [ "$#" = 4 ] || exit 99
            echo installer
            [ "$MODE" != fail ]
        }
        simulate_open() { echo "$4 $5"; }
        simulate_sign() {
            if [ "$6" = "$app" ]; then
                [ "$5" = "-R=$expected" ] && [ -n "$expected" ] || exit 98
                [ "$MODE" != wrongSigner ] || return 1
            fi
            return 0
        }
        simulate_version() { if [ "$MODE" = old ]; then echo 0.7.0; else echo 0.8.3; fi; }
        """# + "\n" + bodyScript
        try fm.createDirectory(at:home.appendingPathComponent("Applications/Zap for Safari.app"), withIntermediateDirectories:true)
        func simulate(_ mode:String,_ expected:String) throws {
            let process = Process(), output = Pipe()
            process.executableURL = URL(fileURLWithPath:"/bin/sh")
            process.environment = ["HOME":home.path, "PATH":"/usr/bin:/bin", "MODE":mode]
            process.arguments = ["-c",fixtureScript,"Zap","1234",app.path,package.path,report.line,release.hash,release.version,RoutePolicy.requirement(RoutePolicy.releaseClient)!]
            process.standardOutput = output
            try process.run()
            let text = String(decoding:output.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self)
            process.waitUntilExit()
            precondition(text == expected, text)
            precondition(process.terminationStatus == (mode == "ok" ? 0 : 1))
        }
        try startup.set(true)
        try simulate("ok","installer\n--background --update-complete\n")
        try simulate("fail","installer\n--background --update-failed\n")
        try simulate("wrongSigner","")
        try simulate("old","installer\n--background --update-failed\n")
        try line(offline).write(to:response)
        try simulate("offline","--background --update-failed\n")
        try raw.write(to:response)
        try body.write(to:package)
        precondition(client.verified(release) == nil)
        try simulate("tamper","--background --update-failed\n")
        let afterRollback = try Data(contentsOf:startup.file)
        precondition(afterRollback == original)
        try startup.set(false)
        try simulate("tamper","--background --update-failed\n")
        precondition(!jobPresent())
        print("PASS simulated upgrade, installer refusal, wrong version, stale status and package tampering")
    }
}
