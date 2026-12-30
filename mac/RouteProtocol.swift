import Foundation

// One XPC connection owns one temporary loopback resolver. Neither executable
// paths, filesystem operations, upstream addresses nor shell commands are IPC.
@objc(ZapRouteProtocol)
protocol ZapRouteProtocol {
    func activate(_ port: Int, nonce: String, reply: @escaping (Bool) -> Void)
}
enum RoutePolicy {
    static let service = "personal.zap.routing"
    static let clientID = "personal.zap.desktop"
    static let daemonPath = "/Library/LaunchDaemons/" + service + ".plist"
    static let toolPath = "/Library/PrivilegedHelperTools/" + service
    // Apple code requirements identify an exact leaf by its certificate
    // fingerprint. The root-owned enrollment also pins the helper protocol.
    // Bump the prefix if an update requires replacing the privileged helper.
    static let releaseSigner = "c8d1b337d19c77e72d93f36b205a1b95a4b9c575"
    static let releaseClient = "cert-v1-" + releaseSigner
    static func requirement(_ digest: String) -> String? {
        if digest == releaseClient {
            return "identifier \"" + clientID + "\" and certificate leaf = H\"" + releaseSigner + "\""
        }
        // Development builds may enroll only their exact code hash.
        guard digest.utf8.count == 40,
              digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {return nil}
        return "identifier \""+clientID+"\" and cdhash H\""+digest+"\""
    }
    static func key(_ nonce:String) -> String? {
        guard let uuid = UUID(uuidString:nonce), uuid.uuidString == nonce else {return nil}
        return "State:/Network/Service/ZapLive-"+nonce+"/DNS"
    }
    static func resolver(_ port:Int) -> [String:Any]? {
        guard (1024...65535).contains(port) else {return nil}
        return ["ServerAddresses":["127.0.0.1"],"ServerPort":port,"SearchOrder":1,
            "SupplementalMatchDomains":[""],"SupplementalMatchDomainsNoSearch":1]
    }
}
