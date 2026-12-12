import SwiftUI

enum AppConfig {
    /// Where the Overhead web app (and its flight-data relay) is hosted. Change it in the app if yours differs.
    static let defaultURL = "https://overhead-plane-alerts.vercel.app"
}

@main
struct OverheadApp: App {
    init() { NotificationBridge.shared.setUp() }

    var body: some Scene {
        WindowGroup {
            RootView()
                #if os(macOS)
                .frame(minWidth: 420, minHeight: 600)
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 1240, height: 900)
        Settings {
            ServerSettingsView(isFirstRun: false).padding(20).frame(width: 480)
        }
        #endif
    }
}

struct RootView: View {
    @AppStorage("serverURL") private var serverURL = AppConfig.defaultURL
    @AppStorage("serverConfirmed") private var confirmed = false
    @State private var loadError: String?
    @State private var showSettings = false
    @State private var reloadToken = 0

    private static let background = Color(red: 11 / 255, green: 18 / 255, blue: 32 / 255)

    var body: some View {
        ZStack {
            Self.background.ignoresSafeArea()
            if !confirmed {
                ServerSettingsView(isFirstRun: true).padding(24).frame(maxWidth: 520)
            } else if let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces)), url.scheme?.hasPrefix("http") == true {
                WebView(url: url, reloadToken: reloadToken, loadError: $loadError)
                    .ignoresSafeArea(edges: .bottom)
                if let loadError {
                    VStack(spacing: 14) {
                        Text("Can't open Overhead").font(.title2.bold())
                        Text(loadError).foregroundStyle(.secondary).multilineTextAlignment(.center)
                        HStack {
                            Button("Try again") { self.loadError = nil; reloadToken += 1 }.buttonStyle(.borderedProminent)
                            Button("Change address") { showSettings = true }.buttonStyle(.bordered)
                        }
                    }
                    .padding(24).frame(maxWidth: 460)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                    .padding()
                }
            } else {
                ServerSettingsView(isFirstRun: true).padding(24).frame(maxWidth: 520)
            }
        }
        .preferredColorScheme(.dark)
        .sheet(isPresented: $showSettings) {
            ServerSettingsView(isFirstRun: false, onDone: { showSettings = false; loadError = nil; reloadToken += 1 })
                .padding(24)
        }
        #if os(iOS)
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }   // keep the radar on screen while watching
        #endif
    }
}

struct ServerSettingsView: View {
    var isFirstRun: Bool
    var onDone: (() -> Void)? = nil
    @AppStorage("serverURL") private var serverURL = AppConfig.defaultURL
    @AppStorage("serverConfirmed") private var confirmed = false
    @State private var draft = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(isFirstRun ? "Welcome to Overhead" : "Overhead address").font(.title2.bold())
            Text("Enter the address of your Overhead web app on Vercel (it also runs the flight-data relay). You can find it on your Vercel project page.")
                .foregroundStyle(.secondary)
            TextField("https://your-project.vercel.app", text: $draft)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.URL)
                #endif
                .onSubmit(save)
            HStack {
                Spacer()
                Button(isFirstRun ? "Open Overhead" : "Save", action: save)
                    .buttonStyle(.borderedProminent)
                    .disabled(URL(string: normalized)?.host == nil)
            }
        }
        .onAppear { draft = serverURL }
    }

    private var normalized: String {
        var s = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty && !s.lowercased().hasPrefix("http") { s = "https://" + s }
        return s
    }

    private func save() {
        guard URL(string: normalized)?.host != nil else { return }
        serverURL = normalized
        confirmed = true
        onDone?()
    }
}

func openExternally(_ url: URL) {
    #if os(iOS)
    UIApplication.shared.open(url)
    #else
    NSWorkspace.shared.open(url)
    #endif
}
