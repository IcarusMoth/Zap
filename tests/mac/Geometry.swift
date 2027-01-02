import Foundation
import CoreGraphics

@main
struct GeometryTests {
    static func main() throws {
        var count = 0
        func check(_ expression: @autoclosure () throws -> Bool, line: Int = #line) throws {
            guard try expression() else { fatalError("Failed at line \(line)") }
            count += 1
        }
        try check(!zapContentLayer(Int(CGWindowLevelForKey(.cursorWindow))))
        try check(zapContentLayer(Int(CGWindowLevelForKey(.normalWindow))))
        try check(zapContentLayer(Int(CGWindowLevelForKey(.popUpMenuWindow))))
        try check(zapContentLayer(Int(CGWindowLevelForKey(.screenSaverWindow))))
        let w = CGRect(x: -440, y: 80, width: 400, height: 320)
        let moved = CGRect(x: 44, y: -240, width: 720, height: 540)
        for x in [8, 340] {
            for y in [4, 260] {
                let box = CGRect(x: Int(w.minX) + x, y:Int(w.minY) + y,width:50,height:42)
                let p = Placement(area:box,window:w)!
                try check(p.rect(in:w) == box)
                let r = p.rect(in:moved)!
                try check(r.size == box.size && moved.contains(r))
                try check(p.right ? r.maxX == moved.maxX-10 : r.minX == moved.minX+8)
                try check(p.bottom ? r.maxY == moved.maxY-18 : r.minY == moved.minY+4)
                try check(p.rect(in: CGRect(x:0,y:0,width:45,height:35)) == nil)
            }
        }
        try check(Placement(area:w,window:w) == nil)
        try check(Placement(area:.zero,window:w) == nil)
        try check(Placement(area:moved,window:w) == nil)
        let ad = CGRect(x:-360, y:105, width:80,height:40)
        let rule = CoverRule(bundle:"test.app",version:"1",app:"Test",placement:Placement(area:ad,window:w)!,tint:.slate)
        let original = TargetWindow(pid:10,id:2,rect:w)
        let above = TargetWindow(pid:12,id:5,rect:ad,layer:8)
        try check(!TargetWindow.unobstructed(ad,window:original,order:[above,original]))
        try check(TargetWindow.unobstructed(ad,window:original,order:[original,above]))
        try check(!TargetWindow.unobstructed(ad,window:original,order:[above]))
        let resized = TargetWindow(pid:10,id:2,rect:moved)
        let other = TargetWindow(pid:10,id:6,rect:w)
        try check(CoverCoordinator.resolve(binding:original,owned:[resized],reference:w.size) == resized)
        try check(CoverCoordinator.resolve(binding:original,owned:[other],reference:w.size) == nil)
        try check(CoverCoordinator.resolve(binding:nil,owned:[other,original],reference:w.size) == nil)
        try check(CoverCoordinator.resolve(binding:nil,owned:[resized],reference:w.size) == nil)
        try check(CoverCoordinator.resolve(binding:nil,owned:[original],reference:w.size) == original)
        try check(CoverCoordinator.resolve(binding:nil,owned:[original],reference:w.size,scope:.session) == nil)
        try check(CoverCoordinator.resolve(binding:original,owned:[other],reference:w.size,scope:.session) == nil)
        let relaunched = TargetWindow(pid:16,id:2,rect:w)
        try check(CoverCoordinator.resolve(binding:original,owned:[relaunched],reference:w.size,scope:.session) == nil)
        try check(CoverCoordinator.resolve(binding:original,owned:[other,original],reference:w.size,scope:.session) == original)
        try check(CoverCoordinator.resolve(binding:original,owned:[other,original],reference:w.size,scope:.matching) == other)
        try check(CoverCoordinator.resolve(binding:original,owned:[resized,other],reference:w.size,scope:.matching) == nil)
        try check(rule.placement.safeRect(in:w) == ad)
        try check(rule.placement.safeRect(in:moved) == nil)
        try check(rule.placement.safeRect(in:w.insetBy(dx:-12,dy:-4)) != nil)
        try check(rule.placement.safeRect(in:w.insetBy(dx:80,dy:1)) == nil)
        let center = Placement(area:CGRect(x:-300,y:100,width:100,height:20),window:w)!
        try check(center.safeRect(in:w.insetBy(dx:20,dy:0)) == nil)
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:path) }
        let store = RuleStore(url:path.appendingPathComponent("rules.json"))
        try check(try store.read() == [])
        try store.write([rule])
        try check(try store.read() == [rule])
        var temporary = rule
        temporary.id = UUID()
        temporary.scope = .session
        var matching = rule
        matching.id = UUID()
        matching.scope = .matching
        try store.write([rule, temporary])
        try check(try store.read() == [rule])
        try store.backup.write([rule, matching, temporary])
        try check(try store.backup.read() == [rule, matching])
        try check(try store.backup.missing(from:[rule]) == [matching])
        var same = rule
        same.id = UUID()
        try check(try store.backup.missing(from:[same, matching]).isEmpty)
        try JSONEncoder().encode([temporary]).write(to:store.backup.url)
        do { _ = try store.backup.read(); fatalError("temporary rule imported") } catch { count += 1 }
        try store.write([rule,rule])
        do { _ = try store.read(); fatalError("duplicate rule not rejected") } catch { count += 1 }
        try store.write([])
        try check(try store.read().isEmpty)
        try check(ProviderClue.find(identifiers:["adsjumbo-ad-3"],host:nil)?.provider == "AdsJumbo")
        try check(ProviderClue.find(identifiers:["owadview"],host:nil)?.provider == "Overwolf")
        try check(ProviderClue.find(identifiers:["google_ads_iframe_7"],host:nil)?.provider == "Google Publisher Tag")
        try check(ProviderClue.find(identifiers:[],host:"serve.adviverse.com")?.provider == "Adviverse")
        try check(ProviderClue.find(identifiers:[],host:"serve.adviverse.com.invalid") == nil)
        try check(ProviderClue.find(identifiers:["advertising","not-owadview","adsjumbo-advert"],host:"badadsjumbo.com") == nil)
        print("PASS \(count) placement, persistence, isolation and provider checks")
    }
}
