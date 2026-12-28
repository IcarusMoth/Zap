import Foundation
import CryptoKit

/// User-confirmed, exact DNS overrides. The system file is the source of truth.
/// Never use a clicked link, query string or arbitrary hostname in an admin command.
enum HostRules {
    static let allowed = [
        "pagead2.googlesyndication.com", "googleads.g.doubleclick.net",
        "securepubads.g.doubleclick.net", "serve.adviverse.com",
        "ads.pubmatic.com", "ad.doubleclick.net", "ib.adnxs.com"
    ]
    private static let systemFile = URL(fileURLWithPath: "/private/etc/hosts")
    private static let marker = "# Zap exact-host v1 "
    private static let markerData = Data(marker.utf8)
    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    static func candidates(for hint: String?) -> [String] {
        guard let hint, hint.utf8.allSatisfy({ $0 < 128 }) else { return [] }
        let name = hint.hasSuffix(".") ? String(hint.dropLast()) : hint
        return allowed.filter { $0 == name.lowercased() }
    }

    static func active() throws -> [String] {
        try active(in: Data(contentsOf: systemFile))
    }

    static func set(_ host: String, blocked: Bool) throws {
        let old = try Data(contentsOf: systemFile)
        guard let script = try operation(host, blocked: blocked, original: old) else { return }
        try authorize(script)
        guard try active().contains(host) == blocked else {
            throw Failure("Zap couldn’t verify the saved change. Refresh the rules before trying again.")
        }
    }

    static func authorize(_ script: String) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        process.arguments = ["-e", appleScript(script)]
        process.currentDirectoryURL = URL(fileURLWithPath: "/")
        process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LC_ALL": "C"]
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        process.standardInput = FileHandle.nullDevice
        try process.run()
        let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            if output.contains("(-128)") {
                throw Failure("Administrator authorization was canceled.")
            }
            if output.contains("ZAP_CHANGED") {
                throw Failure("The hosts file changed during the operation. Review the current rules and try again.")
            }
            throw Failure("Zap couldn’t update the system hosts file. Check administrator access and refresh the rules.")
        }
    }

    // Use only fixed program text, positive line numbers, hex digests and an
    // allowlisted literal. No bytes from the original file are executed.
    static func appleScript(_ script: String) -> String {
        let escaped = script.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
            .replacingOccurrences(of: "\n", with: "\\n")
        return "do shell script \"\(escaped)\" with administrator privileges"
    }

    private static func entries(_ host: String) -> [Data] {
        ["0.0.0.0", "::"].map { Data("\($0) \(host) \(marker)\(host)".utf8) }
    }

    /// Return only adjacent, intact lines we own. If someone has edited one
    /// of them, do not guess which parts of their change to remove.
    private static func positions(in lines: [Data]) throws -> [String: Int] {
        var result: [String: Int] = [:]
        var i = 0
        while i < lines.count {
            guard lines[i].range(of: markerData) != nil else { i += 1; continue }
            guard let host = allowed.first(where: { lines[i] == entries($0)[0] }),
                  i + 2 < lines.count, lines[i + 1] == entries(host)[1], result[host] == nil else {
                throw Failure("A Zap rule in the hosts file was changed outside Zap. Review it before changing host rules.")
            }
            result[host] = i
            i += 2
        }
        return result
    }

    static func active(in original: Data) throws -> [String] {
        guard original.range(of: markerData) != nil else { return [] }
        let positions = try positions(in: original.split(separator: 10, omittingEmptySubsequences: false))
        return allowed.filter { positions[$0] != nil }
    }

    static func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    static func operation(_ requested: String, blocked: Bool, original: Data) throws -> String? {
        guard let host = allowed.first(where: { $0 == requested }) else {
            throw Failure("Choose an exact host from the supported ad services.")
        }
        let lines: [Data] = original.split(separator: 10, omittingEmptySubsequences: false)
        let existing = try positions(in: lines)[host]
        if (existing != nil) == blocked { return nil }
        let edit: String
        let expected: Data
        if let index = existing {
            var remaining = lines
            remaining.removeSubrange(index..<(index + 2))
            expected = Data(remaining.joined(separator: [10]))
            edit = #"/usr/bin/sed '\#(index + 1),\#(index + 2)d' hosts > "$tmp""#
        } else {
            let conflict = lines.contains { line in
                let fields = String(decoding: line.prefix(while: { $0 != 35 }), as: UTF8.self)
                    .split(whereSeparator: { $0.isWhitespace }).dropFirst()
                return fields.contains {
                    let name = $0.hasSuffix(".") ? $0.dropLast() : $0
                    return name.lowercased() == host
                }
            }
            guard !conflict else {
                throw Failure("This host already has an entry outside Zap. Its existing mapping was left unchanged.")
            }
            let pair = entries(host)
            expected = pair[0] + Data([10]) + pair[1] + Data([10]) + original
            edit = #"""
            /usr/bin/printf '%s\n' '\#(String(decoding: pair[0], as: UTF8.self))' '\#(String(decoding: pair[1], as: UTF8.self))' > "$tmp"
            /bin/cat hosts >> "$tmp"
            """#
        }

        return transaction(old: original, new: expected, edit: edit)
    }

    // The caller supplies only fixed shell code with validated literal values.
    static func transaction(old original: Data, new expected: Data, edit: String) -> String {
        // Work beside the target for an atomic rename. Preserve mode, owner,
        // group, ACLs and extended attributes. Refuse symlinks or hardlinks.
        // Recheck contents and file identity after any wait for authorization.
        return #"""
        set -eu
        export LC_ALL=C
        umask 077
        cd /private/etc
        /usr/bin/shlock -p "$$" -f .zap-hosts-v1.lock
        tmp=
        cleanup() {
            if [ -n "$tmp" ]; then /bin/rm -f "$tmp"; fi
            /bin/rm -f .zap-hosts-v1.lock
        }
        trap cleanup EXIT
        trap 'exit 1' HUP INT TERM
        metadata() { /usr/bin/stat -f '%d:%i:%p:%u:%g:%c:%m' hosts; }
        changed() { echo ZAP_CHANGED >&2; exit 1; }
        check() {
            [ ! -L hosts ] && [ -f hosts ] && [ "$(/usr/bin/stat -f '%l:%u' hosts)" = '1:0' ] || changed
            actual=$(/usr/bin/openssl dgst -sha256 -r < hosts)
            [ "${actual%% *}" = '\#(digest(original))' ] || changed
        }
        check
        stamp=$(metadata)
        tmp=$(/usr/bin/mktemp .zap-hosts-v1.XXXXXXXX)
        /bin/cp -p hosts "$tmp"
        \#(edit)
        actual=$(/usr/bin/openssl dgst -sha256 -r < "$tmp")
        [ "${actual%% *}" = '\#(digest(expected))' ] || changed
        [ "$(/usr/bin/stat -f '%p:%u:%g' "$tmp")" = "$(/usr/bin/stat -f '%p:%u:%g' hosts)" ] || changed
        check
        [ "$(metadata)" = "$stamp" ] || changed
        /bin/mv -f "$tmp" hosts
        tmp=
        """#
    }
}
