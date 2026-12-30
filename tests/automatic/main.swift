import Foundation
import Darwin
let manager = FileManager.default
let temp = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
try manager.createDirectory(at:temp,withIntermediateDirectories:false)
let local = temp.appendingPathComponent("hosts")
let stage = URL(fileURLWithPath:"/private/tmp/").appendingPathComponent(UUID().uuidString)
defer { try? manager.removeItem(at: temp); try? manager.removeItem(at: stage) }
precondition(geteuid() != 0)
var count = 0
func check(_ good: @autoclosure () throws -> Bool, line: Int = #line) throws {
    guard try good() else { fatalError("Failed at line \(line)") }
    count += 1
}
func rejected(_ block: () throws -> Void, line: Int = #line) {
    do { try block(); fatalError("Accepted at line \(line)") } catch { count += 1 }
}
func run(_ script:String, expectSuccess:Bool = true) throws {
    let sh = script.replacingOccurrences(of:"cd /private/etc",with:"cd .")
        .replacingOccurrences(of:"'1:0'",with:"'1:\(geteuid())'")
    precondition(!sh.contains("/etc") && sh.contains("cd .") && !sh.contains("osascript"))
    let p = Process()
    p.currentDirectoryURL = temp
    p.executableURL = URL(fileURLWithPath:"/bin/sh")
    p.arguments = ["-c",sh]
    let pipe = Pipe()
    p.standardError = pipe
    try p.run()
    let msg = String(decoding:pipe.fileHandleForReading.readDataToEndOfFile(),as:UTF8.self)
    p.waitUntilExit()
    if (p.terminationStatus == 0) != expectSuccess { fatalError("Transaction status \(p.terminationStatus) \(msg)") }
    count += 1
}
let bytes = try Data(contentsOf:URL(fileURLWithPath:"shared/automatic.txt"))
let list = try Automatic.parseList(bytes,digest:HostRules.digest(bytes))
try check(list.count > 500 && Set(Automatic.sample).isSubset(of:list))
try check(!list.contains(where: { $0.hasSuffix("curseforge.com") || $0.hasSuffix("forgecdn.net") || $0.hasSuffix("overwolf.com") }))
for text in ["foo\n", "*.bad.net\n","ads.example; id\n", "domain.org\ndomain.org\n","Abcd.com\n","0.0.0.0\n","a.zz\r\n","foo.bar\n\n"] {
    let d = Data(text.utf8)
    rejected { _ = try Automatic.parseList(d,digest:HostRules.digest(d)) }
}
rejected { _ = try Automatic.parseList(bytes,digest:"wrong") }
for orig in [Data(), Data("127.0.0.1 localhost\n::1 localhost\n".utf8),Data("# example\r\n192.0.2.1 myhost ADS.PUBMATIC.COM. # original\r\n#no newline".utf8)] {
    try orig.write(to: local)
    let draft = try Automatic(original:orig,list:list)
    try check(draft.skipped == (orig.contains(35) ? 1 : 0))
    try check(draft.active.isEmpty)
    let first = try draft.prepare(enable:true,stage:stage)
    defer { try? manager.removeItem(at:stage) }
    try run(first.script)
    let applied = try Data(contentsOf: local)
    try check(applied == first.expected)
    let second = try Automatic(original:applied,list:list)
    try check(second.active == draft.available)
    try check(try HostRules.active(in:applied).isEmpty)
    try check(second.outside == orig)
    rejected { _ = try second.prepare(enable:true,stage:stage) }
    var modified = applied
    modified[100] ^= 1
    rejected { _ = try Automatic(original:modified,list:list) }
    rejected { _ = try Automatic(original:applied + applied,list:list) }
    rejected { _ = try Automatic(original:Data(applied.dropFirst(5)),list:list) }
    let user = Data("# unrelated entry\n".utf8)
    try (user + applied).write(to:local)
    let rollback = try Automatic(original:Data(contentsOf:local),list:list).prepare(enable:false,stage:stage)
    try run(rollback.script)
    try check(try Data(contentsOf:local) == user + orig)
    try run(first.script,expectSuccess:false)
    try check(try Data(contentsOf:local) == user + orig)
    try orig.write(to:local)
    let originalFragment = try Data(contentsOf:stage)
    try Data(repeating:65,count:originalFragment.count).write(to:stage)
    try run(first.script,expectSuccess:false)
    try check(try Data(contentsOf:local) == orig)
}
let mr = HostRules.allowed.first!
try Data().write(to: local)
try run(HostRules.operation(mr,blocked:true,original:Data())!)
let manual = try Data(contentsOf:local)
let job = try Automatic(original:manual,list:list)
try check(job.skipped == 1 && !job.available.contains(mr))
let first = try job.prepare(enable:true,stage:stage)
try run(first.script)
try check(try HostRules.active(in:Data(contentsOf:local)) == [mr])
try manager.removeItem(at:stage)
let updated = try Automatic(original:Data(contentsOf:local),list:list + ["ads.example.net"])
try run(updated.prepare(enable:true,stage:stage).script)
let after = try Automatic(original:Data(contentsOf:local),list:list)
try check(after.active.contains("ads.example.net"))
try run(after.prepare(enable:false,stage:stage).script)
try check(try Data(contentsOf:local) == manual)
print("PASS",count,"automatic protection tests on disposable files with",list.count,"domains")

for edition in ["expanded", "maximum"] {
let extraURL = URL(fileURLWithPath:"shared/"+edition+".txt")
if manager.fileExists(atPath: extraURL.path) {
    let raw = try Data(contentsOf:extraURL)
    let large = try Automatic.parseList(raw,digest:HostRules.digest(raw))
    let extra = try String(contentsOfFile:"shared/detected.txt",encoding:.utf8)
        .split(separator:"\n").filter{ !$0.hasPrefix("#") }.map(String.init)
    try check(Set(list + extra).isSubset(of:large))
    try check(large.count > list.count)
    let baseline = Data("127.0.0.1 localhost\n# no trailing newline".utf8)
    try baseline.write(to:local)
    try manager.removeItem(at:stage)
    try run(Automatic(original:baseline,list:list).prepare(enable:true,stage:stage).script)
    try manager.removeItem(at:stage)
    let beforeExpansion = try Data(contentsOf:local)
    let expansion = try Automatic(original:beforeExpansion,list:large).prepare(enable:true,stage:stage)
    try run(expansion.script)
    let live = try Automatic(original:Data(contentsOf:local),list:large)
    try check(live.active == large)
    try check(live.outside == baseline)
    try manager.removeItem(at:stage)
    try run(Automatic(original:live.original,list:list).prepare(enable:true,stage:stage).script)
    try check(try Data(contentsOf:local) == beforeExpansion)
    try run(Automatic(original:beforeExpansion,list:large).prepare(enable:false,stage:stage).script)
    try check(try Data(contentsOf:local) == baseline)
    print("PASS",edition,"rollout and rollback",large.count,"hosts", expansion.expected.count,"bytes",count,"checks total")
}
}

let matcher = AdMatcher(exact:Set(list),suffix:["openx.net","anotherbidder.com"])
for h in ["ads.example.com", "x.new.openx.net","auction.anotherbidder.com", "s.nitropay.com","VIDEO-ADS.PUBMATIC.COM."] {
    try check(matcher.candidate(h) != nil)
}
for h in ["notopenx.net","pubmatic.com","www.openx.net","login.pubmatic.com","shop.example.net",
          "content.overwolf.com","assets.forgecdn.net","adserver.company.internal","ads.local","ads.home.arpa",
          "0.0.0.0","ads.foo.org/path","ads.app.example.com\n","ads.example.org;id","ads.abc.net.."] {
    try check(matcher.candidate(h) == nil)
}
let userLine=Data("192.0.2.1 ads.special.org\n".utf8)
try check(try matcher.change(for:"ads.special.org",original:userLine) == nil)
let addition=try matcher.change(for:"new.anotherbidder.com", original:userLine)!
try manager.removeItem(at:stage)
let newData=try addition.prepare(enable:true,stage:stage).expected
try check(try matcher.change(for:"new.anotherbidder.com",original:newData) == nil)
let more=try matcher.change(for:"ads.example.com",original:newData)!
try check(Set(more.available) == ["new.anotherbidder.com","ads.example.com"])
try check(try more.prepare(enable:false,stage:stage).expected == userLine)
print("PASS host learning and exclusion checks,",count,"total")

let maximumList = try String(contentsOfFile:"shared/maximum.txt", encoding:.ascii).split(separator:"\n").map(String.init)
func tagged(_ text:String) -> Data {
    let data = Data(text.utf8)
    return Data(("# Zap automatic v1 " + HostRules.digest(data) + "\n").utf8) + data + Data("# End Zap automatic v1\n".utf8)
}
let full = tagged(maximumList.map{"0.0.0.0 \($0)\n:: \($0)\n"}.joined())
let status = try Automatic.summary(full)
try check(status.count == maximumList.count && status.manual == Set(HostRules.allowed))
try check(try Automatic.summary(Data()).count == 0)
for malformed in ["", "0.0.0.0 ad.one\n:: ad.two\n", "0.0.0.0 ad.one\n:: ad.one", "0.0.0.0 bad-.one\n:: bad-.one\n", "0.0.0.0 ad.two\n:: ad.two\n0.0.0.0 ad.one\n:: ad.one\n", "0.0.0.0 ad.one\n:: ad.one\n0.0.0.0 ad.one\n:: ad.one\n"] {
    rejected { _ = try Automatic.summary(tagged(malformed)) }
    rejected { _ = try Automatic(original:tagged(malformed),list:[]) }
}
for name in ["adserver-eu27.publisher.org","edge-video-ads-08.delivery.org","media.adunit-12.publisher.org","audio-ads7.publisher.org","adcdn9.example.co.uk","openrtb.bidder.net"] {
    try check(matcher.candidate(name) == name)
}
for name in ["ads.google.com","ads.microsoft.com","ads.apple.com","ads.co.uk","adcdn12345.example.net","ads.login.example.org","myadcdn.example.org"] {
    try check(matcher.candidate(name) == nil)
}
print("PASS fast status, corrupt fragments, ad labels and service exceptions,",count,"checks total")

let userFolder=manager.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
let policy=LocalPolicy(folder:userFolder)
defer {try? manager.removeItem(at:userFolder)}
let scoped="ads.slot.example.org"
try check(try policy.entries().isEmpty)
try policy.write([scoped:1000,"serve.example.org":0])
try check(try policy.entries(now:999)[scoped]==1000)
try check(try policy.entries(now:1000)==["serve.example.org":0])
try policy.write([:])
var restored = [Bool]()
let simulated: (String,Bool,Bool) throws -> Void = { host,automatic,restore in
    try check(host==scoped && automatic)
    restored.append(restore)
}
try policy.change(scoped, until:0,apply:simulated,automatic:true,manual:false)
try check(try policy.entries()==[scoped:0] && restored==[false])
rejected {
    try policy.change(scoped,until:nil,apply:{_,_,_ in throw Automatic.Failure("Canceled")},automatic:false,manual:false)
}
try check(try policy.entries()==[scoped:0])
try policy.change(scoped,until:nil,apply:simulated,automatic:false,manual:false)
try check(try policy.entries().isEmpty && restored == [false,true])
rejected {try policy.change(scoped,until:Int64.max,apply:simulated,automatic:true,manual:false)}
rejected {try policy.write(["ads.bad.org\nother.org":0])}
rejected {try policy.write(["blocked.zap.invalid":0])}
try policy.record(scoped)
try policy.record(scoped)
try check(try String(contentsOf:policy.desktop,encoding:.ascii)==scoped+"\n")
try policy.reconcileDesktop([])
try check(try Data(contentsOf:policy.desktop).isEmpty)
try BrowserBridge.install(in:userFolder,worker:URL(fileURLWithPath:"/usr/bin/true"))
for base in ["Mozilla","Google/Chrome","Microsoft Edge"] {
    let url=userFolder.appendingPathComponent(base+"/NativeMessagingHosts/com.zap.desktop.json")
    let manifest=try JSONSerialization.jsonObject(with:Data(contentsOf:url)) as! [String:Any]
    try check(manifest["path"] as? String == "/usr/bin/true")
    try check((manifest[base=="Mozilla" ? "allowed_extensions":"allowed_origins"] as? [String])?.first == (base=="Mozilla" ? "companion@zap.desktop":BrowserBridge.chrome))
    try manager.removeItem(at:url)
    try BrowserBridge.install(in:userFolder,worker:URL(fileURLWithPath:"/usr/bin/true"))
    try check(manager.fileExists(atPath:url.path))
}
print("PASS exact exceptions, rollback, timed expiry, desktop export and browser registration repair,", count,"checks total")
try policy.write([scoped:3000])
try policy.record(scoped)
try "ads.other.org\n".write(to:userFolder.appendingPathComponent("shared-hosts.txt"),atomically:true,encoding:.ascii)
let beforeExpiry=try SafariSnapshot(policy,now:2000)
let afterExpiry=try SafariSnapshot(policy,now:3000)
let export=userFolder.appendingPathComponent("safari-rules.json")
try check(beforeExpiry.allowed==[scoped:3000] && afterExpiry.allowed.isEmpty)
try check(afterExpiry.blocked==["ads.other.org",scoped])
try check(try beforeExpiry.publish(to:export))
try check(try !beforeExpiry.publish(to:export))
try check(try afterExpiry.publish(to:export))
try check(try JSONDecoder().decode(SafariSnapshot.self,from:Data(contentsOf:export))==afterExpiry)
print("PASS Safari exact snapshot and expiry,",count,"checks total")

// Only a verified automatic mapping may move to the playback lease.
// Simulate the privileged write entirely in memory.
let playerSource = Data("192.0.2.3 custom.example.org\n".utf8)
let subset = ["imasdk.googleapis.com", scoped]
func playbackDraft(_ names:[String]) throws -> Automatic {
    let draft = try Automatic(original:playerSource,list:names)
    if names.isEmpty {return draft}
    let tempURL = URL(fileURLWithPath:"/private/tmp/").appendingPathComponent(UUID().uuidString)
    defer {try? manager.removeItem(at:tempURL)}
    return try Automatic(original:draft.prepare(enable:true,stage:tempURL).expected,list:[])
}
let originalPack=try playbackDraft(subset)
try policy.write([:])
try check(try !policy.playbackEnabled())
rejected {
    try policy.changePlayback(true,current:originalPack) {_ in throw Automatic.Failure("Canceled")}
}
try check(try !policy.playbackEnabled())
try policy.changePlayback(true,current:originalPack) { next in
    try check(next.outside == playerSource && next.available == [scoped])
}
try check(try policy.playbackEnabled() && Data(contentsOf:policy.playbackFlag) == Data("1".utf8))
try check(try policy.entries().isEmpty)
let lease=userFolder.appendingPathComponent("playback-until.txt")
try Data("1800000000".utf8).write(to:lease)
let whileEnabled=try playbackDraft([scoped])
rejected {
    try policy.changePlayback(false,current:whileEnabled) {_ in throw Automatic.Failure("Canceled")}
}
try check(try policy.playbackEnabled())
try policy.changePlayback(false,current:whileEnabled) { next in
    try check(next.available == subset.sorted() && next.outside == playerSource)
}
try check(try !policy.playbackEnabled() && !manager.fileExists(atPath:lease.path))
let dnsOnly=try playbackDraft([])
for enable in [true,false] {
    try policy.changePlayback(enable,current:dnsOnly) {_ in fatalError("Unexpected hosts edit")}
    try check(try policy.playbackEnabled() == enable)
}
try policy.changePlayback(true,current:originalPack) {_ in }
try policy.write(["imasdk.googleapis.com":0])
try policy.changePlayback(false,current:whileEnabled) {_ in fatalError("Restored an exception")}
try check(try policy.entries()==["imasdk.googleapis.com":0])
print("PASS playback opt-in, exact restoration, cancellation, exceptions and DNS-only mode,",count,"checks total")
