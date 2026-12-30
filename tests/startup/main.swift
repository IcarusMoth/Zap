import Foundation
import Security

guard let hash = RouteSetup.hash else {fatalError("Missing code digest")}
precondition(hash.count == 40 && RouteSetup.client == hash)
let release = RoutePolicy.releaseClient
let rule = RoutePolicy.requirement(release)!
var releaseReq: SecRequirement?
precondition(SecRequirementCreateWithString(rule as CFString, [], &releaseReq) == errSecSuccess)
var localCode: SecCode?
precondition(SecCodeCopySelf([], &localCode) == errSecSuccess)
precondition(SecCodeCheckValidity(localCode!, [], releaseReq!) != errSecSuccess)
for bad in ["cert-v1-" + hash, "cert-v2-" + RoutePolicy.releaseSigner, release + "x",release + "\n"] {
    precondition(RoutePolicy.requirement(bad) == nil)
}
print("PASS local builds stay pinned to one hash and cannot satisfy the release identity")
for bad in ["detached", "a","xxxx",String(repeating:"1",count:41),String(repeating:"0",count:39)+"$"] {
    precondition(RoutePolicy.requirement(bad)==nil)
}
var req: SecRequirement?
precondition(SecRequirementCreateWithString(RoutePolicy.requirement(hash)! as CFString,[],&req) == 0)
let token = UUID().uuidString
precondition(RoutePolicy.key(token)=="State:/Network/Service/ZapLive-"+token+"/DNS")
for bad in ["",token+"\n","/private/tmp",token+"/DNS"] {precondition(RoutePolicy.key(bad)==nil)}
for bad in [-1,0,53,80,1023,65536,Int.max] {precondition(RoutePolicy.resolver(bad)==nil)}
let info=RoutePolicy.resolver(52347)!
precondition(info["ServerAddresses"] as? [String] == ["127.0.0.1"])
precondition(info["ServerPort"] as? Int == 52347)
let fm=FileManager.default
let base=fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try fm.createDirectory(at:base,withIntermediateDirectories:false)
defer {try? fm.removeItem(at:base)}
let stage=URL(fileURLWithPath:"/private/tmp/"+UUID().uuidString)
let payload=try Data(contentsOf:URL(fileURLWithPath:".build/combined/Zap.app/Contents/MacOS/ZapRoute"))
try payload.write(to:stage,options:.withoutOverwriting)
defer {try? fm.removeItem(at:stage)}
let stable = try RouteSetup.installer(uid:getuid(),client:release,stage:stage,digest:HostRules.digest(payload),bytes:payload.count)
precondition(stable.contains("<string>" + release + "</string>"))
precondition(stable.contains("and certificate leaf = H\"" + RoutePolicy.releaseSigner + "\""))
let script=try RouteSetup.installer(uid:getuid(),client:hash,stage:stage,digest:HostRules.digest(payload),bytes:payload.count)
precondition(!HostRules.appleScript(script).contains("\n"))
precondition((try? RouteSetup.installer(uid:getuid(),client:hash,stage:base,digest:HostRules.digest(payload),bytes:1))==nil)
let tools=base.appendingPathComponent("PrivilegedHelperTools")
let daemons=base.appendingPathComponent("LaunchDaemons")
for folder in [tools,daemons] { try fm.createDirectory(at:folder,withIntermediateDirectories:false) }
let local=script.replacingOccurrences(of:"/Library/",with:base.path+"/")
    .replacingOccurrences(of:"/bin/launchctl",with:"/usr/bin/true")
    .replacingOccurrences(of:"/usr/sbin/chown root:wheel",with:"/usr/bin/true")
    .replacingOccurrences(of:" = 0 || exit 1",with:" = \(getuid()) || exit 1")
precondition(!local.contains("/Library/") && !local.contains("launchctl") && !local.contains("chown"))
func run(_ text:String,_ expected:Bool) throws {
    let process=Process()
    process.executableURL=URL(fileURLWithPath:"/bin/sh")
    process.arguments=["-c",text]
    try process.run()
    process.waitUntilExit()
    precondition((process.terminationStatus==0)==expected)
}
try run(local,true)
try run(local,true)
let installed=try Data(contentsOf:tools.appendingPathComponent(RoutePolicy.service))
precondition(installed==payload)
let plist=try Data(contentsOf:daemons.appendingPathComponent(RoutePolicy.service+".plist"))
let config=try PropertyListSerialization.propertyList(from:plist,format:nil) as! [String:Any]
precondition(config["Label"] as? String == RoutePolicy.service)
precondition(config["ProgramArguments"] as? [String] == [tools.appendingPathComponent(RoutePolicy.service).path,String(getuid()),hash])
try run(local.replacingOccurrences(of:"/usr/bin/true bootstrap",with:"/usr/bin/false bootstrap"),false)
var bad=payload
bad[0] ^= 1
try bad.write(to:stage)
try run(local,false)
let end=try Data(contentsOf:tools.appendingPathComponent(RoutePolicy.service))
precondition(end==payload)
print("PASS signed setup, fixed loopback, client binding, integrity rejection, refresh and rollback on temporary files")
