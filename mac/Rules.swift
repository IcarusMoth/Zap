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

    var edge: String { (bottom ? "Bottom" : "Top") + (right ? " right" : " left") }
}

struct CoverRule: Identifiable, Codable, Equatable {
    var id = UUID()
    let bundle: String
    let version: String
    let app: String
    let placement: Placement
    var tint: CoverTint
    var enabled = true
    var summary: String {
        "\(app) · \(placement.edge) · \(Int(placement.size.width)) × \(Int(placement.size.height))"
    }
}

struct RuleStore {
    let url: URL

    static var local: RuleStore {
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Zap", isDirectory: true)
        return RuleStore(url: directory.appendingPathComponent("covers-v1.json"))
    }

    func read() throws -> [CoverRule] {
        guard FileManager.default.fileExists(atPath: url.path) else { return [] }
        let items = try JSONDecoder().decode([CoverRule].self, from: Data(contentsOf: url))
        guard Set(items.map(\.id)).count == items.count, items.allSatisfy({ rule in
            let p = rule.placement
            let s = p.reference
            return s.width <= 100_000 && s.height <= 100_000 && !rule.bundle.isEmpty &&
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
        try encoder.encode(items).write(to: url, options: .atomic)
    }
}
