import Foundation

enum CoverTint: String, Codable, CaseIterable {
    case ink, slate, light
    var label: String { rawValue.capitalized }
}

/// Values are in Quartz logical desktop coordinates, whose origin is at the
/// top left of the main display. Store offsets from the nearest window edges.
struct Placement: Codable, Equatable {
    let right: Bool
    let bottom: Bool
    let offset: CGPoint
    let size: CGSize
    let reference: CGSize

    init?(area: CGRect, window: CGRect) {
        let box = area.standardized.intersection(window)
        guard !box.isNull, !box.isInfinite, box.width >= 8, box.height >= 8,
              window.width >= 48, window.height >= 48,
              box.width * box.height <= window.width * window.height * 0.70 else { return nil }
        right = box.midX > window.midX
        bottom = box.midY > window.midY
        size = box.size
        reference = window.size
        offset = CGPoint(x: right ? window.maxX - box.maxX : box.minX - window.minX,
                         y: bottom ? window.maxY - box.maxY : box.minY - window.minY)
    }

    func rect(in window: CGRect) -> CGRect? {
        guard size.width >= 8, size.height >= 8, offset.x >= 0, offset.y >= 0,
              window.width >= 48, window.height >= 48, !window.isInfinite,
              size.width * size.height <= window.width * window.height * 0.70 else { return nil }
        let box = CGRect(x: right ? window.maxX - offset.x - size.width : window.minX + offset.x,
                         y: bottom ? window.maxY - offset.y - size.height : window.minY + offset.y,
                         width: size.width, height: size.height)
        return window.contains(box) ? box : nil
    }

    // A large resize often replaces the layout. Hide rather than cover the
    // wrong region, including when the anchor would cross the midpoint.
    func safeRect(in window: CGRect) -> CGRect? {
        guard window.width * 3 >= reference.width * 2, window.width * 2 <= reference.width * 3,
              window.height * 3 >= reference.height * 2, window.height * 2 <= reference.height * 3,
              let box = rect(in: window),
              (box.midX > window.midX) == right, (box.midY > window.midY) == bottom else { return nil }
        return box
    }

    var edge: String { (bottom ? "Bottom" : "Top") + (right ? " right" : " left") }
}

enum CoverScope: String, Codable { case session, matching }

struct CoverRule: Identifiable, Codable, Equatable {
    var id = UUID()
    let bundle: String
    let version: String
    let app: String
    let placement: Placement
    var tint: CoverTint
    var enabled = true
    // nil preserves existing single-window covers.
    var scope: CoverScope?
    var temporary: Bool { scope == .session }
    func sameSlot(_ other: Self) -> Bool {
        !temporary && bundle == other.bundle && version == other.version &&
            placement == other.placement && scope == other.scope
    }
    var summary: String {
        "\(app) · \(placement.edge) · \(Int(placement.size.width)) × \(Int(placement.size.height))"
    }
}

struct RuleStore {
    let url: URL

    var backup: RuleStore {
        RuleStore(url: url.deletingLastPathComponent().appendingPathComponent("covers-backup-v1.json"))
    }

    func missing(from items: [CoverRule]) throws -> [CoverRule] {
        let saved = try read()
        var all = items
        for item in saved where !all.contains(where: { $0.id == item.id || $0.sameSlot(item) }) {
            all.append(item)
        }
        return Array(all.dropFirst(items.count))
    }

    static var local: RuleStore {
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Zap", isDirectory: true)
        return RuleStore(url: directory.appendingPathComponent("covers-v1.json"))
    }

    func read() throws -> [CoverRule] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true,
              let size = info.fileSize, size <= 4 * 1024 * 1024 else { throw CocoaError(.fileReadCorruptFile) }
        let items = try JSONDecoder().decode([CoverRule].self, from: Data(contentsOf: url))
        guard items.count <= 1024, Set(items.map(\.id)).count == items.count, items.allSatisfy({ rule in
            let p = rule.placement
            let s = p.reference
            return !rule.temporary && s.width <= 100_000 && s.height <= 100_000 && !rule.bundle.isEmpty &&
                !rule.app.isEmpty && !rule.version.isEmpty && p.rect(in: CGRect(origin: .zero, size: s)) != nil
        }) else { throw CocoaError(.fileReadCorruptFile) }
        return items
    }

    func write(_ items: [CoverRule]) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(),
                                               withIntermediateDirectories: true,
                                               attributes: [.posixPermissions: 0o700])
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .prettyPrinted]
        let durable = items.filter { !$0.temporary }
        let data = try encoder.encode(durable)
        guard durable.count <= 1024, data.count <= 4 * 1024 * 1024 else { throw CocoaError(.fileWriteOutOfSpace) }
        try data.write(to: url, options: .atomic)
    }
}
