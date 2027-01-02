import SwiftUI

private enum T {
    static let base = Color(white: 0.035)
    static let ink = Color(white: 0.975)
    static let muted = Color(white: 0.66)
    static let line = Color.white.opacity(0.10)
    static let edge = LinearGradient(stops: [.init(color: .white.opacity(0.29), location: 0),
                                              .init(color: .white.opacity(0.085), location: 0.40),
                                              .init(color: .white.opacity(0.14), location: 1)],
                                     startPoint: .top, endPoint: .bottom)
}

private extension View {
    func glass(_ radius: CGFloat = 15, strength: Double = 0.075) -> some View {
        let outline = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background(LinearGradient(colors: [.white.opacity(strength), .white.opacity(strength * 0.5)],
                                         startPoint: .topLeading, endPoint: .bottomTrailing), in: outline)
            .overlay(outline.strokeBorder(T.edge, lineWidth: 0.75).allowsHitTesting(false))
    }

    // Only draw within the app. The glass never samples the desktop.
    func darkWindow() -> some View {
        let shape = RoundedRectangle(cornerRadius: 25, style: .continuous)
        return self.font(.system(size: 13)).foregroundStyle(T.ink).tint(.white)
            .background {
                ZStack {
                    T.base
                    RadialGradient(colors: [.white.opacity(0.078), .clear], center: .topLeading,
                                   startRadius: 0, endRadius: 262)
                    LinearGradient(colors: [.clear, .white.opacity(0.017)],
                                   startPoint: .center, endPoint: .bottomTrailing)
                }.allowsHitTesting(false)
            }
            .clipShape(shape)
            .overlay(shape.strokeBorder(T.edge, lineWidth: 1).allowsHitTesting(false))
            .environment(\.colorScheme, .dark)
    }
}

private struct RuleLine: View {
    var body: some View { T.line.frame(height: 0.75) }
}

private struct ControlStyle: ButtonStyle {
    enum Kind { case primary, secondary, icon, link, row }
    let kind: Kind
    @State private var hover = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    init(_ kind: Kind) { self.kind = kind }

    func makeBody(configuration: Configuration) -> some View {
        let primary = kind == .primary
        let icon = kind == .icon
        let row = kind == .row
        let text: Color = primary ? T.base : icon && !hover ? T.muted : T.ink
        return configuration.label
            .font(.system(size: row || primary || icon ? 13 : 12, weight: primary ? .semibold : .medium))
            .foregroundStyle(text)
            .padding(.horizontal, primary ? 17 : icon || row ? 0 : kind == .link ? 6 : 14)
            .frame(minWidth: icon ? 30 : nil, minHeight: icon ? 30 : kind == .link || row ? 26 : 36)
            .contentShape(Rectangle())
            .background {
                if primary {
                    Capsule().fill(LinearGradient(colors: [.white, Color(white: 0.88)], startPoint: .top, endPoint: .bottom))
                } else if kind == .secondary {
                    Color.clear.glass(18, strength: 0.11)
                } else if hover {
                    RoundedRectangle(cornerRadius: row ? 0 : 15).fill(.white.opacity(0.075))
                }
            }
            .brightness(configuration.isPressed ? -0.14 : hover && !row ? 0.055 : 0)
            .opacity(enabled ? 1 : 0.5)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: hover)
            .onHover { hover = $0 }
    }
}

private struct IconButton: View {
    let icon: String
    let name: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: icon).accessibilityLabel(name)
        }.buttonStyle(ControlStyle(.icon)).help(name)
    }
}

// A single large hit target. No animation or display timer when idle.
private struct AimButton: View {
    let arm: () -> Void
    @State private var hovering = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var reticle: some View {
        ZStack {
            Circle().strokeBorder(.white.opacity(0.085), lineWidth: 0.75).frame(width: 148, height: 148)
            Circle().strokeBorder(.white.opacity(0.15), lineWidth: 0.8).frame(width: 124, height: 124)
            Circle().fill(LinearGradient(colors: [Color(white: 0.19),Color(white: 0.055)],
                                         startPoint: .topLeading, endPoint: .bottomTrailing))
                .overlay(Circle().strokeBorder(T.edge, lineWidth: 1))
                .shadow(color: .black.opacity(0.85), radius: 12, y: 8)
                .frame(width: 106, height: 106)
            Circle().fill(LinearGradient(colors: [.white, Color(white: 0.875)],
                                         startPoint: .topLeading, endPoint: .bottom))
                .overlay(Circle().strokeBorder(.white.opacity(0.68), lineWidth: 1))
                .shadow(color: .white.opacity(hovering ? 0.37 : 0.18), radius: hovering ? 25 : 15)
                .frame(width: 89, height: 89)
            Image(systemName: "scope").font(.system(size: 37, weight: .medium)).foregroundStyle(.black)
        }
        .frame(width: 150, height: 150)
        .background(RadialGradient(colors: [.white.opacity(0.115),.clear], center: .center,
                                   startRadius: 18, endRadius: 140).frame(width: 280,height: 280))
        .scaleEffect(hovering && !reduceMotion ? 1.045 : 1)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.17), value: hovering)
    }

    var body: some View {
        Button(action: arm) {
            VStack(spacing: 6) {
                reticle
                Text("Arm Zap").font(.system(size: 24, weight: .semibold)).tracking(-0.7)
                Text("Right-click an item to inspect it.").font(.system(size: 13)).foregroundStyle(T.muted)
            }.contentShape(Rectangle())
        }.buttonStyle(.plain).keyboardShortcut(.defaultAction)
         .accessibilityLabel("Arm Zap").accessibilityHint("Right-click an item within 15 seconds.")
         .onHover { hovering = $0 }
    }
}

struct ZapHome: View {
    enum Pane { case main, covers, hosts }
    static let size = CGSize(width: 368, height: 594)
    @ObservedObject var app: ZapApp
    @State var tab: Pane = .main
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private func go(_ pane: Pane) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) { tab = pane }
    }
    var body: some View {
        VStack(spacing: 0) {
            header
            switch tab {
            case .main: commands
            case .covers: covers
            case .hosts: hosts
            }
        }
        .frame(width: Self.size.width, height: Self.size.height)
        .darkWindow().disabled(app.busy)
        .onExitCommand { if tab == .main { app.closeHome() } else { go(.main) } }
    }

    private var header: some View {
        HStack(spacing: 4) {
            if tab == .main {
                Image(systemName: "bolt.fill").font(.system(size: 19, weight: .bold))
                    .padding(.leading, 6).accessibilityHidden(true)
                Text("Zap").font(.system(size: 20, weight: .semibold)).tracking(-0.65)
                Spacer()
                if !app.trusted {
                    Button("Enable inspection…", action: app.requestAccessibility)
                        .buttonStyle(ControlStyle(.secondary))
                } else {
                    Image(systemName: "checkmark.shield").font(.system(size: 14,weight: .medium))
                        .foregroundStyle(T.muted).frame(width: 30, height: 30)
                        .help("Element inspection enabled").accessibilityLabel("Element inspection enabled")
                }
            } else {
                IconButton(icon: "chevron.left",name: "Back") { go(.main) }.keyboardShortcut("[")
                Text(tab == .covers ? "Window covers" : "Blocked hosts")
                    .font(.system(size: 17, weight: .semibold)).tracking(-0.35)
                Spacer()
                IconButton(icon: "arrow.clockwise", name: "Refresh", action: app.reload).keyboardShortcut("r")
            }
            IconButton(icon: "xmark", name: "Close", action: app.closeHome).keyboardShortcut("w")
        }.padding(.horizontal, 16).frame(height: 63)
    }
    private var commands: some View {
        VStack(spacing: 0) {
            AimButton(arm: app.arm).frame(maxHeight: .infinity).padding(.bottom, 12)
            VStack(alignment: .leading, spacing: 0) {
                Label("YouTube skips", systemImage: "forward.end.fill")
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(T.muted)
                    .frame(height: 27)
                skipSwitch("Paid sponsorships", \.paid)
                RuleLine()
                skipSwitch("Creator promotions", \.creator)
            }
            .padding(.horizontal, 17).padding(.vertical, 8).glass(18)
            .padding(.horizontal, 18).padding(.bottom, 10)
            VStack(spacing: 0) {
                nav("Automatic protection", "shield", app.automaticCount.map { $0 == 0 ? "Off" : "On" } ?? "Check", app.showProtection)
                    .keyboardShortcut("p")
                RuleLine().padding(.leading, 49)
                nav("Window covers", "square.stack.3d.up", String(app.rules.count)) { go(.covers) }.keyboardShortcut("1")
                RuleLine().padding(.leading, 49)
                nav("Manual host rules", "globe", String(app.blocked.count)) { go(.hosts) }.keyboardShortcut("2")
            }.glass(18).clipShape(RoundedRectangle(cornerRadius: 18,style: .continuous))
             .padding(.horizontal, 18).padding(.bottom, 18)
        }
    }

    private func skipSwitch(_ title: String, _ key: WritableKeyPath<SponsorSettings,Bool>) -> some View {
        HStack {
            Text(title).font(.system(size: 14, weight: .medium)).tracking(-0.14)
                .accessibilityHidden(true)
            Spacer()
            Toggle(title, isOn: Binding(get: { app.sponsors[keyPath:key] }, set: { app.setSkip(key,$0) }))
                .labelsHidden().toggleStyle(.switch).controlSize(.small).tint(Color(white:0.55))
        }.frame(height: 34)
        .help("All connected browsers. Firefox and Safari may require permission in the extension.")
    }

    private func nav(_ title: String, _ icon: String, _ count: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.system(size: 16, weight: .regular))
                    .foregroundStyle(Color(white: 0.85)).frame(width: 20)
                Text(title).font(.system(size: 14, weight: .medium)).tracking(-0.14)
                Spacer()
                Text(count).monospacedDigit().foregroundStyle(T.muted)
                Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(T.muted)
            }.padding(.horizontal, 17).frame(height: 51)
        }.buttonStyle(ControlStyle(.row)).accessibilityLabel(title).accessibilityValue(count)
    }

    private var covers: some View {
        VStack(spacing: 12) {
            HStack {
                Text("Show covers").fontWeight(.medium)
                Spacer()
                Toggle("Show covers", isOn: Binding(get: { !app.paused }, set: { app.pause(!$0) }))
                    .toggleStyle(.switch).controlSize(.small).labelsHidden()
            }.frame(height: 46).padding(.horizontal, 15).glass()
            if app.rules.isEmpty {
                Spacer()
                Image(systemName: "square.stack.3d.up").font(.system(size: 29, weight: .light))
                    .foregroundStyle(T.muted)
                Text("No saved covers").font(.system(size: 17, weight: .semibold)).tracking(-0.35)
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(app.rules) { rule in
                            HStack(spacing: 10) {
                                RoundedRectangle(cornerRadius: 7).fill(Color(nsColor: rule.tint.color))
                                    .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(T.edge))
                                    .frame(width: 29, height: 25).accessibilityLabel(rule.tint.label)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(rule.app + (app.hiddenApps.contains(rule.bundle) ? " · Paused" :
                                        rule.temporary ? " · Temporary" : rule.scope == .matching ? " · Similar" : ""))
                                        .fontWeight(.medium).lineLimit(1)
                                    Text("\(rule.placement.edge) · \(Int(rule.placement.size.width)) × \(Int(rule.placement.size.height))")
                                        .font(.system(size: 11)).foregroundStyle(T.muted)
                                }
                                Spacer()
                                Toggle("Show cover for " + rule.app, isOn: Binding(get: { rule.enabled },set: { app.toggle(rule.id, $0) }))
                                    .toggleStyle(.switch).controlSize(.small).labelsHidden()
                                    .disabled(app.hiddenApps.contains(rule.bundle))
                                CoverAppMenu(app:app, bundle:rule.bundle, name:rule.app)
                                IconButton(icon: "trash", name: "Remove cover for " + rule.app) { app.remove(rule.id) }
                            }.frame(height: 59)
                            if rule.id != app.rules.last?.id { RuleLine() }
                        }
                    }.padding(.leading, 6)
                }
            }
            Button(action: app.arm) { Label("Arm Zap", systemImage: "scope").frame(maxWidth: .infinity) }
                .buttonStyle(ControlStyle(.primary)).keyboardShortcut(.defaultAction)
        }.padding(.horizontal, 18).padding(.bottom, 19)
    }

    private var hosts: some View {
        VStack(alignment: .leading, spacing: 13) {
            Text("Blocks apply to all apps, even after quitting Zap. Changes require administrator approval.")
                .font(.system(size: 12)).lineSpacing(2).foregroundStyle(T.muted)
                .padding(.horizontal, 5).fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 0) {
                ForEach(HostRules.allowed, id: \.self) { host in
                    let automatic = app.alreadyAutomatic.contains(host)
                    let blocked = app.blocked.contains(host) || automatic
                    Button { app.review(host) } label: {
                        HStack(spacing: 8) {
                            if blocked { Image(systemName: "checkmark.shield.fill") }
                            Text(host).font(.system(size: 12.5)).lineLimit(1)
                            Spacer()
                            Text(automatic ? "Automatic…" : blocked ? "Unblock…" : "Block…").font(.system(size: 12, weight: .medium))
                                .foregroundStyle(blocked ? T.ink : T.muted).fixedSize()
                        }.frame(height: 39).padding(.horizontal, 13)
                    }.buttonStyle(ControlStyle(.row))
                    if host != HostRules.allowed.last { RuleLine().padding(.horizontal, 13) }
                }
            }.glass().clipShape(RoundedRectangle(cornerRadius: 15,style: .continuous))
            Spacer(minLength: 0)
        }.padding(.horizontal, 18)
    }
}
struct Inspector: View {
    @ObservedObject var app: ZapApp
    let target: ZapSelection
    let snapshot: TargetWindow
    let elements: [ZapElement]
    let appIcon: NSImage?

    private func role(_ raw: String) -> String {
        raw.hasPrefix("AX") ? String(raw.dropFirst(2)) : raw
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(spacing: 10) {
                if let appIcon {
                    Image(nsImage: appIcon).resizable().frame(width: 34, height: 34)
                } else {
                    Image(systemName: "scope").font(.system(size: 24)).foregroundStyle(T.ink)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(target.appName).font(.system(size: 17, weight: .semibold)).tracking(-0.3).lineLimit(1)
                    Text(app.temporary ? "Temporary Zap" : "Inspect element").font(.system(size: 12)).foregroundStyle(T.muted)
                }
                Spacer()
                if !app.temporary {
                    CoverAppMenu(app:app, bundle:target.bundleID, name:target.appName)
                }
                Button(action: app.endPreview) {
                    Image(systemName: "xmark").accessibilityLabel("Cancel")
                }.buttonStyle(ControlStyle(.icon)).keyboardShortcut(.cancelAction).help("Cancel (Esc)")
            }
            RuleLine()
            details
            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text("Cover area").fontWeight(.semibold)
                    Spacer()
                    Button(action: app.draw) {
                        Label("Draw area…", systemImage: "rectangle.dashed")
                    }.buttonStyle(ControlStyle(.link))
                }
                ForEach(Array(elements.enumerated()), id: \.offset) { idx, item in
                    elementRow(item, index: idx)
                }
                if app.choice == nil, let box = app.area {
                    HStack {
                        Image(systemName: "pencil").foregroundStyle(T.ink)
                        Text("Drawn area")
                        Spacer()
                        dimensions(box)
                    }.padding(.horizontal, 11).frame(height: 36).glass(11)
                }
            }
            if let area = app.area, let placement = Placement(area: area, window: snapshot.rect) {
                HStack(spacing: 4) {
                    Text("Color").foregroundStyle(T.muted)
                    Spacer()
                    colorChoices
                }
                Text("Anchored to the \(placement.edge.lowercased()). The cover hides this area even if the content changes.")
                    .font(.system(size: 12)).foregroundStyle(T.muted).fixedSize(horizontal: false, vertical: true)
                if !app.temporary {
                    Toggle("Also cover same-size windows in this app", isOn:$app.matchSimilar)
                        .toggleStyle(.checkbox).font(.system(size:12))
                        .help("Matches the frontmost window with the same size and app version, without reading its contents.")
                }
                RuleLine()
                HStack {
                    Button(app.filled ? "Show outline" : "Preview cover", action: app.toggleFill)
                        .buttonStyle(ControlStyle(.secondary))
                    Spacer()
                    Button(app.temporary ? "Cover once" : "Save cover", action: app.saveCover).buttonStyle(ControlStyle(.primary))
                }
            } else {
                Text("Drag a rectangle over the item to preview a cover.")
                    .foregroundStyle(T.muted).font(.system(size: 12))
            }
        }.padding(.horizontal, 19).padding(.top, 18).padding(.bottom, 18)
         .frame(width: 366).darkWindow().disabled(app.busy)
    }

    private var colorChoices: some View {
        HStack(spacing: 1) {
            ForEach(CoverTint.allCases, id: \.self) { tint in
                let selected = app.tint == tint
                Button { app.chooseTint(tint) } label: {
                    HStack(spacing: 6) {
                        Circle().fill(Color(nsColor: tint.color))
                            .overlay(Circle().stroke(T.muted.opacity(0.48))).frame(width: 12, height: 12)
                        Text(tint.label).font(.system(size: 12, weight: .medium))
                    }
                    .frame(width: 72, height: 28).contentShape(Rectangle())
                    .foregroundStyle(selected ? T.ink : T.muted)
                    .background(.white.opacity(selected ? 0.13 : 0), in: RoundedRectangle(cornerRadius: 9))
                }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.padding(3).glass(12, strength: 0.055)
    }

    @ViewBuilder private var details: some View {
        if let issue = target.issue {
            VStack(alignment: .leading, spacing: 4) {
                Text(app.trusted && issue == ZapSelection.accessIssue ? "Access granted. Select the item again to inspect it." : issue)
                    .font(.system(size: 12)).foregroundStyle(T.muted).fixedSize(horizontal: false, vertical: true)
                if !app.trusted {
                    Button("Enable inspection…", action: app.requestAccessibility)
                        .buttonStyle(ControlStyle(.link))
                }
            }
        } else if !elements.contains(where: { $0.identifier == target.identifier && $0.role == target.role }) {
            HStack {
                Text(role(target.role))
                if let id = target.identifier {
                    Text(id).font(.system(size: 12, design: .monospaced)).foregroundStyle(T.muted).lineLimit(1)
                }
            }
        }
        if let hint = ProviderClue.find(identifiers: [target.identifier].compactMap { $0 } + target.elements.compactMap(\.identifier), host: target.host) {
            Label("Possible provider · " + hint.provider + " (" + hint.evidence + ")", systemImage: "magnifyingglass")
                .font(.system(size: 12)).foregroundStyle(T.muted).fixedSize(horizontal: false, vertical: true)
        }
        if let link = target.host {
            Label(link, systemImage: "link").font(.system(size: 12)).foregroundStyle(T.muted)
                .lineLimit(1).truncationMode(.middle).help("Link destination. The ad source may differ.")
        }
        if let result = app.learningStatus {
            Label(result, systemImage: "shield").font(.system(size:12)).foregroundStyle(T.muted)
                .lineLimit(3).fixedSize(horizontal:false,vertical:true)
        }
        if target.canDismiss {
            HStack(spacing: 6) {
                if target.canDismiss {
                    Button("Dismiss ad once…", action: app.confirmDismiss).buttonStyle(ControlStyle(.secondary))
                }
            }
        }
    }

    private func dimensions(_ area: CGRect) -> some View {
        Text("\(Int(area.width)) × \(Int(area.height))").monospacedDigit()
            .font(.system(size: 12)).foregroundStyle(T.muted).fixedSize()
    }

    private func elementRow(_ item: ZapElement, index: Int) -> some View {
        let selected = app.choice == index
        return Button { app.select(item.bounds, index: index) } label: {
            HStack(spacing: 8) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(selected ? T.ink : T.muted)
                Text(role(item.role)).lineLimit(1)
                if let id = item.identifier {
                    Text(id).lineLimit(1).font(.system(size: 12)).foregroundStyle(T.muted).layoutPriority(-1)
                }
                Spacer(minLength: 0)
                dimensions(item.bounds)
            }.padding(.horizontal, 11).frame(height: 36).contentShape(Rectangle())
                .glass(11, strength: selected ? 0.16 : 0.07)
        }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct CoverAppMenu: View {
    @ObservedObject var app: ZapApp
    let bundle: String
    let name: String
    var body: some View {
        Menu {
            Text(name)
            Button(app.hiddenApps.contains(bundle) ? "Resume covers for this app" : "Pause covers for this app") {
                app.toggleApp(bundle)
            }
            Button(app.coverOnly.contains(bundle) ? "Learn hosts from future picks" : "Skip learning on future picks") {
                app.toggleLearning(bundle)
            }
            Text("Host rules apply across all apps.")
        } label: {
            Image(systemName:"ellipsis.circle").frame(width:22,height:24)
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("Cover and host learning settings for " + name)
        .accessibilityLabel("Settings for " + name)
    }
}
