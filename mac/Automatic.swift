import Foundation

/// Only exact, validated advertising names are mapped. Never persist queries,
/// request URLs, application identities, browsing history or an edited hosts copy.
struct Automatic {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    private static let file = URL(fileURLWithPath: "/private/etc/hosts")
    private static let start = "# Zap automatic v1 "
    private static let end = "# End Zap automatic v1"
    private static let badSection = Failure("Zap’s automatic section was edited. No changes were made. Review the marked lines in /etc/hosts.")
    private static let badList = Failure("The bundled list is missing or invalid. Reinstall Zap Protection to update it.")
    static let sample = ["overwolf-d.openx.net", "ads.pubmatic.com", "s.nitropay.com", "securepubads.g.doubleclick.net"]

    static func valid(_ name: String) -> Bool {
        guard name.utf8.count <= 253 else {return false}
        var length = 0, labels = 0
        var dash = false, letter = false
        for byte in name.utf8 {
            if byte == 46 {
                guard length > 0, !dash else {return false}
                labels += 1
                length = 0
                letter = false
                continue
            }
            dash = byte == 45
            if (97...122).contains(byte) {letter = true}
            else if !(48...57).contains(byte) && !(dash && length > 0) {return false}
            length += 1
            if length > 63 {return false}
        }
        return labels > 0 && !dash && length > 1 && letter
    }

    static func parseList(_ bytes: Data, digest: String) throws -> [String] {
        guard bytes.count <= 4_000_000, bytes.last == 10, !bytes.contains(13),
              HostRules.digest(bytes) == digest, let text = String(data: bytes, encoding: .ascii) else { throw badList }
        let list = text.dropLast().split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        guard (1...100_000).contains(list.count), Set(list).count == list.count,
              list.allSatisfy(valid) else { throw badList }
        return list.sorted()
    }

    static func bundled(in bundle: Bundle = .main, standard: Bool = false, maximum: Bool = false, suffixes: Bool = false) throws -> [String] {
        guard let url = bundle.url(forResource: suffixes ? "suffixes" : maximum ? "maximum" : standard ? "automatic" : "expanded", withExtension: "txt"),
              let digest = bundle.object(forInfoDictionaryKey: suffixes ? "ZapSuffixSHA256" : maximum ? "ZapMaximumSHA256" : standard ? "ZapStandardSHA256" : "ZapFilterSHA256") as? String else { throw badList }
        return try parseList(Data(contentsOf: url), digest: digest)
    }

    // ZapDNS verifies the signed update before returning its version and hashes.
    // Keep just that metadata. Check the bytes again when the user requests a list.
    struct Update: Equatable {
        let version: Int64
        let folder: URL
        let hashes: [String]

        enum List: Int, CaseIterable {
            case automatic, expanded, maximum, suffixes
            var filename: String {
                ["automatic.txt", "expanded.txt", "maximum.txt", "suffixes.txt"][rawValue]
            }
        }

        func hosts(_ list: List) throws -> [String] {
            guard hashes.count == List.allCases.count else { throw badList }
            let dir = folder.appendingPathComponent("filters-\(version)", isDirectory:true)
            let bytes = try Automatic.updateBytes(dir.appendingPathComponent(list.filename), limit:4_000_000)
            return try Automatic.parseList(bytes, digest:hashes[list.rawValue])
        }
    }

    static func updateBytes(_ file: URL, limit: Int) throws -> Data {
        guard file.isFileURL, file.resolvingSymlinksInPath().path == file.path else {throw badList}
        let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else {throw badList}
        let handle = FileHandle(fileDescriptor:fd, closeOnDealloc:true)
        defer {try? handle.close()}
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(),
              info.st_nlink == 1, info.st_size > 0, info.st_size <= limit,
              let bytes = try handle.read(upToCount:Int(info.st_size) + 1), bytes.count == info.st_size
        else {throw badList}
        return bytes
    }

    private static func section(_ names: [String]) -> Data {
        guard !names.isEmpty else { return Data() }
        let body = Data(names.map { "0.0.0.0 \($0)\n:: \($0)\n" }.joined().utf8)
        return Data((start + HostRules.digest(body) + "\n").utf8) + body + Data((end + "\n").utf8)
    }

    let active: [String]
    let available: [String]
    let skipped: Int
    let conflicts: Set<String>
    let original: Data
    let outside: Data
    private let removed: ClosedRange<Int>?

    struct Summary {
        var count = 0
        var manual = Set<String>()
    }
    // Validate the original bytes once. Status checks retain only the count
    // and overlap with the handful of hosts in the manual rules panel.
    private static func inspect(_ original: Data, collect: Bool) throws ->
            (summary: Summary, names: [String], range: Range<Int>?) {
        guard original.count < 16_777_216 else { throw Failure("The hosts file is too large to edit safely.") }
        let marker = Data("Zap automatic".utf8)
        guard let first = original.range(of:marker) else { return (Summary(), [], nil) }
        let header = first.lowerBound - 2
        let bodyStart = header + start.utf8.count + 65
        guard header >= original.startIndex, bodyStart < original.endIndex,
              header == original.startIndex || original[header-1] == 10,
              let second = original.range(of:marker, in:first.upperBound..<original.endIndex),
              original.range(of:marker, in:second.upperBound..<original.endIndex) == nil
        else {throw badSection}
        let footer = second.lowerBound - 6
        let finish = footer + end.utf8.count + 1
        guard footer > bodyStart, finish <= original.endIndex,
              original[footer..<finish].elementsEqual((end + "\n").utf8) else {throw badSection}
        let body = original[bodyStart..<footer]
        guard original[header..<bodyStart].elementsEqual((start + HostRules.digest(body) + "\n").utf8)
        else {throw badSection}

        var summary = Summary(), names = [String]()
        let manual = Set(HostRules.allowed)
        try body.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to:UInt8.self)
            var offset = 0
            var previous = ""
            while offset < bytes.count {
                let begin = offset + 8
                guard summary.count < 100_000, begin < bytes.count,
                      bytes[offset..<begin].elementsEqual("0.0.0.0 ".utf8),
                      let nl = bytes[begin...].prefix(254).firstIndex(of:10) else {throw badSection}
                let host = bytes[begin..<nl]
                let name = String(decoding:host, as:UTF8.self)
                let ipv6End = nl + 4 + host.count
                guard valid(name), name > previous, ipv6End < bytes.count,
                      bytes[(nl+1)..<(nl+4)].elementsEqual(":: ".utf8),
                      bytes[(nl+4)..<ipv6End].elementsEqual(host), bytes[ipv6End] == 10
                else {throw badSection}
                if collect {names.append(name)}
                if manual.contains(name) {summary.manual.insert(name)}
                summary.count += 1
                previous = name
                offset = ipv6End + 1
            }
        }
        return (summary,names,header..<finish)
    }

    static func summary(_ original: Data) throws -> Summary {
        try inspect(original,collect:false).summary
    }
    static func summary() throws -> Summary {
        try summary(Data(contentsOf:file))
    }

    init(original: Data, list: [String]) throws {
        guard list.count <= 100_000, Set(list).count == list.count, list.allSatisfy(Self.valid) else { throw Self.badList }
        self.original = original
        let section = try Self.inspect(original,collect:true)
        active = section.names
        if let range = section.range {
            let prefix = original[..<range.lowerBound]
            let startLine = 1 + prefix.reduce(0) { $0 + ($1 == 10 ? 1 : 0) }
            removed = startLine...(startLine + active.count * 2 + 1)
            outside = Data(prefix) + original[range.upperBound...]
        } else {
            removed = nil
            outside = original
        }
        let lines = outside.split(separator:10)
        var existing = Set<String>()
        for line in lines {
            let fields = String(decoding: line.prefix(while: { $0 != 35 }), as: UTF8.self)
                .split(whereSeparator: { $0.isWhitespace }).dropFirst()
            for field in fields {
                existing.insert((field.hasSuffix(".") ? field.dropLast() : field).lowercased())
            }
        }
        conflicts = existing.intersection(list)
        skipped = conflicts.count
        available = list.filter { !existing.contains($0) }.sorted()
    }

    static func read(list: [String]) throws -> Automatic {
        try Automatic(original: Data(contentsOf: file), list: list)
    }

    struct Change {
        let expected: Data
        let script: String
    }

    // Stage only a DNS data fragment in a private file. The elevated operation
    // never runs a user-writable script or reads shell syntax from that file.
    // Check the exact expected output digest before swapping the system file.
    func prepare(enable: Bool, stage: URL) throws -> Change {
        guard stage.isFileURL,
              let uuid = UUID(uuidString: stage.lastPathComponent),
              stage.lastPathComponent == uuid.uuidString, stage.path == "/private/tmp/" + uuid.uuidString
              else { throw Self.badList }
        guard !enable || !available.isEmpty else { throw Failure("No new hosts to block.") }
        let payload = enable ? Self.section(available) : Data()
        let expected = payload + outside
        guard expected != original else { throw Failure("This selection is already applied.") }
        var edit = ""
        if enable {
            let descriptor = open(stage.path, O_EXCL | O_CREAT | O_NOFOLLOW | O_WRONLY, 0o600)
            guard descriptor >= 0 else {
                throw Failure("Could not prepare the domain list.")
            }
            let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
            defer { try? handle.close() }
            try handle.write(contentsOf: payload)
            edit = #"""
            fragment='\#(stage.path)'
            [ -f "$fragment" ] && [ ! -L "$fragment" ] || changed
            [ "$(/usr/bin/stat -f '%l:%u:%z' "$fragment")" = '1:\#(getuid()):\#(payload.count)' ] || changed
            /bin/dd if="$fragment" bs=\#(payload.count) count=1 > "$tmp" 2>/dev/null

            """#
        } else {
            edit = ": > \"$tmp\"\n"
        }
        if let removed {
            edit += #"/usr/bin/sed '\#(removed.lowerBound),\#(removed.upperBound)d' hosts >> "$tmp""#
        } else {
            edit += #"/bin/cat hosts >> "$tmp""#
        }
        return Change(expected: expected, script: HostRules.transaction(old: original, new: expected, edit: edit))
    }

    func apply(enable: Bool) throws {
        let stage = URL(fileURLWithPath: "/private/tmp/").appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: stage) }
        let plan = try prepare(enable: enable, stage: stage)
        guard try Data(contentsOf: Self.file) == original else { throw Failure("The hosts file changed. Refresh and review again.") }
        try HostRules.authorize(plan.script)
        guard try Data(contentsOf: Self.file) == plan.expected else {
            throw Failure("The hosts file changed unexpectedly. Check protection status.")
        }
    }
}
