import AppKit
import SwiftUI

// Exercise the real menu delegate with a simulated authorization change. No
// prompts, OS permission changes, or accessibility lookups in other processes.
@main
@MainActor
struct InterfaceChecks {
    static func main() {
        NSApplication.shared.setActivationPolicy(.accessory)
        NSApp.finishLaunching()
        NSApp.appearance = NSAppearance(named: .aqua)
        var permission = false
        var checks = 0
        let app = ZapApp(checkAccess: { checks += 1; return permission })
        let testDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer {try? FileManager.default.removeItem(at: testDirectory)}
        let pref = testDirectory.appendingPathComponent("sponsor-mode.txt")
        precondition(SponsorSettings.read(from:pref) == SponsorSettings())
        for paid in [false,true] {
            for creator in [false,true] {
                let value = SponsorSettings(paid:paid,creator:creator)
                try! value.save(to:pref)
                let expected = paid ? (creator ? "both" : "on") : (creator ? "selfpromo" : "off")
                let stored = try! String(contentsOf:pref,encoding:.utf8)
                precondition(stored == expected + "\n" && SponsorSettings.read(from:pref) == value)
            }
        }
        try! Data("both".utf8).write(to:pref)
        precondition(!SponsorSettings.read(from:pref).enabled)
        let link = testDirectory.appendingPathComponent("symlink")
        try! FileManager.default.createSymbolicLink(at: link, withDestinationURL: pref)
        precondition((try? SponsorSettings(paid:true).save(to:link)) == nil)
        print("PASS desktop YouTube settings for all four modes, malformed value and symlink")
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.delegate = app

        func verifyMenu(_ shouldOfferAccess: Bool) {
            menu.delegate?.menuNeedsUpdate?(menu)
            precondition(menu.items.filter { $0.title == "Enable element inspection…" }.count == (shouldOfferAccess ? 1 : 0))
            precondition(menu.items.filter { $0.title == "Arm Zap" }.count == 1)
            precondition(menu.item(withTitle:"Temporary Zap")?.action == #selector(ZapApp.armTemporary))
            precondition(menu.item(withTitle:"Protection report…")?.action != nil)
            precondition(menu.item(withTitle:"Cover backup")?.submenu?.items.count == 2)
            precondition(app.trusted == !shouldOfferAccess)
            let skips = menu.item(withTitle:"YouTube skips")!.submenu!
            precondition(skips.items.map(\.title) == ["Paid sponsorships", "Creator promotions"])
            precondition(skips.items[0].state == (app.sponsors.paid ? .on : .off))
            precondition(skips.items[1].state == (app.sponsors.creator ? .on : .off))
        }
        verifyMenu(true)
        permission = true
        verifyMenu(false)
        verifyMenu(false)
        permission = false
        verifyMenu(true)
        permission = true
        app.applicationDidBecomeActive(Notification(name: NSApplication.didBecomeActiveNotification))
        precondition(app.trusted)
        print("PASS menu opens, authorization, revocation, app activation and no duplicate items")

        // Render just our own views to an in-memory bitmap with a light host.
        func draw(_ content: some View, name: String) {
            let view = NSHostingView(rootView: content)
            let size = view.fittingSize
            view.frame.size = size
            let w = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            w.contentView = view
            view.layoutSubtreeIfNeeded()
            guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { fatalError() }
            view.cacheDisplay(in: view.bounds, to: rep)
            guard let pixel = rep.colorAt(x: rep.pixelsWide / 2, y: 8)?.usingColorSpace(.sRGB) else { fatalError() }
            precondition(pixel.redComponent < 0.14 && pixel.greenComponent < 0.14 && pixel.blueComponent < 0.14)
            if CommandLine.arguments.contains("--render") {
                let url = URL(fileURLWithPath: ".build/"+name+".png")
                try! rep.representation(using: .png, properties: [:])!.write(to: url)
            }
            print("PASS dark background in light appearance", name, size)
        }
        let protection = ProtectionController()
        draw(ProtectionView(model:protection), name:"protection060")
        protection.page=4
        draw(ProtectionView(model:protection), name:"exceptions060")
        draw(ZapHome(app:app), name:"home")
        permission = false
        verifyMenu(true)
        draw(ZapHome(app:app), name:"manual")
        permission = true
        verifyMenu(false)
        let frame = CGRect(x:0,y:0,width:1300,height:700)
        let area = CGRect(x:800,y:400,width:240,height:80)
        let info = ZapElement(role:"AXGroup",identifier:"adsjumbo-ad",bounds:area)
        let hit = ZapSelection(appName:"Example",bundleID:"test",pid:0,role:info.role,identifier:info.identifier,host:nil,bounds:area,point:area.origin,windowNumber:0,windowBounds:frame,canDismiss:false,dismiss:nil,issue:nil,elements:[info])
        let snap = TargetWindow(pid:0,id:0,rect:frame)
        app.area = area
        app.choice = 0
        app.rules = [CoverRule(bundle:"test",version:"1",app:"Example",placement:Placement(area:area,window:frame)!,tint:.slate)]
        draw(ZapHome(app:app,tab:.covers), name:"rules")
        app.blocked = [HostRules.allowed[0]]
        draw(ZapHome(app:app,tab:.hosts), name:"hosts")
        draw(Inspector(app:app,target:hit,snapshot:snap,elements:[info],appIcon:nil), name:"inspect")

        if CommandLine.arguments.contains("--window") {
            permission = false
            app.showHome()
            precondition(!app.trusted)
            guard let home = NSApp.windows.first(where: { $0.title == "Zap" && $0.isVisible }) else { fatalError() }
            precondition(home.effectiveAppearance.name == .darkAqua)
            permission = false
            verifyMenu(true)
            permission = true
            let dismiss = Timer(timeInterval: 0.2, target: menu, selector: #selector(NSMenu.cancelTracking),
                                userInfo: nil, repeats: false)
            RunLoop.main.add(dismiss, forMode: .common)
            menu.popUp(positioning: nil, at: CGPoint(x: 12, y: 110), in: home.contentView)
            precondition(app.trusted && menu.item(withTitle: "Enable element inspection…") == nil)
            print("PASS opening a real menu removes a stale permission entry")
            permission = false
            app.refreshInspectionAccess()
            permission = true
            RunLoop.main.run(until: Date().addingTimeInterval(2.1))
            precondition(app.trusted)
            let previous = checks
            RunLoop.main.run(until: Date().addingTimeInterval(2))
            precondition(checks == previous)
            home.close()
            print("PASS visible window picks up a grant and stops permission checks")
        }
    }
}
