#if os(macOS)
import SwiftUI
import WebKit

/// The Mac menu bar item: the nearest plane beside the clock, with a panel of details.
/// Closing the window leaves the app watching from the menu bar, without a Dock icon.
final class MenuBarModel: ObservableObject {
    static let shared = MenuBarModel()
    /// The page's latest summary; nil until its first update.
    @Published var glance: Glance?
}

/// Owns the Mac's one web view, so the watch outlives the window that shows it.
final class MacWebHost {
    static let shared = MacWebHost()
    let coordinator = WebCoordinator(loadError: .constant(nil))
    private(set) lazy var webView = coordinator.makeWebView()
    private var timer: Timer?
    private var activity: NSObjectProtocol?

    /// Stop macOS from napping the app or holding back the page's timers while no window is open.
    func keepWatching() {
        activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep,
                                                         reason: "Watching for planes")
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            self?.webView.evaluateJavaScript("window.__ovTick && window.__ovTick()")
        }
    }
}

/// Holds the web view inside the window, and tells the app delegate which window that is.
final class WebContainer: NSView {
    func show(_ webView: WKWebView) {
        webView.frame = bounds
        webView.autoresizingMask = [.width, .height]
        addSubview(webView)
    }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window { MacAppDelegate.current?.mainWindow = window }
    }
}

final class MacAppDelegate: NSObject, NSApplicationDelegate {
    static let windowID = "main"
    static let menuBarKey = "showInMenuBar"
    /// SwiftUI puts its own object in NSApp.delegate, so keep a way to reach this one.
    private(set) static weak var current: MacAppDelegate?
    weak var mainWindow: NSWindow?

    private var inMenuBar: Bool { UserDefaults.standard.object(forKey: Self.menuBarKey) as? Bool ?? true }

    override init() {
        super.init()
        Self.current = self
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        MacWebHost.shared.keepWatching()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(windowWillClose), name: NSWindow.willCloseNotification, object: nil)
        center.addObserver(self, selector: #selector(windowDidBecomeKey), name: NSWindow.didBecomeKeyNotification, object: nil)
        center.addObserver(self, selector: #selector(settingsChanged), name: UserDefaults.didChangeNotification, object: nil)
    }

    /// With the menu bar item on, closing the window keeps the watch going; with it off, it quits.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !inMenuBar }

    @objc private func windowWillClose(_ note: Notification) {
        if inMenuBar, let window = note.object as? NSWindow, window === mainWindow { NSApp.setActivationPolicy(.accessory) }
    }
    @objc private func windowDidBecomeKey(_ note: Notification) {
        if let window = note.object as? NSWindow, window === mainWindow { showDockIcon() }
    }
    /// If the menu bar item is removed while the window is closed, bring back the Dock icon so
    /// there's still a way to reach the app.
    @objc private func settingsChanged() {
        DispatchQueue.main.async { if !self.inMenuBar { self.showDockIcon() } }
    }
    private func showDockIcon() {
        if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
    }
}

/// What sits in the menu bar: a plane, then the nearest one's name, distance and direction.
struct MenuBarLabel: View {
    @ObservedObject private var model = MenuBarModel.shared
    var body: some View {
        let nearest = model.glance?.near.first
        HStack {
            Image(systemName: nearest?.overhead == true ? "airplane.circle.fill" : "airplane")
            if let nearest { Text("\(nearest.name) \(nearest.place)") }
        }
        .accessibilityLabel(nearest.map { "Overhead, nearest plane \($0.name), \($0.place)" } ?? "Overhead")
    }
}

/// The panel that opens from the menu bar item.
struct MenuBarPanel: View {
    @ObservedObject private var model = MenuBarModel.shared
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let nearest = model.glance?.near.first {
                HStack(alignment: .firstTextBaseline) {
                    Text(nearest.name).font(.title2.bold())
                    if nearest.overhead {
                        Text("OVERHEAD").font(.caption2.bold()).padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color.accentColor.opacity(0.25), in: Capsule())
                    }
                    Spacer()
                    Text(nearest.place).monospacedDigit()
                }
                Text("\(nearest.kind) · \(nearest.alt)").foregroundStyle(.secondary)
                if let url = URL(string: nearest.link) {
                    Button("Show on live map") { openExternally(url) }.buttonStyle(.link)
                }
                ForEach(Array((model.glance?.near ?? []).dropFirst().enumerated()), id: \.offset) { _, plane in
                    HStack {
                        Text(plane.name)
                        Text(plane.alt).foregroundStyle(.secondary)
                        Spacer()
                        Text(plane.place).monospacedDigit().foregroundStyle(.secondary)
                    }
                    .font(.callout)
                }
            } else {
                Text(emptyText).foregroundStyle(.secondary)
            }
            Divider()
            if let glance = model.glance {
                HStack {
                    Text("Overhead today")
                    Spacer()
                    Text("\(glance.count(on: Date()) ?? 0)").bold().monospacedDigit()
                }
                if let last = glance.last {
                    HStack {
                        Text("Last overhead")
                        Spacer()
                        Text("\(last.name), \(last.date.short(asOf: Date()))").foregroundStyle(.secondary)
                    }
                }
                Divider()
            }
            HStack {
                Button("Open Overhead") {
                    dismiss()   // the panel would otherwise stay open over the window
                    NSApp.setActivationPolicy(.regular)
                    openWindow(id: MacAppDelegate.windowID)
                    NSApp.activate(ignoringOtherApps: true)
                }
                Spacer()
                Button("Quit") { NSApp.terminate(nil) }
            }
        }
        .padding(14)
        .frame(width: 320)
    }

    private var emptyText: String {
        switch model.glance?.state {
        case "live": return "No planes in range right now."
        case "paused": return "Paused. Open Overhead to start watching."
        case "error": return "Can't reach flight data. Trying again."
        default: return "Starting. If this stays, open Overhead and set your location."
        }
    }
}
#endif
