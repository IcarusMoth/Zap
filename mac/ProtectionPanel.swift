import AppKit
import SwiftUI

private final class FilterWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@MainActor
final class ProtectionController: NSObject, ObservableObject {
    @Published private(set) var snapshot: Automatic?
    @Published private(set) var filters: Automatic.Update?
    private var loadedFilters: Automatic.Update?
    var filtersChanged: Bool { loadedFilters != filters && snapshot != nil }

    func updateFilters(_ value: Automatic.Update?) {
        guard value != filters else {return}
        filters = value
        // Keep an in-progress manual selection intact until the user refreshes.
        if window?.isVisible == true, !busy, !changed, page == 0 {load()}
    }
    @Published var busy = false
    @Published var message: String?
    @Published var selected = Set<String>()
    @Published var standard = Set<String>()
    private(set) var expanded = Set<String>()
    private(set) var maximum = Set<String>()
    @Published var page = 0
    @Published private(set) var exceptions = [String:Int64]()
    @Published var draftHost = ""
    @Published var temporary = false
    @Published var exceptionStatus: String?
    @Published private(set) var playback = false
    private var playerPack = Set<String>()

    func togglePlayback() {
        guard let snapshot, !busy else {return}
        let enable = !playback
        let confirm = NSAlert()
        confirm.messageText = enable ? "Enable streaming compatibility?" : "Turn off streaming compatibility?"
        confirm.informativeText = (enable ?
            "Move automatic blocks for imasdk.googleapis.com and pubads.g.doubleclick.net to Live DNS. Other apps can reach both hosts during playback access or whenever Live DNS is off." :
            "Stop temporary playback access and restore the automatic blocks Zap moved.") +
            "\n\nChanges to the hosts file affect all users and require administrator approval. Manual rules and exceptions stay in place."
        confirm.addButton(withTitle:enable ? "Enable" : "Turn off")
        confirm.addButton(withTitle:"Cancel")
        guard confirm.runModal() == .alertFirstButtonReturn else {return}
        busy=true
        exceptionStatus="Updating playback settings…"
        DispatchQueue.global(qos:.userInitiated).async {
            let result=Result {try LocalPolicy.local.changePlayback(enable,current:snapshot)}
            DispatchQueue.main.async {
                self.busy=false
                self.load()
                switch result {
                case .failure(let error):self.exceptionStatus=error.localizedDescription
                case .success:
                    self.exceptionStatus = self.playback==enable && self.snapshot != nil ?
                        (enable && !LiveDNS.shared.active ? "Live DNS is off. These two hosts have no automatic system block." : "Reload affected tabs to apply the change.") :
                        "Couldn’t verify the playback setting. Refresh and check rules."
                }
            }
        }
    }
    var normalizedHost:String {
        let raw=draftHost.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
        return raw.hasSuffix(".") ? String(raw.dropLast()) : raw
    }
    var validHost:Bool {LocalPolicy.valid(normalizedHost) && exceptions[normalizedHost]==nil}
    func needsApproval(_ host:String) -> Bool {
        active.contains(host) || (snapshot?.conflicts.contains(host)==true && HostRules.allowed.contains(host))
    }
    func changeException(_ name:String,remove:Bool=false) {
        guard !busy, LocalPolicy.valid(name), remove == (exceptions[name] != nil) else {return}
        let until:Int64? = remove ? nil : temporary ? Int64(Date().timeIntervalSince1970)+3600 : 0
        busy=true
        exceptionStatus="Checking current rules…"
        DispatchQueue.global(qos:.userInitiated).async {
            let result=Result {try LocalPolicy.local.update(name,until:until)}
            DispatchQueue.main.async {
                self.busy=false
                self.load()
                switch result {
                case .failure(let error):self.exceptionStatus=error.localizedDescription
                case .success:
                    self.draftHost=""
                    self.temporary=false
                    let saved = remove ? "Exception removed." : "Exception saved."
                    guard self.snapshot != nil, (self.exceptions[name] != nil) != remove else {
                        self.exceptionStatus="Couldn’t verify the exception. Refresh and check rules."
                        return
                    }
                    let live=LiveDNS.shared
                    if !live.active {
                        self.exceptionStatus=saved + " Live DNS is off."
                        return
                    }
                    self.busy=true
                    live.verify(name,learn:false) { response in
                        self.busy=false
                        let ok=remove ? (response=="UNKNOWN" || response=="BLOCKED") : response=="ALLOWED"
                        self.exceptionStatus=saved+(ok ? " Live DNS verified." : " Live DNS unconfirmed. Check protection.")
                    }
                }
            }
        }
    }
    @Published var search = ""
    var window: NSWindow?
    var onClose: (() -> Void)?
    var active: [String] { snapshot?.active ?? [] }
    var available: [String] { snapshot?.available ?? [] }
    var on: Bool { !active.isEmpty }
    private var applied = Set<String>()
    var changed: Bool { applied != selected }
    var canApply: Bool { !busy && snapshot != nil && !filtersChanged && !selected.isEmpty && changed }
    var expanding: Bool { on && changed && selected == maximum && applied.isSubset(of: maximum) }
    var onUpdate: ((Int) -> Void)?

    private struct Lists {
        let maximum: [String]
        let expanded, standard: Set<String>
        init(_ source: Automatic.Update?) throws {
            maximum = try source?.hosts(.maximum) ?? Automatic.bundled(maximum:true)
            expanded = Set(try source?.hosts(.expanded) ?? Automatic.bundled())
            standard = Set(try source?.hosts(.automatic) ?? Automatic.bundled(standard:true))
            guard standard.isSubset(of:expanded), expanded.isSubset(of:maximum) else {
                throw Automatic.Failure("The filter lists do not match.")
            }
        }
    }

    func load() {
        guard !busy else { return }
        do {
            exceptions = try LocalPolicy.local.entries()
            playback = try LocalPolicy.local.playbackEnabled()
            // Never mix old and new lists or prevent users from removing their
            // existing rules if a local copy has changed since the last check.
            let updated = filters.flatMap {try? Lists($0)}
            let lists = try updated ?? Lists(nil)
            playerPack = playback ? LocalPolicy.playerHosts.intersection(lists.maximum) : []
            let pack = lists.maximum.filter{exceptions[$0]==nil && !playerPack.contains($0)}
            var read = try Automatic.read(list: pack)
            let learned = Set(read.active).subtracting(pack).subtracting(exceptions.keys).subtracting(playerPack)
            if !learned.isEmpty { read = try Automatic(original: read.original, list: pack + learned) }
            snapshot = read
            loadedFilters = filters
            maximum = Set(read.available)
            expanded = lists.expanded.union(learned).intersection(maximum)
            standard = lists.standard.union(learned).intersection(maximum)
            let current = Set(read.active)
            applied = current == maximum ? maximum : current
            selected = current.isEmpty || current == standard || current == expanded || current == maximum ? maximum : current.intersection(maximum)
            onUpdate?(read.active.count)
            message = filters != nil && updated == nil ? "Using built-in filters. Check for updates to restore the downloaded lists." : nil
        } catch {
            snapshot = nil
            applied = []
            maximum = []
            expanded = []
            standard = []
            selected = []
            message = error.localizedDescription
        }
    }

    func show() {
        if window == nil {
            let w = FilterWindow(contentRect: NSRect(origin:.zero, size: ProtectionView.size),
                                 styleMask:.borderless, backing:.buffered, defer:false)
            w.isReleasedWhenClosed = false
            w.isMovableByWindowBackground = true
            w.title = "Zap Protection"
            w.isOpaque = false
            w.backgroundColor = .clear
            w.hasShadow = true
            w.appearance = NSAppearance(named: .darkAqua)
            w.contentView = NSHostingView(rootView: ProtectionView(model:self))
            w.center()
            window = w
        }
        if window?.isVisible != true {
            page = 0
            search = ""
            exceptionStatus = nil
            draftHost = ""
            temporary = false
            load()
        }
        NSApp.activate(ignoringOtherApps:true)
        window?.makeKeyAndOrderFront(nil)
    }

    func close() {
        if busy { return }
        hide()
        onClose?()
    }

    // The panel can hold tens of thousands of reviewed names and a complete
    // hosts snapshot. Its next opening always reloads the current file.
    func hide() {
        guard !busy, let window else { return }
        window.orderOut(nil)
        window.contentView = nil
        self.window = nil
        LiveDNS.shared.panel(false)
        snapshot = nil
        applied = []
        selected = []
        standard = []
        expanded = []
        maximum = []
        search = ""
        message = nil
    }

    func apply(_ enable: Bool) {
        guard !busy, let snapshot, enable ? canApply : on else { return }
        let pending = enable ? selected.sorted() : []
        let delegated=playback
        let restore=enable ? playerPack : []
        let starting = !on
        guard Set(pending).isSubset(of: snapshot.available) else { return }
        busy = true
        message = nil
        DispatchQueue.global(qos:.userInitiated).async {
            let result = Result {
                let draft = try Automatic(original:snapshot.original, list:pending)
                guard try LocalPolicy.local.playbackEnabled()==delegated else {throw Automatic.Failure("Playback settings changed. Refresh before applying.")}
                let allowed=try LocalPolicy.local.entries()
                guard pending.allSatisfy({allowed[$0]==nil}) else {throw Automatic.Failure("Exceptions changed. Refresh before applying.")}
                try draft.apply(enable:enable)
                if delegated && (!enable || starting) {try LocalPolicy.local.rememberPlayback(restore)}
                if !enable {try LocalPolicy.local.resetAutomaticRestores()}
                try LocalPolicy.local.reconcileDesktop(Set(pending + (try HostRules.active())))
            }
            DispatchQueue.main.async {
                self.busy = false
                switch result {
                case .success:
                    self.load()
                    guard self.snapshot != nil else { return }
                    self.message = enable ? "Protection is on. Reopen apps to clear any ads they already loaded." : "Automatic rules removed."
                case .failure(let error): self.message = error.localizedDescription
                }
            }
        }
    }
}

struct Action: ButtonStyle {
    var primary = false
    @State private var hover = false
    @Environment(\.isEnabled) var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size:13,weight:.semibold))
            .foregroundStyle(primary ? Color.black : Color.white)
            .frame(maxWidth:.infinity,minHeight:37)
            .contentShape(Rectangle())
            .background(primary ? Color(white:0.95) : Color.white.opacity(0.08), in:Capsule())
            .brightness(hover ? 0.07 : 0)
            .opacity(enabled ? (configuration.isPressed ? 0.68 : 1) : 0.43)
            .onHover { hover = $0 }
    }
}

struct ProtectionView: View {
    static let size = CGSize(width:454,height:610)
    @ObservedObject var model: ProtectionController
    @ObservedObject var live = LiveDNS.shared
    private let dim = Color(white:0.68)
    private var names: [String] {
        let query = model.search.lowercased().trimmingCharacters(in:.whitespacesAndNewlines)
        return query.isEmpty ? model.available : model.available.filter { $0.contains(query) }
    }
    private var credits: String {
        guard let url = Bundle.main.url(forResource:"NOTICE", withExtension:"txt"),
              let text = try? String(contentsOf:url,encoding:.utf8) else { return "See NOTICE.txt in the app’s Resources folder." }
        return text
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius:24, style:.continuous)
        VStack(alignment:.leading,spacing:15) {
            HStack(spacing:8) {
                if model.page != 0 {
                    Button { model.page = 0; model.search = "" } label: {
                        Image(systemName:"chevron.left").frame(width:24,height:26)
                    }.accessibilityLabel("Back")
                } else {
                    Image(systemName:"bolt.fill").font(.system(size:19,weight:.bold))
                }
                Text(model.page == 0 ? "Zap Protection" : model.page == 1 ? "Review hosts" : model.page == 3 ? "Live DNS" : model.page == 4 ? "Exceptions" : "Sources and licenses")
                    .font(.system(size:19,weight:.semibold)).tracking(-0.55)
                Spacer()
                if model.page == 0 {
                    Button(action:model.load) { Image(systemName:"arrow.clockwise").frame(width:24,height:26) }
                        .help("Reload active rules").accessibilityLabel("Refresh").keyboardShortcut("r")
                }
                Button(action:model.close) { Image(systemName:"xmark").frame(width:24,height:26) }
                    .accessibilityLabel("Close").keyboardShortcut("w")
            }.buttonStyle(.plain)
            if model.page == 0 { overview }
            else if model.page == 1 { review }
            else if model.page == 3 { DNSPanel() }
            else if model.page == 4 { exceptions }
            else { ScrollView { Text(credits).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) } }
        }.padding(22).frame(width:Self.size.width,height:Self.size.height,alignment:.top)
         .font(.system(size:13)).foregroundStyle(.white).tint(.white).environment(\.colorScheme,.dark)
         .background(RadialGradient(colors:[Color(white:0.115),Color(white:0.037)],center:.topLeading,startRadius:0,endRadius:420),in:shape)
         .overlay(shape.strokeBorder(LinearGradient(colors:[.white.opacity(0.27),.white.opacity(0.09)],startPoint:.top,endPoint:.bottom)))
         .disabled(model.busy)
         .onExitCommand { if model.page == 0 { model.close() } else { model.page = 0; model.search = "" } }
    }

    private var overview: some View {
        VStack(alignment:.leading,spacing:12) {
            HStack(spacing:14) {
                Image(systemName:model.on ? "checkmark.shield.fill" : "shield")
                    .font(.system(size:30,weight:.regular)).frame(width:51,height:51)
                    .background(Color.white.opacity(0.065),in:Circle())
                VStack(alignment:.leading,spacing:3) {
                    Text("Automatic protection").font(.system(size:17,weight:.semibold)).tracking(-0.35)
                    Text(model.snapshot == nil ? "Unavailable" : model.on ? "On  ·  \(model.active.count) hosts blocked" : "Off  ·  \(model.available.count) hosts available").foregroundStyle(dim)
                }
            }.padding(.vertical,3)
            Text("Stop connections to known ad servers before they load in apps using macOS name resolution.")
                .lineSpacing(2).fixedSize(horizontal:false,vertical:true)
            HStack(spacing:8) {
                profile("Standard", model.standard)
                profile("Expanded", model.expanded)
                profile("Maximum", model.maximum)
            }
            VStack(spacing:0) {
                row("network", "Live DNS", live.active ? "On" : live.starting ? "Starting…" : "Off", 3)
                Divider().padding(.leading,42)
                row("checkmark.circle", "Exceptions", String(model.exceptions.count), 4)
                Divider().padding(.leading,42)
                row("list.bullet", "Review hosts", model.selected.count.formatted() + " selected", 1)
                Divider().padding(.leading,42)
                row("doc.text", "Sources and licenses", "", 2)
            }.background(.white.opacity(0.055),in:RoundedRectangle(cornerRadius:14))
                .overlay(RoundedRectangle(cornerRadius:14).strokeBorder(.white.opacity(0.11)))
            Text("Changes the hosts file for all users and stays on after quitting. Maximum may break some services. Undo changes here.")
                .foregroundStyle(dim).font(.system(size:12)).lineSpacing(2).fixedSize(horizontal:false,vertical:true)
            if model.filtersChanged {
                Text("New filters available. Refresh to review the updated hosts.").font(.system(size:12,weight:.medium))
            } else if let message = model.message {
                Text(message).font(.system(size:12,weight:.medium)).lineLimit(3).help(message)
            } else if let skipped = model.snapshot?.skipped, skipped > 0 {
                Text("Skipping \(skipped) existing mappings.").font(.system(size:12)).foregroundStyle(dim)
            }
            Spacer(minLength:0)
            if model.busy {
                HStack { ProgressView().controlSize(.small); Text("Waiting for administrator approval…") }.frame(height:37)
            } else {
                HStack(spacing:9) {
                    if model.on { Button(live.running ? "Remove hosts…" : "Turn off…") { model.apply(false) }.buttonStyle(Action()) }
                    if !model.on || model.changed {
                        Button(model.expanding ? "Expand protection…" : model.on ? "Apply changes…" : "Enable protection…") { model.apply(true) }
                            .buttonStyle(Action(primary:true)).disabled(!model.canApply)
                    } else {
                        Button("Done", action:model.close).buttonStyle(Action(primary:true))
                    }
                }
            }
        }
    }

    private func profile(_ name: String, _ hosts: Set<String>) -> some View {
        let selected = model.selected == hosts && !hosts.isEmpty
        return Button {
            model.selected = hosts
            model.message = nil
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(name).font(.system(size:13,weight:.semibold))
                    Text("\(hosts.count) hosts").lineLimit(1).minimumScaleFactor(0.87).foregroundStyle(dim).font(.system(size:12))
                }
                Spacer()
                Image(systemName:selected ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(selected ? .white : dim)
            }.padding(11).contentShape(Rectangle())
                .background(.white.opacity(selected ? 0.13 : 0.04),in:RoundedRectangle(cornerRadius:13))
                .overlay(RoundedRectangle(cornerRadius:13).strokeBorder(.white.opacity(selected ? 0.46 : 0.1)))
        }.buttonStyle(.plain).disabled(hosts.isEmpty)
         .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func row(_ icon: String, _ name: String, _ summary: String, _ page: Int) -> some View {
        Button { model.page = page } label: {
            HStack(spacing:10) {
                Image(systemName:icon).frame(width:18)
                Text(name).fontWeight(.medium)
                Spacer()
                Text(summary).foregroundStyle(dim).font(.system(size:12))
                Image(systemName:"chevron.right").font(.system(size:10)).foregroundStyle(dim)
            }.padding(.horizontal,13).frame(height:42).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
    private var nextExpiry: Int64? {model.exceptions.values.filter{$0>0}.min()}
    private var exceptions: some View {
        VStack(alignment:.leading,spacing:13) {
            Button(action:model.togglePlayback) {
                HStack {
                    Image(systemName:"play.rectangle")
                    Text("Streaming compatibility")
                    Spacer()
                    Text(model.playback ? "On" : "Off").foregroundStyle(dim)
                    Image(systemName:"chevron.right").font(.system(size:10)).foregroundStyle(dim)
                }.padding(11).background(.white.opacity(0.075),in:RoundedRectangle(cornerRadius:10))
            }.buttonStyle(.plain).disabled(model.snapshot==nil)
            Text("Allow an exact hostname in Live DNS and connected browsers. Other subdomains keep their own rules.")
                .lineSpacing(2).fixedSize(horizontal:false,vertical:true)
            TextField("Hostname",text:$model.draftHost).textFieldStyle(.plain).padding(11)
                .background(.white.opacity(0.075),in:RoundedRectangle(cornerRadius:10))
                .autocorrectionDisabled()
                .onChange(of:model.draftHost) { _,_ in
                    model.exceptionStatus=nil
                    if model.needsApproval(model.normalizedHost) {model.temporary=false}
                }
            HStack {
                Toggle("For one hour",isOn:$model.temporary).toggleStyle(.switch)
                    .disabled(model.needsApproval(model.normalizedHost))
                Spacer()
                Button(model.needsApproval(model.normalizedHost) ? "Allow always…" : "Allow") {
                    model.changeException(model.normalizedHost)
                }.buttonStyle(Action(primary:true)).frame(width:143).disabled(!model.validHost || model.snapshot == nil)
            }
            Text(model.exceptionStatus ?? (model.needsApproval(model.normalizedHost) ?
                 "This system block requires administrator approval to remove and restore. Only permanent exceptions are available." :
                 "Browsers sync within about a minute. Reload affected tabs. Page hiding is separate."))
                .font(.system(size:12)).foregroundStyle(dim).lineSpacing(2).fixedSize(horizontal:false,vertical:true)
            Divider()
            if model.exceptions.isEmpty {
                Text("No exceptions").foregroundStyle(dim)
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:0) {
                        ForEach(model.exceptions.keys.sorted(),id:\.self) { host in
                            HStack {
                                VStack(alignment:.leading,spacing:2) {
                                    Text(host).lineLimit(1).truncationMode(.middle).help(host)
                                    if let until=model.exceptions[host], until>0 {
                                        Text("Until \(Date(timeIntervalSince1970:Double(until)),style:.time)").font(.caption).foregroundStyle(dim)
                                    }
                                }
                                Spacer()
                                Button("Remove") {model.changeException(host,remove:true)}.buttonStyle(.plain)
                            }.frame(minHeight:42)
                        }
                    }
                }
            }
            Button("Done") { model.page=0 }.buttonStyle(Action())
        }
        .task(id:nextExpiry) {
            guard let next=nextExpiry else {return}
            let seconds=max(0.1,min(86400,Double(next)-Date().timeIntervalSince1970+0.2))
            try? await Task.sleep(for:.seconds(seconds))
            if !Task.isCancelled && model.page==4 {model.load()}
        }
    }

    private var review: some View {
        VStack(spacing:12) {
            TextField("Find a hostname",text:$model.search).textFieldStyle(.plain).padding(10)
                .background(.white.opacity(0.075),in:RoundedRectangle(cornerRadius:10))
            HStack {
                Text("\(model.selected.count) selected").foregroundStyle(dim)
                Spacer()
                Button("Select all") { model.selected = model.maximum }
                Button("Clear") { model.selected = [] }
            }.buttonStyle(.plain)
            ScrollView {
                LazyVStack(alignment:.leading,spacing:0) {
                    ForEach(names,id:\.self) { host in
                        Toggle(isOn:Binding(get:{model.selected.contains(host)},set:{yes in
                            if yes { model.selected.insert(host) } else { model.selected.remove(host) }
                        })) {
                            Text(host).font(.system(size:12,design:.monospaced)).lineLimit(1).truncationMode(.middle).help(host)
                        }.toggleStyle(.checkbox).frame(height:29)
                    }
                }
            }
            Button("Done") { model.page = 0; model.search = "" }.buttonStyle(Action(primary:true))
        }
    }
}
