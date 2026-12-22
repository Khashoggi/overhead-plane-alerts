import SwiftUI
import WebKit

/// Hosts the Overhead web app in a WKWebView and bridges notifications to the native system.
final class WebCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    /// Writes a load error back to RootView so it can show the "Try again" card.
    var loadError: Binding<String?>
    weak var webView: WKWebView?
    /// What is currently loaded, so SwiftUI's frequent updates don't trigger reloads.
    var loadedURL: URL?
    var reloadToken = 0
    /// Serves the bundled app and native /api/* at overhead://app/ (see AppSchemeHandler).
    let schemeHandler = AppSchemeHandler()

    init(loadError: Binding<String?>) { self.loadError = loadError }

    /// Builds the web view: registers the "overhead" message channel the page talks to
    /// native code through, injects the JavaScript shim before any page script runs,
    /// and installs the overhead:// scheme handler.
    func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        let controller = WKUserContentController()
        controller.add(WeakHandler(self), name: "overhead")
        controller.addUserScript(WKUserScript(source: Self.shim(permission: NotificationBridge.shared.status),
                                              injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = controller
        config.setURLSchemeHandler(schemeHandler, forURLScheme: AppSchemeHandler.scheme)
        config.websiteDataStore = .default()          // keeps settings and the alert log between launches
        #if os(iOS)
        config.allowsInlineMediaPlayback = true
        #else
        // Keep watching while the window is closed and only the menu bar item is showing.
        if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        #endif
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        // Same navy as the page, so there's no white flash behind it or when scrolling past the edges.
        let bg = (red: 11.0 / 255, green: 18.0 / 255, blue: 32.0 / 255)
        #if os(iOS)
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: bg.red, green: bg.green, blue: bg.blue, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.underPageBackgroundColor = webView.backgroundColor
        #else
        // macOS has no public isOpaque setter; this private key is the usual way to make it transparent.
        webView.setValue(false, forKey: "drawsBackground")
        webView.underPageBackgroundColor = NSColor(red: bg.red, green: bg.green, blue: bg.blue, alpha: 1)
        #endif
        // Lets Safari's Web Inspector attach to the app for debugging.
        if #available(iOS 16.4, macOS 13.3, *) { webView.isInspectable = true }
        self.webView = webView
        return webView
    }

    /// Load the URL only if it, or the reload token, changed since the last load.
    func load(_ url: URL, token: Int) {
        guard let webView, url != loadedURL || token != reloadToken else { return }
        loadedURL = url
        reloadToken = token
        webView.load(URLRequest(url: url))
    }

    /// Replaces the page's Notification API (not available in an app web view) with native alerts.
    ///
    /// The script also:
    /// - sets `__ovNative` and `__ovRelay` so app.js knows it's in the app and fetches data from overhead://app/api/...
    /// - replaces `navigator.geolocation` with calls to LocationBridge; answers come back via `__ovLocation(id, ...)`
    /// - keeps the notification permission in `perm`, updated from native code via `__ovPerm(value)`
    /// Every call into native code is `post({type: ...})`, handled in userContentController below.
    static func shim(permission: String) -> String {
        """
        (function () {
          var post = function (m) { window.webkit.messageHandlers.overhead.postMessage(m); };
          var perm = "\(permission)", waiters = [];
          window.__ovNative = true;
          window.__ovRelay = "\(AppSchemeHandler.base)";   // flight data, photos and METAR are fetched natively
          window.__ovGlance = function (json) { post({ type: "glance", json: json }); };   // for the widget and menu bar
          // native location (the bundled page isn't a "secure origin" for the browser geolocation API)
          var geoSeq = 0, geoCalls = {};
          window.__ovLocation = function (id, ok, a, b, c) {
            var cb = geoCalls[id]; delete geoCalls[id]; if (!cb) return;
            if (ok) cb.ok({ coords: { latitude: a, longitude: b, accuracy: c }, timestamp: Date.now() });
            else if (cb.err) cb.err({ code: 1, message: a });
          };
          var geo = {
            getCurrentPosition: function (ok, err) { var id = ++geoSeq; geoCalls[id] = { ok: ok, err: err }; post({ type: "location", id: id }); },
            watchPosition: function (ok, err) { this.getCurrentPosition(ok, err); return 0; },
            clearWatch: function () {}
          };
          try { Object.defineProperty(navigator, "geolocation", { value: geo, configurable: true }); } catch (e) {}
          window.__ovPerm = function (p) { perm = p; var w = waiters; waiters = []; w.forEach(function (f) { f(p); }); };
          function OverheadNotification(title, opts) {
            opts = opts || {};
            post({ type: "notify", title: String(title), body: String(opts.body || ""), url: (opts.data && opts.data.url) || "" });
          }
          Object.defineProperty(OverheadNotification, "permission", { get: function () { return perm; } });
          OverheadNotification.requestPermission = function () {
            return new Promise(function (resolve) { waiters.push(resolve); post({ type: "requestPermission" }); });
          };
          window.Notification = OverheadNotification;
        })();
        """
    }

    // MARK: WKScriptMessageHandler
    /// Messages from the page's shim: "notify" shows an alert, "location" fetches a
    /// position and calls back into the page, "requestPermission" asks for notification permission,
    /// "glance" carries the nearest planes and today's count for the widget (iPhone) or menu bar (Mac).
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let m = message.body as? [String: Any], let type = m["type"] as? String else { return }
        switch type {
        case "notify":
            NotificationBridge.shared.notify(title: m["title"] as? String ?? "Overhead",
                                             body: m["body"] as? String ?? "",
                                             url: (m["url"] as? String).flatMap { $0.isEmpty ? nil : $0 })
        case "location":
            let id = m["id"] as? Int ?? 0
            LocationBridge.shared.request { [weak self] result in
                let js: String
                switch result {
                case .success(let loc):
                    js = "window.__ovLocation(\(id), true, \(loc.coordinate.latitude), \(loc.coordinate.longitude), \(loc.horizontalAccuracy))"
                case .failure(let error):
                    // The error text goes inside a single-quoted JS string, so strip backslashes and
                    // swap straight quotes for curly ones to keep the script valid.
                    let text = error.localizedDescription.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "'", with: "’")
                    js = "window.__ovLocation(\(id), false, '\(text)')"
                }
                self?.webView?.evaluateJavaScript(js)
            }
        case "requestPermission":
            NotificationBridge.shared.requestPermission { [weak self] value in
                self?.webView?.evaluateJavaScript("window.__ovPerm && window.__ovPerm('\(value)')")
            }
        case "glance":
            guard let json = m["json"] as? String, let glance = Glance(json: json) else { return }
            #if os(iOS)
            WidgetBridge.update(glance)
            #else
            MenuBarModel.shared.glance = glance
            #endif
        default: break
        }
    }

    // MARK: WKNavigationDelegate
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // Links to other sites (Planespotters, flight maps, credits) open in the browser.
        if action.navigationType == .linkActivated, let url = action.request.url, url.scheme != AppSchemeHandler.scheme {
            openExternally(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    /// Page loaded: clear any old error and tell the page the current notification permission
    /// (it may have changed in Settings while the app was in the background).
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadError.wrappedValue = nil
        NotificationBridge.shared.refresh { value in
            webView.evaluateJavaScript("window.__ovPerm && window.__ovPerm('\(value)')")
        }
    }

    /// The page couldn't start loading at all (e.g. a missing bundled file).
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadError.wrappedValue = error.localizedDescription
    }

    /// The page failed part-way; a cancelled load (from a quick reload) isn't a real error.
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { loadError.wrappedValue = error.localizedDescription }
    }

    // MARK: WKUIDelegate: target=_blank links open in the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openExternally(url) }
        return nil
    }
}

/// Avoids the retain cycle between WKUserContentController and its message handler.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        target?.userContentController(c, didReceive: m)
    }
}

#if os(iOS)
/// SwiftUI wrapper for iPhone/iPad. The coordinator owns the WKWebView; SwiftUI calls
/// update whenever RootView changes, and load() ignores calls that change nothing.
struct WebView: UIViewRepresentable {
    let url: URL
    let reloadToken: Int
    @Binding var loadError: String?
    func makeCoordinator() -> WebCoordinator { WebCoordinator(loadError: $loadError) }
    func makeUIView(context: Context) -> WKWebView {
        let view = context.coordinator.makeWebView()
        context.coordinator.load(url, token: reloadToken)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) { context.coordinator.load(url, token: reloadToken) }
}
#else
/// The same wrapper for the Mac (AppKit's NSView instead of UIKit's UIView). The web view itself
/// belongs to MacWebHost, so it keeps watching after this view's window is closed.
struct WebView: NSViewRepresentable {
    let url: URL
    let reloadToken: Int
    @Binding var loadError: String?
    func makeCoordinator() -> WebCoordinator {
        let coordinator = MacWebHost.shared.coordinator
        coordinator.loadError = $loadError
        return coordinator
    }
    func makeNSView(context: Context) -> NSView {
        // A reopened window starts counting reloads from zero again; that isn't a request to reload.
        if context.coordinator.loadedURL != nil { context.coordinator.reloadToken = reloadToken }
        let container = WebContainer()
        container.show(MacWebHost.shared.webView)
        context.coordinator.load(url, token: reloadToken)
        return container
    }
    func updateNSView(_ view: NSView, context: Context) { context.coordinator.load(url, token: reloadToken) }
}
#endif
