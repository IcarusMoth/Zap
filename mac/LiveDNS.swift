import Foundation
import SystemConfiguration
import SwiftUI

struct ResolverSource: Equatable {
    let service: String
    let addresses: [String]

    static func current() -> Self? {
        guard let store = SCDynamicStoreCreate(nil, "Zap DNS" as CFString, nil, nil) else { return nil }
        func dictionary(_ name: String) -> [String:Any]? {
            SCDynamicStoreCopyValue(store, name as CFString) as? [String:Any]
        }
        guard let primary = dictionary("State:/Network/Global/IPv4") ?? dictionary("State:/Network/Global/IPv6"),
              let service = primary["PrimaryService"] as? String,
              let iface = primary["PrimaryInterface"] as? String, iface.hasPrefix("en"),
              let dns = dictionary("State:/Network/Service/" + service + "/DNS"),
              let raw = dns["ServerAddresses"] as? [String], !raw.isEmpty, raw.count <= 8,
              (dns["ServerPort"] as? Int ?? 53) == 53,
              dns["SupplementalMatchDomains"] == nil,
              dns["DNSProtocol"] == nil,
              raw.allSatisfy({ !$0.contains("%") && $0.utf8.count < 48 &&
                  $0.utf8.allSatisfy({ (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) || $0 == 46 || $0 == 58 }) })
        else { return nil }
        // Avoid sending lookups outside a tunnel or another configured resolver.
        if let keys = SCDynamicStoreCopyKeyList(store,"State:/Network/Service/.*/DNS" as CFString) as? [String] {
            for k in keys where !k.hasPrefix("State:/Network/Service/ZapLive-") && k != "State:/Network/Service/" + service + "/DNS" {
                if let other = dictionary(k), other["SupplementalMatchDomains"] != nil { return nil }
            }
        }
        return Self(service:service, addresses:raw)
    }
}

enum DNSGuard {
    // No network service preferences are written. The scutil session owns a
    // temporary key. EOF, worker death or app death closes the session.
    static func script(owner: pid_t, worker: pid_t, port: Int, nonce: UUID) -> String {
        precondition(owner > 1 && worker > 1 && (1024...65535).contains(port))
        return #"""
        set -eu
        export PATH=/usr/bin:/bin:/usr/sbin:/sbin
        alive() { /bin/kill -0 \#(owner) 2>/dev/null && /bin/kill -0 \#(worker) 2>/dev/null; }
        alive || exit 1
        {
            /usr/bin/printf '%s\n' 'd.init' 'd.add ServerAddresses * 127.0.0.1' 'd.add ServerPort # \#(port)' 'd.add SearchOrder # 1' 'd.add SupplementalMatchDomains * ""' 'd.add SupplementalMatchDomainsNoSearch # 1' 'add State:/Network/Service/ZapLive-\#(nonce.uuidString)/DNS temporary'
            while alive; do /bin/sleep 1; done
        } | /usr/sbin/scutil >/dev/null
        """#
    }

    // This is only the loopback worker's synthetic A record. A connected
    // datagram socket restricts responses to that port. Accept one exact answer
    // for the current question, including the worker's optional compressed name.
    static func query(_ name: String, at port: Int, expected: String) -> Bool {
        guard (1024...65535).contains(port), Automatic.valid(name),
              expected == "127.0.0.42" || expected == "0.0.0.0" else {return false}
        let id = UInt16.random(in:0...UInt16.max)
        var request:[UInt8] = [UInt8(id >> 8),UInt8(truncatingIfNeeded:id),1,0,0,1,0,0,0,0,0,0]
        for label in name.utf8.split(separator:46) {
            request.append(UInt8(label.count))
            request.append(contentsOf:label)
        }
        request += [0,0,1,0,1]
        let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else {return false}
        defer {Darwin.close(fd)}
        var timeout = timeval(tv_sec:1,tv_usec:0)
        guard setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,socklen_t(MemoryLayout<timeval>.size)) == 0
        else {return false}
        var peer = sockaddr_in()
        peer.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        peer.sin_family = sa_family_t(AF_INET)
        peer.sin_port = UInt16(port).bigEndian
        peer.sin_addr = in_addr(s_addr:inet_addr("127.0.0.1"))
        let connected = withUnsafePointer(to:&peer) { address in
            address.withMemoryRebound(to:sockaddr.self, capacity:1) {
                Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard connected == 0, request.withUnsafeBytes({ Darwin.send(fd,$0.baseAddress,$0.count,0) }) == request.count
        else {return false}
        var reply = [UInt8](repeating:0,count:1024)
        let size = Darwin.recv(fd,&reply,1024,0)
        let head = request.count
        guard size >= head+16, reply[0...1].elementsEqual(request[0...1]),
              reply[2] & 0xfa == 0x80, reply[3] & 0x0f == 0,
              reply[4..<12].elementsEqual([0,1,0,1,0,0,0,0]),
              reply[12..<head].elementsEqual(request[12...]) else {return false}
        let rr = size - 14
        guard (rr == head+2 && reply[head..<rr].elementsEqual([0xc0,12])) ||
              reply[head..<rr].elementsEqual(request[12..<(head-4)]),
              reply[rr..<(rr+4)].elementsEqual([0,1,0,1]),
              reply[(rr+8)..<(rr+10)].elementsEqual([0,4]) else {return false}
        return reply[(size-4)..<size].elementsEqual(expected == "127.0.0.42" ? [127,0,0,42] : [0,0,0,0])
    }

    // Test the system's actual resolver path, not just a direct socket.
    static func routed(_ name: String, blocked:Bool = false) -> Bool {
        var result: UnsafeMutablePointer<addrinfo>?
        var hints = addrinfo()
        hints.ai_family = AF_INET
        hints.ai_socktype = SOCK_STREAM
        guard getaddrinfo(name+".",nil,&hints,&result) == 0, let head = result else { return false }
        defer { freeaddrinfo(head) }
        var item: UnsafeMutablePointer<addrinfo>? = head
        while let cur = item {
            if let sa = cur.pointee.ai_addr, sa.pointee.sa_family == UInt8(AF_INET) {
                let ip = sa.withMemoryRebound(to:sockaddr_in.self,capacity:1) { $0.pointee.sin_addr.s_addr }
                if ip == inet_addr(blocked ? "0.0.0.0" : "127.0.0.42") { return true }
            }
            item = cur.pointee.ai_next
        }
        return false
    }
}

@MainActor
final class LiveDNS: ObservableObject {
    static let shared = LiveDNS()
    static let folder = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("Zap",isDirectory:true)
    static let state = folder.appendingPathComponent("learned-dns.txt")
    @Published private(set) var starting = false
    @Published private(set) var active = false
    @Published private(set) var message: String?
    @Published private(set) var learned = [String]()
    @Published private(set) var automatic = UserDefaults.standard.bool(forKey:"AutoLiveDNS")
    @Published private(set) var configuring = false
    @Published private(set) var installed = RouteSetup.present
    private var retry: Timer?
    private var retries = 0
    private var suspended = false
    private var connection: NSXPCConnection?
    var running: Bool { starting || active }

    func launched() {
        if automatic && RouteSetup.supported { start() }
    }
    func setAutomatic(_ enable:Bool) { configure(enable,repair:false) }
    func repairHelper() { configure(true,repair:true) }
    private func configure(_ enable:Bool,repair:Bool) {
        guard !configuring else { return }
        if !enable {
            automatic = false
            UserDefaults.standard.set(false,forKey:"AutoLiveDNS")
            stop()
            return
        }
        suspended = false
        if RouteSetup.enrolled && !repair { completeSetup(); return }
        retry?.invalidate()
        retry=nil
        configuring = true
        message = "Approve the DNS helper once in macOS."
        DispatchQueue.global(qos:.userInitiated).async {
            let result = Result { try RouteSetup.install() }
            DispatchQueue.main.async {
                self.configuring = false
                self.installed = RouteSetup.present
                switch result {
                case .success: self.completeSetup()
                case .failure(let error):
                    self.needsRepair=self.automatic
                    self.message=error.localizedDescription
                    if repair && self.automatic && RouteSetup.enrolled {self.later("Setup incomplete.")}
                }
            }
        }
    }
    private func completeSetup() {
        automatic = true
        UserDefaults.standard.set(true,forKey:"AutoLiveDNS")
        message = nil
        if !running { start() }
    }
    func removeHelper() {
        guard !configuring else {return}
        setAutomatic(false)
        configuring = true
        message = "Removing the DNS helper…"
        DispatchQueue.global(qos:.userInitiated).async {
            let result = Result { try RouteSetup.remove() }
            DispatchQueue.main.async {
                self.configuring = false
                self.installed = RouteSetup.present
                switch result {
                case .success: self.message = "DNS startup helper removed."
                case .failure(let error): self.message = error.localizedDescription
                }
            }
        }
    }
    private func later(_ reason:String) {
        message = reason
        needsRepair = automatic && !suspended
        guard automatic, !suspended, !configuring, retry == nil else {return}
        guard RouteSetup.enrolled else {
            message = "This build needs DNS setup. Choose Repair to approve it."
            return
        }
        let delay = [3,6,12,25,60][min(retries,4)]
        retries = min(retries+1,4)
        message = reason + " Retrying in " + String(delay) + " s."
        retry = Timer.scheduledTimer(withTimeInterval:Double(delay),repeats:false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else {return}
                self.retry = nil
                if self.automatic && !self.suspended {self.start()}
            }
        }
    }
    private var worker: Process?
    private var input: Pipe?
    private var output: Pipe?
    private var port: Int?
    private let commands = DispatchQueue(label:"personal.zap.resolver.control")
    @Published private(set) var needsRepair = false
    private var checks = 0
    private var timer: Timer?
    private var token: UUID?
    private var checking = false
    private var attempts = 0
    private var panelVisible = false
    private var learnedDate: Date?

    func panel(_ visible:Bool) {
        panelVisible = visible
        if visible {refresh()}
        else {learned = []; learnedDate = nil}
    }

    func refresh() {
        guard panelVisible else {return}
        let date = try? Self.state.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate
        if let date, date == learnedDate {return}
        let data = (try? String(contentsOf:Self.state,encoding:.ascii)) ?? ""
        learnedDate = date
        let items = data.split(separator:"\n").map(String.init).filter(Automatic.valid)
        if items != learned { learned = items }
    }
    func clear() {
        guard !running else {return}
        do { try FileManager.default.removeItem(at:Self.state); message = nil; refresh() }
        catch { message = "Couldn’t remove the saved DNS rules." }
    }
    // One request in flight per worker. A missing or unrelated response can
    // never count as a successful block. The caller also tests the DNS answer.
    nonisolated static func exchange(_ line:String, writer:FileHandle, reader:FileHandle) -> String? {
        do {
            try writer.write(contentsOf:Data((line+"\n").utf8))
            var fd=pollfd(fd:reader.fileDescriptor,events:Int16(POLLIN),revents:0)
            guard Darwin.poll(&fd,1,2500)==1, (fd.revents & Int16(POLLIN)) != 0 else {return nil}
            // Every response is one atomic pipe write smaller than PIPE_BUF.
            // Foundation's read(upToCount:) can wait for more bytes on macOS.
            var bytes=[UInt8](repeating:0,count:300)
            let count=Darwin.read(reader.fileDescriptor,&bytes,300)
            guard count>1, bytes[count-1]==10 else {return nil}
            return String(bytes:bytes.prefix(count-1),encoding:.ascii)
        } catch {return nil}
    }
    func verify(_ host:String, learn:Bool, completion:@escaping (String?) -> Void) {
        guard active, worker?.isRunning == true, let input, let output, let port, let id=token,
              Automatic.valid(host) else {completion(nil);return}
        commands.async {
            let result=Self.exchange((learn ? "ZAP " : "CHECK ")+host, writer:input.fileHandleForWriting,
                                     reader:output.fileHandleForReading)
            let confirmed = result=="BLOCKED "+host && DNSGuard.query(host,at:port,expected:"0.0.0.0")
            if learn && confirmed {
                // Bundled DNS rules may be third-party-only in the browser.
                // Keep an explicit Zap eligible for exact sharing as well.
                try? LocalPolicy.local.record(host)
            }
            let status = confirmed ? "BLOCKED" : result=="ALLOWED "+host ? "ALLOWED" :
                         result=="UNKNOWN "+host ? "UNKNOWN" : result=="REJECTED "+host ? "REJECTED" : nil
            DispatchQueue.main.async {
                guard self.token==id && self.active else {completion(nil);return}
                if status==nil {self.stop("Couldn’t verify DNS filtering. Restoring system DNS.")}
                self.refresh()
                completion(status)
            }
        }
    }
    func stop(_ reason:String? = nil) {
        token = nil
        if reason == nil { suspended = true }
        retry?.invalidate()
        retry = nil
        connection?.invalidate()
        connection = nil
        timer?.invalidate()
        timer = nil
        checking = false
        let process = worker
        try? input?.fileHandleForWriting.close()
        input = nil
        output = nil
        port = nil
        needsRepair = reason != nil && automatic && !suspended
        worker = nil
        active = false
        starting = false
        message = reason ?? "Live DNS is off. The temporary resolver will clear automatically."
        if let process {
            DispatchQueue.global().asyncAfter(deadline:.now()+1.5) {
                if process.isRunning { process.terminate() }
            }
        }
        refresh()
        if let reason { later(reason) }
    }
    func start() {
        guard !running && !configuring else { return }
        suspended = false
        retry?.invalidate()
        retry = nil
        if automatic && !RouteSetup.enrolled {
            later("DNS setup required.")
            return
        }
        if let store = SCDynamicStoreCreate(nil,"Zap DNS check" as CFString,nil,nil),
           let keys = SCDynamicStoreCopyKeyList(store,"State:/Network/Service/ZapLive-.*/DNS" as CFString) as? [String],
           !keys.isEmpty {
            later("Waiting for the previous DNS session to end.")
            return
        }
        guard let source = ResolverSource.current() else {
            later("Waiting for compatible Wi-Fi or Ethernet.")
            return
        }
        guard let executable = Bundle.main.url(forAuxiliaryExecutable:"ZapDNS") else {
            message = "Zap DNS is missing from this build."
            return
        }
        let nonce = UUID()
        let health = "zap-"+nonce.uuidString.lowercased()+".example.org"
        let p = Process(), control = Pipe(), ready = Pipe()
        p.executableURL = executable
        p.arguments = ["-port","0","-upstream",source.addresses.joined(separator:","),"-state",Self.state.path,
                       "-health",health,"-control"]
        p.standardInput = control
        p.standardOutput = ready
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self, self.token == nonce, self.worker === process else {return}
                self.stop("The DNS worker stopped. Restoring system DNS.")
            }
        }
        do {
            try FileManager.default.createDirectory(at:Self.folder,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            try p.run()
        } catch { later("Couldn’t start the local DNS worker."); return }
        token = nonce
        input = control
        output = ready
        checks = 0
        worker = p
        starting = true
        attempts = 0
        message = "Checking the local resolver…"
        DispatchQueue.global(qos:.userInitiated).async {
            let row = String(decoding:ready.fileHandleForReading.availableData,as:UTF8.self)
            let port = Int(row.dropFirst(6).trimmingCharacters(in:.whitespacesAndNewlines)) ?? 0
            let ok = row.hasPrefix("READY ") && (1024...65535).contains(port)
                && DNSGuard.query(health,at:port,expected:"127.0.0.42")
                && DNSGuard.query("blocked.zap.invalid",at:port,expected:"0.0.0.0")
            DispatchQueue.main.async {
                guard self.token == nonce else {return}
                guard ok && p.isRunning else {self.stop("Local resolver test failed. Network settings were left alone."); return}
                self.port = port
                self.authorize(nonce,source,health,port,p.processIdentifier)
            }
        }
    }

    private func authorize(_ id:UUID,_ source:ResolverSource,_ health:String,_ port:Int,_ pid:pid_t) {
        if automatic {
            message = "Connecting to the DNS helper…"
            let client = NSXPCConnection(machServiceName:RoutePolicy.service, options:.privileged)
            if RouteSetup.client == RoutePolicy.releaseClient {
                client.setCodeSigningRequirement("identifier \"" + RoutePolicy.service +
                    "\" and certificate leaf = H\"" + RoutePolicy.releaseSigner + "\"")
            }
            connection = client
            client.remoteObjectInterface = NSXPCInterface(with:ZapRouteProtocol.self)
            let lost: () -> Void = { [weak self] in
                DispatchQueue.main.async {
                    guard let self, self.token == id else {return}
                    self.stop("DNS helper disconnected.")
                }
            }
            client.interruptionHandler = lost
            client.invalidationHandler = lost
            client.resume()
            guard let proxy = client.remoteObjectProxyWithErrorHandler({ _ in lost() }) as? ZapRouteProtocol else {
                self.stop("DNS helper unavailable.");return
            }
            proxy.activate(port,nonce:id.uuidString) { accepted in
                if !accepted { lost() }
            }
        } else {
            message = "Waiting for macOS approval…"
            let command = DNSGuard.script(owner:getpid(),worker:pid,port:port,nonce:id)
            DispatchQueue.global(qos:.utility).async {
                let result = Result { try HostRules.authorize(command) }
                DispatchQueue.main.async {
                    guard self.token == id else {return}
                    if case let .failure(error) = result, error.localizedDescription.contains("canceled") {
                        self.stop("Administrator approval canceled.")
                    } else {self.stop("macOS ended the temporary DNS session.")}
                }
            }
        }
        func poll() {
            guard token == id, !checking else {return}
            guard worker?.isRunning == true else {stop("The DNS worker stopped. The temporary resolver will clear automatically.");return}
            guard ResolverSource.current() == source else {stop("Network or VPN changed. Live DNS stopped to protect your connection.");return}
            refresh()
            checking = true
            // Recheck the blocking path as well as liveness once per minute.
            let canary = checks % 5 == 0
            checks += 1
            DispatchQueue.global(qos:.utility).async {
                let live = DNSGuard.query(health,at:port,expected:"127.0.0.42")
                    && (!canary || DNSGuard.query("blocked.zap.invalid",at:port,expected:"0.0.0.0"))
                let store = SCDynamicStoreCreate(nil,"Zap DNS check" as CFString,nil,nil)
                let key = "State:/Network/Service/ZapLive-"+id.uuidString+"/DNS"
                let registered = SCDynamicStoreCopyValue(store,key as CFString) != nil
                let routed = registered && live && DNSGuard.routed(health)
                DispatchQueue.main.async {
                    guard self.token == id else {return}
                    self.checking = false
                    self.attempts += 1
                    if !live {self.stop("The local DNS worker is unresponsive. Restoring system DNS.");return}
                    if routed {
                        if !self.active {
                            self.message = nil
                            self.active = true
                            self.needsRepair = false
                            self.retries = 0
                            self.starting = false
                        }
                        self.attempts = 0
                        self.timer?.fireDate = Date().addingTimeInterval(12)
                    } else if self.active || (registered && self.attempts > 8) || self.attempts > (self.automatic ? 12 : 120) {
                        self.stop("Couldn’t verify the system DNS route. Live DNS has been stopped.")
                    }
                }
            }
        }
        timer = Timer.scheduledTimer(withTimeInterval:1,repeats:true){ _ in
            MainActor.assumeIsolated {poll()}
        }
        timer?.tolerance = 0.15
    }
}

struct DNSPanel: View {
    @ObservedObject var dns = LiveDNS.shared
    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Label(dns.active ? "On · Maximum" : dns.starting ? "Starting…" : "Off",systemImage:"network")
                .font(.system(size:18,weight:.semibold))
            Text("Blocks ad domains, new subdomains and aliases. Ordinary lookups go to your current DNS servers. Only learned ad names are saved.")
                .lineSpacing(2).fixedSize(horizontal:false,vertical:true)
            if RouteSetup.supported {
                Toggle("Start Live DNS with Zap",isOn:Binding(get:{dns.automatic},set:dns.setAutomatic))
                    .toggleStyle(.switch).disabled(dns.configuring)
                Text("One administrator approval installs a helper. Quit or stop to restore system DNS. Filtering resumes on the next launch if enabled.")
                    .font(.system(size:12)).foregroundStyle(.secondary).lineSpacing(2).fixedSize(horizontal:false,vertical:true)
                if dns.installed || dns.needsRepair {
                    HStack {
                        if !RouteSetup.enrolled || (dns.needsRepair && !dns.running) {
                            Button("Repair…") { dns.repairHelper() }
                            Spacer()
                        }
                        if dns.installed {Button("Remove DNS helper…",action:dns.removeHelper)}
                    }.buttonStyle(.plain).disabled(dns.configuring).font(.system(size:12))
                }
            }
            Text("Live DNS applies Maximum independently of the hosts list.")
                .font(.system(size:12)).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            HStack {
                Text("\(dns.learned.count) learned").fontWeight(.medium)
                Spacer()
                Button("Clear learned rules",action:dns.clear).buttonStyle(.plain)
                    .disabled(dns.running || dns.learned.isEmpty)
            }
            ScrollView {
                LazyVStack(alignment:.leading) {
                    ForEach(dns.learned,id:\.self) { name in
                        Text(name).lineLimit(1).truncationMode(.middle).font(.system(size:12,design:.monospaced)).textSelection(.enabled)
                    }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
            if let text = dns.message { Text(text).font(.system(size:12)).fixedSize(horizontal:false,vertical:true) }
            Button(dns.running ? "Stop Live DNS" : "Start Live DNS…") {
                if dns.running {dns.stop()} else {dns.start()}
            }.buttonStyle(Action(primary:true)).disabled(dns.configuring)
        }.onAppear { dns.panel(true) }.onDisappear { dns.panel(false) }
    }
}
