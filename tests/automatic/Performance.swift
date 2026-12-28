import Foundation

// In-memory host rules and a private resolver process. Use the same input
// and worker binary for both builds when comparing the status/probe paths.
@main struct Timing {
    static func main() throws {
        let list = try String(contentsOfFile:"shared/maximum.txt",encoding:.ascii).split(separator:"\n").map(String.init)
        let body=Data(list.map{"0.0.0.0 \($0)\n:: \($0)\n"}.joined().utf8)
        let file=Data(("# Zap automatic v1 "+HostRules.digest(body)+"\n").utf8)+body+Data("# End Zap automatic v1\n127.0.0.1 localhost\n".utf8)
        func measure(_ name:String,_ runs:Int,_ work:()throws->Bool) rethrows {
            var ms=[Double]()
            for _ in 0..<runs {
                let t=DispatchTime.now().uptimeNanoseconds
                let correct=try work()
                precondition(correct)
                ms.append(Double(DispatchTime.now().uptimeNanoseconds-t)/1e6)
            }
            print(name,"median ms",ms.sorted()[runs/2])
        }
        try measure("Hosts status",7) {
            #if !LEGACY
            let result=try Automatic.summary(file)
            return result.count==list.count && result.manual==Set(HostRules.allowed)
            #else
            let names=try Automatic(original:file,list:[]).active
            return names.count==list.count && Set(HostRules.allowed).intersection(names)==Set(HostRules.allowed)
            #endif
        }
        try measure("Full review",5) {
            let r=try Automatic(original:file,list:list)
            return r.active==list && r.available==list
        }
        let p=Process(),input=Pipe(),output=Pipe()
        p.executableURL=URL(fileURLWithPath:CommandLine.arguments[1]).standardizedFileURL
        p.arguments=["-upstream","192.0.2.1","-port","0","-control"]
        p.standardInput=input;p.standardOutput=output
        try p.run()
        defer{ try? input.fileHandleForWriting.close();p.waitUntilExit() }
        let s=String(decoding:output.fileHandleForReading.availableData,as:UTF8.self)
        let port=Int(s.dropFirst(6).trimmingCharacters(in:.whitespacesAndNewlines))!
        measure("Local check",17) { DNSGuard.query("health.zap.invalid",at:port,expected:"127.0.0.42") }
    }
}
