import Foundation
import Security

// Both peers run in this test executable. No Mach service is registered and
// the only operation is an echo over an anonymous endpoint.
@objc private protocol Echo {
    func ping(_ value: String, reply: @escaping (String) -> Void)
}

private final class Probe: NSObject, NSXPCListenerDelegate, Echo {
    let completed = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var accepted = false
    private var reply: String?
    private var failure: NSError?

    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection peer: NSXPCConnection) -> Bool {
        lock.lock()
        accepted = true
        lock.unlock()
        peer.exportedInterface = NSXPCInterface(with: Echo.self)
        peer.exportedObject = self
        peer.resume()
        return true
    }

    func ping(_ value: String, reply: @escaping (String) -> Void) { reply(value) }

    func run(requirement: String?, allow: Bool) -> Bool {
        let listener = NSXPCListener.anonymous()
        if let requirement { listener.setConnectionCodeSigningRequirement(requirement) }
        listener.delegate = self
        listener.resume()
        let client = NSXPCConnection(listenerEndpoint: listener.endpoint)
        defer { client.invalidate(); listener.invalidate() }
        client.remoteObjectInterface = NSXPCInterface(with: Echo.self)
        client.resume()
        let proxy = client.remoteObjectProxyWithErrorHandler { error in
            self.lock.lock()
            self.failure = error as NSError
            self.lock.unlock()
            self.completed.signal()
        }
        guard let echo = proxy as? Echo else { return false }
        let nonce = UUID().uuidString
        echo.ping(nonce) { value in
            self.lock.lock()
            self.reply = value
            self.lock.unlock()
            self.completed.signal()
        }
        guard completed.wait(timeout: .now() + 5) == .success else {
            print("XPC timeout")
            return false
        }
        lock.lock()
        defer { lock.unlock() }
        if allow {
            if let failure { print("XPC failure", failure.domain, failure.code, "delegate called", accepted) }
            return accepted && reply == nonce && failure == nil
        }
        // Rejection occurs before the listener delegate. A timeout, protocol
        // error or post-accept disconnect must not pass the negative case.
        guard !accepted, reply == nil, let failure else { return false }
        return failure.domain == NSCocoaErrorDomain &&
            [NSXPCConnectionInterrupted, NSXPCConnectionInvalid].contains(failure.code)
    }
}

let arguments = CommandLine.arguments
var requirement: SecRequirement?
guard arguments.count == 3, ["allow", "deny"].contains(arguments[2]),
      SecRequirementCreateWithString(arguments[1] as CFString, [], &requirement) == errSecSuccess else {
    print("Expected a valid code requirement followed by allow or deny.")
    exit(64)
}
guard Probe().run(requirement:nil, allow:true) else {
    print("FAIL anonymous XPC control")
    exit(1)
}
guard Probe().run(requirement:arguments[1], allow:arguments[2] == "allow") else {
    print("FAIL XPC expected", arguments[2])
    exit(1)
}
print("PASS XPC", arguments[2])
