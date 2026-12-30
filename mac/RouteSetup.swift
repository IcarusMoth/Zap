import Foundation
import Security

enum RouteSetup {
    struct Failure: LocalizedError {
        let errorDescription:String?
        init(_ text:String) {errorDescription = text}
    }
    static var supported: Bool {Bundle.main.bundleIdentifier == RoutePolicy.clientID}
    static var hash: String? {
        var running: SecCode?
        var info: CFDictionary?
        var code: SecStaticCode?
        guard SecCodeCopySelf([], &running) == errSecSuccess, let running,
              SecCodeCopyStaticCode(running, [], &code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code, [], &info) == errSecSuccess,
              let digest = (info as? [String:Any])?[kSecCodeInfoUnique as String] as? Data else {return nil}
        let value = digest.map {String(format:"%02x",$0)}.joined()
        return RoutePolicy.requirement(value) == nil ? nil : value
    }
    // Check the actual running process, never a path or caller-provided
    // certificate. A release can reuse the enrollment across both CPU slices.
    static let client: String? = {
        var code: SecCode?
        var requirement: SecRequirement?
        guard let rule = RoutePolicy.requirement(RoutePolicy.releaseClient),
              SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
              let requirement, SecCodeCopySelf([], &code) == errSecSuccess, let code else {return nil}
        if SecCodeCheckValidity(code, [], requirement) == errSecSuccess {return RoutePolicy.releaseClient}
        return hash
    }()
    static func protectedFile(_ path: String) -> Bool {
        var info = stat()
        return lstat(path, &info) == 0 && info.st_mode & S_IFMT == S_IFREG &&
            info.st_nlink == 1 && info.st_uid == 0 && info.st_mode & 0o022 == 0
    }
    static var enrolled: Bool {
        guard supported, let client, protectedFile(RoutePolicy.daemonPath), protectedFile(RoutePolicy.toolPath),
              let info = try? Data(contentsOf:URL(fileURLWithPath:RoutePolicy.daemonPath)),
              let dict = try? PropertyListSerialization.propertyList(from:info,format:nil) as? [String:Any],
              dict["Label"] as? String == RoutePolicy.service,
              dict["ProgramArguments"] as? [String] == [RoutePolicy.toolPath,String(getuid()),client] else {return false}
        return FileManager.default.isExecutableFile(atPath:RoutePolicy.toolPath)
    }
    static var present: Bool {FileManager.default.fileExists(atPath:RoutePolicy.daemonPath)}
    private static func common(uid:uid_t) -> String {
        return #"""
        set -eu
        umask 077
        export PATH=/usr/bin:/bin:/usr/sbin:/sbin
        daemon=\#(RoutePolicy.daemonPath)
        tool=\#(RoutePolicy.toolPath)
        service=\#(RoutePolicy.service)
        for dir in /Library/LaunchDaemons /Library/PrivilegedHelperTools; do
            test -d "$dir" && test ! -L "$dir" && test "$(/usr/bin/stat -f %u "$dir")" = 0 || exit 1
        done
        for file in "$tool" "$daemon"; do
            test ! -L "$file" || exit 1
            if test -e "$file"; then test -f "$file" && test "$(/usr/bin/stat -f %u "$file")" = 0 || exit 1; fi
        done
        if test -f "$daemon"; then
            test "$(/usr/bin/plutil -extract Label raw "$daemon")" = "$service"
            test "$(/usr/bin/plutil -extract ProgramArguments.0 raw "$daemon")" = "$tool"
            test "$(/usr/bin/plutil -extract ProgramArguments.1 raw "$daemon")" = "\#(uid)"
        else
            test ! -e "$tool"
        fi

        """#
    }
    static func installer(uid:uid_t, client:String, stage:URL, digest:String, bytes:Int) throws -> String {
        guard uid>=501, RoutePolicy.requirement(client) != nil,
              let uuid=UUID(uuidString:stage.lastPathComponent), stage.path=="/private/tmp/"+uuid.uuidString,
              digest.count==64, digest.utf8.allSatisfy({(48...57).contains($0)||(97...102).contains($0)}),
              (1...2_000_000).contains(bytes) else {throw Failure("Invalid DNS setup data.")}
        let signer = client == RoutePolicy.releaseClient ?
            " and certificate leaf = H\"" + RoutePolicy.releaseSigner + "\"" : ""
        return common(uid:uid) + #"""
        src=\#(stage.path)
        test -f "$src" && test ! -L "$src" && test "$(/usr/bin/stat -f '%l:%u:%z' "$src")" = '1:\#(uid):\#(bytes)' || exit 1
        work=$(/usr/bin/mktemp -d /Library/PrivilegedHelperTools/.zap-setup.XXXXXXXX)
        cleanup() { /bin/rm -f "$work/plist" "$work/route" "$work/oldplist" "$work/oldtool"; /bin/rmdir "$work"; }
        trap cleanup EXIT
        /bin/dd if="$src" of="$work/route" bs=\#(bytes) count=1 2>/dev/null
        actual=$(/usr/bin/openssl dgst -sha256 -r < "$work/route")
        test "${actual%% *}" = '\#(digest)'
        /usr/bin/codesign --verify --strict -R='identifier "personal.zap.routing"\#(signer)' "$work/route"
        /bin/cat > "$work/plist" <<'ZAPPLIST'
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict>
          <key>Label</key><string>personal.zap.routing</string>
          <key>AssociatedBundleIdentifiers</key><array><string>personal.zap.desktop</string></array>
          <key>ProgramArguments</key><array>
            <string>/Library/PrivilegedHelperTools/personal.zap.routing</string>
            <string>\#(uid)</string><string>\#(client)</string>
          </array>
          <key>MachServices</key><dict><key>personal.zap.routing</key><true/></dict>
          <key>ProcessType</key><string>Background</string>
        </dict></plist>
        ZAPPLIST
        /usr/bin/plutil -lint "$work/plist" >/dev/null
        /usr/sbin/chown root:wheel "$work/route" "$work/plist"
        /bin/chmod 755 "$work/route"
        /bin/chmod 644 "$work/plist"
        if test -f "$daemon"; then
            /bin/cp -p "$daemon" "$work/oldplist"
            /bin/cp -p "$tool" "$work/oldtool"
            /bin/launchctl bootout "system/$service" >/dev/null 2>&1 || :
        fi
        if ! ( /bin/mv -f "$work/route" "$tool" && /bin/mv -f "$work/plist" "$daemon" && /bin/launchctl bootstrap system "$daemon" ); then
            if test -f "$work/oldplist"; then
                /bin/mv -f "$work/oldtool" "$tool"
                /bin/mv -f "$work/oldplist" "$daemon"
                /bin/launchctl bootstrap system "$daemon" || :
            else
                /bin/rm -f "$daemon" "$tool"
            fi
            exit 1
        fi
        """#
    }
    static func install() throws {
        guard supported, let client, let u = Bundle.main.url(forAuxiliaryExecutable:"ZapRoute") else {
            throw Failure("This build does not include the DNS startup helper.")
        }
        let data = try Data(contentsOf:u)
        let file = URL(fileURLWithPath:"/private/tmp").appendingPathComponent(UUID().uuidString)
        let fd = open(file.path,O_EXCL|O_CREAT|O_WRONLY|O_NOFOLLOW,0o600)
        guard fd>=0 else {throw Failure("Couldn’t prepare the DNS helper.")}
        defer {try? FileManager.default.removeItem(at:file)}
        let out = FileHandle(fileDescriptor:fd,closeOnDealloc:true)
        try out.write(contentsOf:data)
        try out.close()
        let script=try installer(uid:getuid(),client:client,stage:file,digest:HostRules.digest(data),bytes:data.count)
        try authorize(script)
        guard enrolled else {throw Failure("Couldn’t verify automatic DNS setup.")}
    }
    static func remove() throws {
        guard supported, present else {return}
        try authorize(common(uid:getuid()) + #"""
        test -f "$daemon"
        /bin/launchctl bootout "system/$service" >/dev/null 2>&1 || :
        /bin/rm -f "$daemon" "$tool"
        """#)
    }
    private static func authorize(_ script: String) throws {
        do {try HostRules.authorize(script)}
        catch {
            if error.localizedDescription.contains("canceled") {throw Failure("Administrator approval canceled.")}
            throw Failure("Couldn’t configure the DNS helper. Check administrator access and Login Items.")
        }
    }
}
