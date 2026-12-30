import Foundation
import Darwin

// Only the content blocker receives a read-only capability for this single
// host snapshot. Never open URLs, other state files or links from the input.
enum SafariRules {
    struct Snapshot: Decodable {
        let blocked: [String]
        let allowed: [String:Int64]
    }
    static let relative = "/Library/Application Support/Zap/safari-rules.json"
    static func provider(_ data:Data) -> NSItemProvider {
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier:"public.json",visibility:.all) { callback in
            callback(data,nil)
            return nil
        }
        return provider
    }
    static func snapshot() -> Data? {
        guard let user = getpwuid(getuid()) else {return nil}
        let path = String(cString:user.pointee.pw_dir) + relative
        let fd = Darwin.open(path,O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else {return nil}
        let file = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        defer {try? file.close()}
        var info = stat()
        guard fstat(fd,&info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_uid == getuid(), info.st_size > 0, info.st_size <= 10*1024*1024,
              let bytes = try? file.read(upToCount:Int(info.st_size)), bytes.count == info.st_size
        else {return nil}
        return bytes
    }
    static func valid(_ host:String) -> Bool {
        let parts = host.utf8.split(separator:46,omittingEmptySubsequences:false)
        return host.utf8.count <= 253 && parts.count > 1 &&
        parts.last!.contains(where:{(97...122).contains($0)}) &&
        parts.allSatisfy { part in
            (1...63).contains(part.count) && part.first != 45 && part.last != 45 &&
            part.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        }
    }

    // Place learned blocks first so WebKit's bundled ignore-previous-rules
    // still protects playback. Explicit user exceptions always come last.
    // The pack is already valid JSON, so splice the array without decoding it.
    static func merged(base:Data, data:Data, now:Int64) -> Data? {
        guard base.first == 91, base.last == 93, base.count > 2,
              let policy = try? JSONDecoder().decode(Snapshot.self,from:data),
              policy.blocked.count <= 16384, policy.allowed.count <= 16384,
              policy.blocked.allSatisfy(valid),
              policy.allowed.allSatisfy({valid($0.key) && $0.value >= 0}) else {return nil}
        let allowed = Set(policy.allowed.compactMap{ name,expiry in expiry == 0 || expiry > now ? name : nil })
        let blocked = Set(policy.blocked).subtracting(allowed)
        guard !blocked.isEmpty || !allowed.isEmpty else {return nil}
        var output = Data(capacity:base.count + (blocked.count + allowed.count) * 400)
        output.append(91)
        func separator() { if output.count > 1 { output.append(44) } }
        func add(_ name:String,_ action:String) {
            // ASCII DNS labels validated above. Escape dots for JSON + regex.
            let escaped = name.replacingOccurrences(of:".",with:#"\\."#)
            let types = #""image","style-sheet","script","font","media","raw","svg-document","fetch","ping""#
            for (scheme,kinds) in [("https?",types),("wss?",#""websocket""#)] {
                separator()
                output.append(contentsOf:#"{"trigger":{"url-filter":"^\#(scheme)://\#(escaped)(:[0-9]+)?/","resource-type":[\#(kinds)]},"action":{"type":"\#(action)"}}"#.utf8)
            }
        }
        for name in blocked.sorted() {add(name,"block")}
        separator()
        output.append(base.dropFirst().dropLast())
        for name in allowed.sorted() {add(name,"ignore-previous-rules")}
        output.append(93)
        return output
    }
}
