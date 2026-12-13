import SwiftUI

@main
struct OverheadApp: App {
    init() { NotificationBridge.shared.setUp() }

    var body: some Scene {
        #if os(macOS)
        WindowGroup {
            RootView().frame(minWidth: 420, minHeight: 600)
        }
        .defaultSize(width: 1240, height: 900)
        #else
        WindowGroup {
            RootView()
        }
        #endif
    }
}

/// The web app is bundled inside the app and served natively, so nothing needs hosting.
struct RootView: View {
    @State private var loadError: String?
    @State private var reloadToken = 0

    private static let appURL = URL(string: AppSchemeHandler.base + "/index.html")!
    private static let background = Color(red: 11 / 255, green: 18 / 255, blue: 32 / 255)

    var body: some View {
        ZStack {
            Self.background.ignoresSafeArea()
            WebView(url: Self.appURL, reloadToken: reloadToken, loadError: $loadError)
                .ignoresSafeArea(edges: .bottom)
            if let loadError {
                VStack(spacing: 14) {
                    Text("Something went wrong").font(.title2.bold())
                    Text(loadError).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    Button("Try again") { self.loadError = nil; reloadToken += 1 }.buttonStyle(.borderedProminent)
                }
                .padding(24).frame(maxWidth: 460)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
                .padding()
            }
        }
        .preferredColorScheme(.dark)
        #if os(iOS)
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }   // keep the radar on screen while watching
        #endif
    }
}

func openExternally(_ url: URL) {
    #if os(iOS)
    UIApplication.shared.open(url)
    #else
    NSWorkspace.shared.open(url)
    #endif
}
