import Foundation
import SystemConfiguration

// Launched on demand by launchd. This process publishes a temporary dynamic
// store value only for the signed Zap client and foreground user enrolled at setup.
// The worker that parses DNS packets never runs in this process.
private final class Lease: NSObject, ZapRouteProtocol {
    private let lock = NSLock()
    private var closed = false
    private var store: SCDynamicStore?
    private var key: String?
    private let uid: uid_t
    init(uid:uid_t) { self.uid = uid }
    private func current() -> Bool {
        var user: uid_t = 0
        return SCDynamicStoreCopyConsoleUser(nil,&user,nil) != nil && user == uid
    }
    func activate(_ port:Int, nonce:String, reply:@escaping (Bool) -> Void) {
        lock.lock()
        defer {lock.unlock()}
        guard !closed, store == nil, current(), let name = RoutePolicy.key(nonce),
            let settings = RoutePolicy.resolver(port),
            let session = SCDynamicStoreCreate(nil,"Zap Live DNS" as CFString,nil,nil),
            let keys = SCDynamicStoreCopyKeyList(session,"State:/Network/Service/ZapLive-.*/DNS" as CFString) as? [String],
            keys.isEmpty, SCDynamicStoreAddTemporaryValue(session,name as CFString,settings as CFDictionary) else {
            reply(false); return
        }
        store = session
        key = name
        reply(true)
        checkOwner()
    }
    private func checkOwner() {
        DispatchQueue.global(qos:.utility).asyncAfter(deadline:.now()+3) { [weak self] in
            guard let self else {return}
            self.lock.lock()
            defer {self.lock.unlock()}
            guard !self.closed else {return}
            if self.current() { self.checkOwner() }
            else { self.releaseLocked() }
        }
    }
    private func releaseLocked() {
        closed = true
        // Dropping the store releases only temporary values still owned by us.
        store = nil
        key = nil
    }
    func releaseRoute() {
        lock.lock()
        releaseLocked()
        lock.unlock()
    }
}

private final class Gate: NSObject, NSXPCListenerDelegate {
    let uid:uid_t
    init(uid:uid_t) { self.uid = uid }
    func listener(_ listener:NSXPCListener, shouldAcceptNewConnection connection:NSXPCConnection) -> Bool {
        guard connection.effectiveUserIdentifier == uid else {return false}
        let lease = Lease(uid:uid)
        connection.exportedInterface = NSXPCInterface(with:ZapRouteProtocol.self)
        connection.exportedObject = lease
        connection.interruptionHandler = { lease.releaseRoute() }
        connection.invalidationHandler = { lease.releaseRoute() }
        connection.resume()
        return true
    }
}

guard geteuid() == 0, CommandLine.arguments.count == 3,
    let uid = uid_t(CommandLine.arguments[1]), uid >= 501,
    let requirement = RoutePolicy.requirement(CommandLine.arguments[2]) else { exit(64) }
private let gate = Gate(uid:uid)
private let listener = NSXPCListener(machServiceName:RoutePolicy.service)
listener.setConnectionCodeSigningRequirement(requirement)
listener.delegate = gate
listener.resume()
dispatchMain()
