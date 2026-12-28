import Foundation
import Darwin
@main struct Check {
    static func main() throws {
        let executable = URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL
        guard let bundle = Bundle(url:executable), let worker = bundle.url(forAuxiliaryExecutable:"ZapDNS") else {fatalError("Missing DNS worker")}
        let config = ResolverSource.current()
        print("Eligible network configuration:",config != nil, "upstream count:",config?.addresses.count ?? 0)
        let store = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        try FileManager.default.createDirectory(at:store,withIntermediateDirectories:true)
        defer {try? FileManager.default.removeItem(at:store)}
        let url = store.appendingPathComponent("learned")
        let p=Process(), input=Pipe(), output=Pipe()
        p.executableURL=worker
        p.arguments=["-upstream",config?.addresses.joined(separator:",") ?? "192.0.2.1","-port","0","-control","-state",url.path]
        p.standardInput=input
        p.standardOutput=output
        try p.run()
        defer {if p.isRunning {p.terminate()}}
        let response=String(decoding:output.fileHandleForReading.availableData,as:UTF8.self)
        guard response.hasPrefix("READY "), let port=Int(response.dropFirst(6).trimmingCharacters(in:.whitespacesAndNewlines)) else {fatalError("Not ready")}
        precondition(DNSGuard.query("health.zap.invalid",at:port,expected:"127.0.0.42"))
        precondition(DNSGuard.query("overwolf-d.openx.net",at:port,expected:"0.0.0.0"))
        precondition(DNSGuard.query("unknown-subdomain.openx.net",at:port,expected:"0.0.0.0"))
        precondition(!DNSGuard.query("health.zap.invalid",at:port,expected:"0.0.0.0"))
        precondition(!DNSGuard.query("overwolf-d.openx.net",at:port,expected:"127.0.0.42"))
        precondition(!DNSGuard.query("bad..name",at:port,expected:"0.0.0.0"))
        precondition(!DNSGuard.query("health.zap.invalid",at:65536,expected:"127.0.0.42"))
        precondition(!DNSGuard.query("health.zap.invalid",at:port,expected:"127.0.0.1"))
        let guardScript = DNSGuard.script(owner:getpid(),worker:p.processIdentifier,port:port,nonce:UUID())
        precondition(guardScript.contains("/DNS temporary") && !guardScript.contains("networksetup"))
        // Replace scutil with a sink. No system settings or privilege requests.
        let dummy = Process(), log = Pipe()
        dummy.executableURL = URL(fileURLWithPath:"/bin/sh")
        dummy.arguments=["-c",guardScript.replacingOccurrences(of:"/usr/sbin/scutil >/dev/null",with:"/bin/cat")]
        dummy.standardOutput=log
        try dummy.run()
        Thread.sleep(forTimeInterval:0.25)
        precondition(dummy.isRunning)
        func send(_ command:String) -> String? {
            LiveDNS.exchange(command,writer:input.fileHandleForWriting,reader:output.fileHandleForReading)
        }
        precondition(send("ZAP adserver.delivery.org")=="BLOCKED adserver.delivery.org")
        precondition(DNSGuard.query("adserver.delivery.org",at:port,expected:"0.0.0.0"))
        precondition(send("ZAP accounts.example.org")=="REJECTED accounts.example.org")
        precondition(DNSGuard.query("blocked.zap.invalid",at:port,expected:"0.0.0.0"))
        let rules=LocalPolicy(folder:store)
        try rules.write(["adserver.delivery.org":0])
        precondition(send("CHECK adserver.delivery.org")=="ALLOWED adserver.delivery.org")
        precondition(send("ZAP adserver.delivery.org")=="REJECTED adserver.delivery.org")
        try rules.write([:])
        precondition(send("CHECK adserver.delivery.org")=="BLOCKED adserver.delivery.org")
        try input.fileHandleForWriting.close()
        for _ in 0..<40 where p.isRunning || dummy.isRunning {Thread.sleep(forTimeInterval:0.10)}
        if dummy.isRunning {dummy.terminate();fatalError("guard failed to stop")}
        precondition(!p.isRunning)
        precondition(String(decoding:log.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self).contains("DNS temporary"))
        let saved=try String(contentsOf:url,encoding:.utf8)
        precondition(saved=="adserver.delivery.org\nunknown-subdomain.openx.net\n")
        print("PASS packaged resolver, health, novel ad subdomain, Zap, learned-only file, supervisor exit and EOF shutdown")
    }
}
