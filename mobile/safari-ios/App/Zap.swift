import SwiftUI
import SafariServices

@main
struct Zap: App {
    var body: some Scene {
        WindowGroup {
            Protection()
                .preferredColorScheme(.dark)
                .tint(.white)
        }
    }
}

private struct Protection: View {
    @Environment(\.scenePhase) private var phase
    @State private var enabled: Bool?
    @State private var busy = false
    @State private var message: String?
    @State private var showSources = false

    // The host and the extension share a base ID, even after personal signing.
    private let identifier = (Bundle.main.bundleIdentifier ?? "") + ".rules"
    private static let plugin = Bundle.main.builtInPlugInsURL?.appendingPathComponent("ZapRules.appex")
    private static let ruleCount: Int? = {
        guard let file = plugin?.appendingPathComponent("rule-count.txt"),
              let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        return Int(text)
    }()

    private func update(reload: Bool = false) {
        guard !busy else { return }
        busy = true
        message = nil
        SFContentBlockerManager.getStateOfContentBlocker(withIdentifier: identifier) { state, error in
            DispatchQueue.main.async {
                guard error == nil, let state else {
                    enabled = nil
                    message = "Safari couldn’t confirm the extension status. Check Safari settings and try again."
                    busy = false
                    return
                }
                enabled = state.isEnabled
                guard reload && state.isEnabled else {
                    busy = false
                    return
                }
                SFContentBlockerManager.reloadContentBlocker(withIdentifier: identifier) { failure in
                    DispatchQueue.main.async {
                        message = failure == nil ? "Rules reloaded. Refresh any open tabs."
                                                 : "Safari couldn’t reload the rules. Try again."
                        busy = false
                    }
                }
            }
        }
    }

    private var status: String {
        guard let enabled else { return busy ? "Checking…" : "Status unavailable" }
        return enabled ? "Enabled" : "Disabled"
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Label("Zap", systemImage: "bolt.fill")
                    .font(.largeTitle.bold())
                    .labelStyle(.titleAndIcon)
                VStack(alignment: .leading, spacing: 18) {
                    HStack {
                        Image(systemName: enabled == true ? "checkmark.shield.fill" : "shield")
                            .font(.title)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 3) {
                            Text("Zap Rules").foregroundStyle(.secondary)
                            Text(status).font(.title2.weight(.semibold))
                        }
                        Spacer()
                        if busy { ProgressView().tint(.white) }
                    }
                    Divider()
                    if let count = Self.ruleCount {
                        LabeledContent("Bundled rules", value: count.formatted())
                            .monospacedDigit()
                    }
                    if enabled == true {
                        Text("Safari blocks matching requests and hides common ad spaces on websites.")
                    } else {
                        Text("Open Settings → Apps → Safari → Extensions and turn on Zap Rules. On iOS 17, open Safari directly in Settings.")
                    }
                }
                .padding(22)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(LinearGradient(colors: [Color(white: 0.12), Color(white: 0.055)],
                                           startPoint: .topLeading, endPoint: .bottomTrailing),
                            in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).stroke(.white.opacity(0.12)))
                Button {
                    update(reload: enabled == true)
                } label: {
                    Label(enabled == true ? "Reload rules" : "Check status", systemImage: "arrow.clockwise")
                        .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 10)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .foregroundStyle(.black)
                .disabled(busy)
                if let message { Text(message).font(.subheadline) }
                VStack(alignment: .leading, spacing: 10) {
                    Label("Zap Web", systemImage: "safari")
                        .font(.title3.weight(.semibold))
                    Text("In Safari extension settings, enable Zap Web and allow access to sites you want it to clean up.")
                    Text("Use the Safari page menu → Zap Web for privacy, reader, element picker and video settings.")
                        .foregroundStyle(.secondary)
                }
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
                Button {
                    showSources = true
                } label: {
                    HStack {
                        Text("Filter sources and licenses")
                        Spacer()
                        Image(systemName: "chevron.right").font(.footnote)
                    }
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 32)
            .frame(maxWidth: 540)
            .frame(maxWidth: .infinity)
        }
        .background(Color.black.ignoresSafeArea())
        .onAppear { update() }
        .onChange(of: phase) { if phase == .active { update() } }
        .sheet(isPresented: $showSources) {
            NavigationStack {
                ScrollView {
                    let file = Self.plugin?.appendingPathComponent("NOTICE.txt")
                    let text = file.flatMap { try? String(contentsOf: $0, encoding: .utf8) }
                    Text(verbatim: text ?? "Filter credits unavailable.")
                        .font(.callout).textSelection(.enabled).padding()
                }
                .navigationTitle("Filter sources")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { showSources = false }
                    }
                }
            }
        }
    }
}
