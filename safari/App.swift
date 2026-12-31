import SwiftUI
import SafariServices

@main
enum SafariEntry {
    @MainActor static func main() {
        if CommandLine.arguments.dropFirst().elementsEqual(["--reload-rules"]) {
            // Direct invocation by the desktop app. Never activate a window,
            // change Safari permissions or force-enable an extension.
            let id = "personal.zap.safari.rules"
            SFContentBlockerManager.getStateOfContentBlocker(withIdentifier:id) { state,error in
                guard error == nil else {exit(1)}
                guard state?.isEnabled == true else {exit(2)}
                SFContentBlockerManager.reloadContentBlocker(withIdentifier:id) { result in
                    exit(result == nil ? 0 : 1)
                }
            }
            DispatchQueue.main.asyncAfter(deadline:.now()+120) { exit(3) }
            dispatchMain()
        }
        SafariApp.main()
    }
}

struct SafariApp: App {
    var body: some Scene {
        Window("Zap for Safari", id:"status") {
            SafariPanel().preferredColorScheme(.dark)
        }.windowResizability(.contentSize).windowStyle(.hiddenTitleBar)
    }
}

struct SafariPanel: View {
    private let identifier = "personal.zap.safari.rules"
    private let youtubeIdentifier = "personal.zap.safari.youtube"
    @State private var message = "Checking…"
    @State private var youtubeMessage = "Checking…"
    @State private var youtubeEnabled = false
    @State private var waiting = false
    @State private var enabled = false
    @State private var showNotice = false
    private func check(reload: Bool) {
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier:youtubeIdentifier) { state, error in
            DispatchQueue.main.async {
                youtubeEnabled = state?.isEnabled == true
                youtubeMessage = youtubeEnabled ? "Enabled in Safari" : error == nil ? "Disabled in Safari" : "Awaiting registration"
            }
        }
        guard !waiting else { return }
        waiting = true
        message = reload ? "Loading rules…" : "Checking…"
        SFContentBlockerManager.getStateOfContentBlocker(withIdentifier:identifier) { state, error in
            DispatchQueue.main.async {
                enabled = state?.isEnabled == true
                guard enabled && reload else {
                    waiting = false
                    message = enabled ? "Enabled in Safari" : error == nil ? "Disabled in Safari" : "Awaiting registration"
                    return
                }
                SFContentBlockerManager.reloadContentBlocker(withIdentifier:identifier) { failure in
                    DispatchQueue.main.async {
                        waiting = false
                        message = failure == nil ? "Rules reloaded" : "Reload failed"
                    }
                }
            }
        }
    }

    private func status(_ name: String, _ active: Bool, _ state: String) -> some View {
        HStack {
            Label(name, systemImage:active ? "checkmark.shield.fill" : "shield")
                .font(.system(size:14,weight:.medium))
            Spacer()
            Text(state).font(.system(size:12)).foregroundStyle(.secondary)
        }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:17) {
            Label("Zap for Safari",systemImage:"bolt.fill").font(.system(size:21,weight:.semibold))
            VStack(spacing:12) {
                status("Zap for Safari", enabled, message)
                Divider()
                status("Zap for YouTube", youtubeEnabled, youtubeMessage)
            }.padding(14).background(.white.opacity(0.065),in:RoundedRectangle(cornerRadius:14))
            if showNotice {
                ScrollView {
                    Text((try? String(contentsOf:Bundle.main.url(forResource:"NOTICE",withExtension:"txt")!,encoding:.utf8)) ?? "See NOTICE.txt in the archive.")
                        .font(.system(size:12)).textSelection(.enabled)
                }.frame(height:124)
            } else {
                Text("Each time Safari starts, select Allow unsigned extensions in Developer settings. Enable both extensions, allow Zap for YouTube on the listed sites you use, then reload videos.")
                    .font(.system(size:13)).foregroundStyle(Color(white:0.77)).lineSpacing(2).fixedSize(horizontal:false,vertical:true)
                Text("Choose YouTube skips in Zap to control paid sponsorships and creator promotions. In Safari, open Zap for YouTube and select Allow SponsorBlock if prompted.")
                    .font(.system(size:13)).foregroundStyle(Color(white:0.77)).lineSpacing(2).fixedSize(horizontal:false,vertical:true)
                Button {
                    SFSafariApplication.showPreferencesForExtension(withIdentifier:youtubeIdentifier) { error in
                        if error != nil {
                            DispatchQueue.main.async { youtubeMessage = "Open Safari Settings" }
                        }
                    }
                } label: {
                    Label("Safari Extensions",systemImage:"arrow.up.forward.square")
                }.buttonStyle(.plain).fontWeight(.medium)
            }
            HStack {
                Button(showNotice ? "Setup" : "Sources and licenses") { showNotice.toggle() }.buttonStyle(.plain)
                Spacer()
                Button(enabled ? "Reload rules" : "Check status") { check(reload:enabled) }
                    .buttonStyle(.plain).fontWeight(.medium).padding(.horizontal,15).frame(height:34)
                    .foregroundStyle(.black).background(.white,in:Capsule()).disabled(waiting)
            }
        }.padding(24).frame(width:380,alignment:.leading).background(Color(white:0.045))
        .onAppear { check(reload:false) }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.didBecomeActiveNotification)) { _ in check(reload:false) }
    }
}
