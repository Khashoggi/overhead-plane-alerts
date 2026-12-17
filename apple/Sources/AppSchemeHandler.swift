import Foundation
import WebKit

/// Serves the bundled web app at overhead://app/ and answers its /api/... requests natively.
/// Native networking isn't subject to browser CORS rules, so no relay server (Vercel) is needed.
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    /// The custom URL scheme the web view loads the app from, and the app's base address.
    static let scheme = "overhead"
    static let base = "overhead://app"

    /// Requests the web view hasn't cancelled yet. Replying to a stopped task crashes WebKit,
    /// so every reply checks this set first.
    private var active = Set<ObjectIdentifier>()
    /// Shared session for upstream calls: 10 s timeout, and no HTTP cache, since live
    /// flight data must be fresh (our own short-lived `cache` below handles reuse).
    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 10
        c.httpAdditionalHeaders = ["User-Agent": "Overhead-app/1.0"]
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()
    /// Upstream answers by URL, with when they were fetched; see `get(_:cacheFor:)`.
    private var cache: [String: (time: Date, data: Data)] = [:]

    /// Called by WebKit for every overhead:// request the page makes.
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        active.insert(ObjectIdentifier(task))
        if url.path.hasPrefix("/api/") {
            // Network calls are async; hop back to the main actor to reply, since `active`
            // and `cache` are only touched there.
            Task { @MainActor in
                let (status, body) = await self.api(url)
                self.reply(task, url: url, status: status, mime: "application/json", body: body)
            }
        } else {
            serveFile(task, url: url)
        }
    }

    /// Called when the page cancels a request (navigated away, aborted fetch).
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        active.remove(ObjectIdentifier(task))
    }

    // MARK: bundled files
    /// Serves a file copied into the app bundle (index.html, app.js, JSON data, icons).
    /// Only the file name is used: the bundle is flat, and this can't escape it with "../".
    private func serveFile(_ task: WKURLSchemeTask, url: URL) {
        var name = url.path
        if name.isEmpty || name == "/" { name = "/index.html" }
        let file = (name as NSString).lastPathComponent
        guard let path = Bundle.main.url(forResource: (file as NSString).deletingPathExtension,
                                         withExtension: (file as NSString).pathExtension),
              let data = try? Data(contentsOf: path) else {
            reply(task, url: url, status: 404, mime: "text/plain", body: Data("not found".utf8))
            return
        }
        // Content types for the file kinds the web app uses; WebKit needs these to run scripts.
        let types = ["html": "text/html", "js": "text/javascript", "json": "application/json", "png": "image/png",
                     "svg": "image/svg+xml", "webmanifest": "application/manifest+json", "css": "text/css"]
        reply(task, url: url, status: 200, mime: types[(file as NSString).pathExtension.lowercased()] ?? "application/octet-stream", body: data)
    }

    /// Sends a complete response (headers + body) for a task, unless it was cancelled.
    private func reply(_ task: WKURLSchemeTask, url: URL, status: Int, mime: String, body: Data) {
        guard active.contains(ObjectIdentifier(task)) else { return }   // the page cancelled it
        active.remove(ObjectIdentifier(task))
        let headers = ["Content-Type": mime, "Content-Length": String(body.count),
                       "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"]
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }

    // MARK: API (same paths and answers as the Vercel relay in /api)
    /// Routes an /api/... request to its handler. Every answer is (HTTP status, JSON body).
    private func api(_ url: URL) async -> (Int, Data) {
        // Query string as a dictionary; if a name repeats, the first value wins.
        let q = Dictionary((URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [])
            .map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        switch url.path {
        case "/api/aircraft": return await aircraft(q)
        case "/api/photo": return await photo(q)
        case "/api/imagesearch": return await imageSearch(q)
        case "/api/metar": return await metar(q)
        default: return json(404, ["error": "unknown endpoint"])
        }
    }

    /// Planes within r nm of lat/lon. Tries each public ADS-B feed in turn and returns
    /// {"ac": [...], "source": name}, or 502 with every feed's error if all fail.
    private func aircraft(_ q: [String: String]) async -> (Int, Data) {
        guard let lat = Double(q["lat"] ?? ""), let lon = Double(q["lon"] ?? ""), abs(lat) <= 90, abs(lon) <= 180 else {
            return json(400, ["error": "need lat, lon, r"])
        }
        // Radius in whole nautical miles, clamped to 1...50.
        let r = min(50, max(1, Int((Double(q["r"] ?? "10") ?? 10).rounded(.up))))
        let la = String(format: "%.4f", lat), lo = String(format: "%.4f", lon)
        let sources: [(String, String)] = [
            ("airplanes.live", "https://api.airplanes.live/v2/point/\(la)/\(lo)/\(r)"),
            ("adsb.lol", "https://api.adsb.lol/v2/point/\(la)/\(lo)/\(r)"),
            ("adsb.fi", "https://opendata.adsb.fi/api/v2/lat/\(la)/lon/\(lo)/dist/\(r)"),
        ]
        var errors: [String] = []
        for (name, link) in sources {
            do {
                // Cached 4 s: the app polls often and planes barely move in that time.
                let data = try await get(link, cacheFor: 4)
                let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
                // Feeds name the list either "ac" or "aircraft".
                let ac = obj["ac"] ?? obj["aircraft"] ?? []
                return json(200, ["ac": ac, "source": name])
            } catch {
                errors.append("\(name): \(error.localizedDescription)")
            }
        }
        return json(502, ["error": errors.joined(separator: " · ")])
    }

    /// Plane photo lookup by ICAO hex (and tail number if known) from Planespotters,
    /// or Airport-Data.com when src=airportdata. Inputs are validated before use in a URL.
    private func photo(_ q: [String: String]) async -> (Int, Data) {
        let hex = (q["hex"] ?? "").lowercased(), reg = (q["reg"] ?? "").uppercased()
        guard hex.range(of: "^[0-9a-f]{6}$", options: .regularExpression) != nil,
              reg.isEmpty || reg.range(of: "^[A-Z0-9-]{1,10}$", options: .regularExpression) != nil else {
            return json(400, ["error": "need hex"])
        }
        let link = q["src"] == "airportdata"
            ? "https://airport-data.com/api/ac_thumb.json?m=\(hex.uppercased())&n=1\(reg.isEmpty ? "" : "&r=\(reg)")"
            : "https://api.planespotters.net/pub/photos/hex/\(hex)\(reg.isEmpty ? "" : "?reg=\(reg)")"
        return await passThrough(link, cacheFor: 3600)
    }

    /// Openverse image search by tail number (openly licensed photos), cached for a day.
    private func imageSearch(_ q: [String: String]) async -> (Int, Data) {
        let reg = (q["reg"] ?? "").uppercased()
        guard reg.range(of: "^[A-Z0-9-]{2,10}$", options: .regularExpression) != nil else { return json(400, ["error": "need reg"]) }
        return await passThrough("https://api.openverse.org/v1/images/?q=\(reg)&page_size=10&mature=false", cacheFor: 86400)
    }

    /// Latest weather reports (METARs) from airports within about 1 degree of the point.
    private func metar(_ q: [String: String]) async -> (Int, Data) {
        guard let lat = Double(q["lat"] ?? ""), let lon = Double(q["lon"] ?? "") else { return json(400, ["error": "need lat, lon"]) }
        let box = [lat - 1, lon - 1, lat + 1, lon + 1].map { String(format: "%.2f", $0) }.joined(separator: ",")
        // aviationweather.gov sends an empty body when there are no stations, so answer "[]".
        return await passThrough("https://aviationweather.gov/api/data/metar?bbox=\(box)&format=json", cacheFor: 300, emptyAs: "[]")
    }

    // MARK: helpers
    /// Fetch a URL and hand its body to the page unchanged; network errors become 502 JSON.
    private func passThrough(_ link: String, cacheFor seconds: TimeInterval, emptyAs empty: String? = nil) async -> (Int, Data) {
        do {
            let data = try await get(link, cacheFor: seconds)
            return (200, data.isEmpty ? Data((empty ?? "{}").utf8) : data)
        } catch {
            return json(502, ["error": error.localizedDescription])
        }
    }

    /// GET a URL, reusing a cached copy younger than `seconds`. Non-2xx statuses throw.
    private func get(_ link: String, cacheFor seconds: TimeInterval) async throws -> Data {
        if let hit = cache[link], Date().timeIntervalSince(hit.time) < seconds { return hit.data }
        guard let url = URL(string: link) else { throw URLError(.badURL) }
        let (data, response) = try await session.data(from: url)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            throw NSError(domain: "Overhead", code: code, userInfo: [NSLocalizedDescriptionKey: "HTTP \(code)"])
        }
        cache[link] = (Date(), data)
        // Crude size cap: past 300 entries just start over.
        if cache.count > 300 { cache.removeAll() }
        return data
    }

    /// A JSON error/answer body built from a dictionary, paired with its status code.
    private func json(_ status: Int, _ obj: [String: Any]) -> (Int, Data) {
        (status, (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8))
    }
}
