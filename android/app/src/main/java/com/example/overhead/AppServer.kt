package com.example.overhead

import android.content.res.AssetManager
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Serves the bundled web app at https://appassets.androidplatform.net/ and answers its /api/... requests
 * natively. Native networking isn't subject to browser CORS rules, so no relay server (Vercel) is needed.
 * The answers match the Vercel relay in /api and the iOS/Mac app's AppSchemeHandler.
 */
class AppServer(private val assets: AssetManager) {
    companion object {
        const val HOST = "appassets.androidplatform.net"   // reserved for apps; a secure origin, so geolocation works
        const val BASE = "https://$HOST"
        // Sent to the data feeds so their operators can tell what's calling them.
        private const val UA = "Overhead-app/1.0 (Android)"
        // Content types for the file kinds the web app uses; WebView needs these to run scripts.
        private val TYPES = mapOf(
            "html" to "text/html", "js" to "text/javascript", "json" to "application/json", "png" to "image/png",
            "svg" to "image/svg+xml", "webmanifest" to "application/manifest+json", "css" to "text/css",
        )

        /**
         * Runs before app.js: marks the page as the native app and maps the Notification API onto Android alerts.
         * It also sets __ovNative/__ovRelay so app.js fetches data from this server, and replaces
         * navigator.geolocation with calls to the native locator (MainActivity.locate); answers come
         * back through window.__ovLocation(id, ...). Notification permission answers come back through
         * window.__ovPerm(value). `A` is the "OverheadAndroid" JavaScript interface (MainActivity.Bridge).
         */
        private const val SHIM = """
(function () {
  var A = window.OverheadAndroid; if (!A) return;
  window.__ovNative = true;
  window.__ovRelay = location.origin;   // flight data, photos and METAR are fetched natively
  // native location: Android's location services directly, which is more dependable than the WebView's own
  var geoSeq = 0, geoCalls = {};
  window.__ovLocation = function (id, ok, a, b, c) {
    var cb = geoCalls[id]; delete geoCalls[id]; if (!cb) return;
    if (ok) cb.ok({ coords: { latitude: a, longitude: b, accuracy: c }, timestamp: Date.now() });
    else if (cb.err) cb.err({ code: 1, message: a });
  };
  var geo = {
    getCurrentPosition: function (ok, err) { var id = ++geoSeq; geoCalls[id] = { ok: ok, err: err }; A.locate(id); },
    watchPosition: function (ok, err) { this.getCurrentPosition(ok, err); return 0; },
    clearWatch: function () {}
  };
  try { Object.defineProperty(navigator, "geolocation", { value: geo, configurable: true }); } catch (e) {}
  var waiters = [];
  window.__ovPerm = function (p) { var w = waiters; waiters = []; w.forEach(function (f) { f(p); }); };
  function OverheadNotification(title, opts) {
    opts = opts || {};
    A.notify(String(title), String(opts.body || ""), String((opts.data && opts.data.url) || ""));
  }
  Object.defineProperty(OverheadNotification, "permission", { get: function () { return A.permission(); } });
  OverheadNotification.requestPermission = function () {
    return new Promise(function (resolve) { waiters.push(resolve); A.requestPermission(); });
  };
  window.Notification = OverheadNotification;
  // speech, sharing and the compass (app.js uses these instead of the browser's versions)
  window.__ovSpeak = function (text) { A.speak(String(text)); };
  window.__ovShare = function (name, mime, base64) { A.share(String(name), String(mime), String(base64)); };
  if (A.hasMotion()) {
    window.__ovMotionStart = function (lat, lon) { A.motionStart(lat, lon); };
    window.__ovMotionStop = function () { A.motionStop(); };
  }
})();
"""
    }

    /** Upstream answers by URL with the time they were fetched (milliseconds); see get(). */
    private val cache = LinkedHashMap<String, Pair<Long, ByteArray>>()

    /** Called by the WebView for every request. Returns null for other hosts so the WebView
     *  loads them normally; answers everything on our own host. Runs on a WebView background
     *  thread, so blocking network calls here are fine. */
    fun handle(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (url.host != HOST) return null
        val path = url.path.orEmpty()
        return when {
            path.startsWith("/api/") -> api(url).let { (status, body) -> respond(status, "application/json", body) }
            // The shim script is served from memory and referenced from index.html (see file()).
            path == "/__native.js" -> respond(200, "text/javascript", SHIM.toByteArray())
            else -> file(path)
        }
    }

    // MARK: bundled files
    /** Serves a file from the APK's assets/web/ folder (copied there at build time). */
    private fun file(rawPath: String): WebResourceResponse {
        val path = if (rawPath.isEmpty() || rawPath == "/") "/index.html" else rawPath
        val name = path.trimStart('/')
        // Refuse paths that try to climb out of the web folder.
        if (name.contains("..")) return respond(404, "text/plain", "not found".toByteArray())
        val data = try {
            assets.open("web/$name").use { it.readBytes() }
        } catch (e: IOException) {
            return respond(404, "text/plain", "not found".toByteArray())
        }
        val body = if (name == "index.html") {
            // Load the native shim before anything else on the page.
            String(data).replaceFirst("<head>", "<head>\n<script src=\"/__native.js\"></script>").toByteArray()
        } else data
        val type = TYPES[name.substringAfterLast('.', "").lowercase()] ?: "application/octet-stream"
        return respond(200, type, body)
    }

    /** Wraps a body as a WebView response. no-store so live data is never cached by the WebView. */
    private fun respond(status: Int, mime: String, body: ByteArray): WebResourceResponse {
        val reason = when (status) { 200 -> "OK"; 400 -> "Bad Request"; 404 -> "Not Found"; else -> "Bad Gateway" }
        val headers = mapOf("Cache-Control" to "no-store", "Access-Control-Allow-Origin" to "*")
        return WebResourceResponse(mime, "utf-8", status, reason, headers, ByteArrayInputStream(body))
    }

    // MARK: API
    /** Routes an /api/... request to its handler. Every answer is (HTTP status, JSON bytes). */
    private fun api(url: Uri): Pair<Int, ByteArray> = when (url.path) {
        "/api/aircraft" -> aircraft(url)
        "/api/photo" -> photo(url)
        "/api/imagesearch" -> imageSearch(url)
        "/api/metar" -> metar(url)
        else -> error(404, "unknown endpoint")
    }

    /** Planes within r nm of lat/lon. Tries each public ADS-B feed in turn and returns
     *  {"ac": [...], "source": name}, or 502 with every feed's error if all fail. */
    private fun aircraft(url: Uri): Pair<Int, ByteArray> {
        val lat = url.getQueryParameter("lat")?.toDoubleOrNull()
        val lon = url.getQueryParameter("lon")?.toDoubleOrNull()
        if (lat == null || lon == null || kotlin.math.abs(lat) > 90 || kotlin.math.abs(lon) > 180) {
            return error(400, "need lat, lon, r")
        }
        // Radius in whole nautical miles, clamped to 1..50.
        val r = kotlin.math.ceil(url.getQueryParameter("r")?.toDoubleOrNull() ?: 10.0).toInt().coerceIn(1, 50)
        // Locale.US so the decimal separator is always "." (some locales would write "34,0500").
        val la = "%.4f".format(java.util.Locale.US, lat)
        val lo = "%.4f".format(java.util.Locale.US, lon)
        val sources = listOf(
            "airplanes.live" to "https://api.airplanes.live/v2/point/$la/$lo/$r",
            "adsb.lol" to "https://api.adsb.lol/v2/point/$la/$lo/$r",
            "adsb.fi" to "https://opendata.adsb.fi/api/v2/lat/$la/lon/$lo/dist/$r",
        )
        val errors = mutableListOf<String>()
        for ((name, link) in sources) {
            try {
                // Cached 4 s: the app polls often and planes barely move in that time.
                val obj = JSONObject(String(get(link, 4)))
                // Feeds name the list either "ac" or "aircraft".
                val ac = obj.optJSONArray("ac") ?: obj.optJSONArray("aircraft") ?: JSONArray()
                return 200 to JSONObject().put("ac", ac).put("source", name).toString().toByteArray()
            } catch (e: Exception) {
                errors.add("$name: ${describe(e)}")
            }
        }
        return error(502, errors.joinToString(" · "))
    }

    /** Plane photo lookup by ICAO hex (and tail number if known) from Planespotters, or
     *  Airport-Data.com when src=airportdata. Inputs are validated before use in a URL. */
    private fun photo(url: Uri): Pair<Int, ByteArray> {
        val hex = url.getQueryParameter("hex").orEmpty().lowercase()
        val reg = url.getQueryParameter("reg").orEmpty().uppercase()
        if (!Regex("^[0-9a-f]{6}$").matches(hex) || (reg.isNotEmpty() && !Regex("^[A-Z0-9-]{1,10}$").matches(reg))) {
            return error(400, "need hex")
        }
        val link = if (url.getQueryParameter("src") == "airportdata")
            "https://airport-data.com/api/ac_thumb.json?m=${hex.uppercase()}&n=1${if (reg.isEmpty()) "" else "&r=$reg"}"
        else
            "https://api.planespotters.net/pub/photos/hex/$hex${if (reg.isEmpty()) "" else "?reg=$reg"}"
        return passThrough(link, 3600)
    }

    /** Openverse image search by tail number (openly licensed photos), cached for a day. */
    private fun imageSearch(url: Uri): Pair<Int, ByteArray> {
        val reg = url.getQueryParameter("reg").orEmpty().uppercase()
        if (!Regex("^[A-Z0-9-]{2,10}$").matches(reg)) return error(400, "need reg")
        return passThrough("https://api.openverse.org/v1/images/?q=$reg&page_size=10&mature=false", 86400)
    }

    /** Latest weather reports (METARs) from airports within about 1 degree of the point. */
    private fun metar(url: Uri): Pair<Int, ByteArray> {
        val lat = url.getQueryParameter("lat")?.toDoubleOrNull()
        val lon = url.getQueryParameter("lon")?.toDoubleOrNull()
        if (lat == null || lon == null) return error(400, "need lat, lon")
        val box = listOf(lat - 1, lon - 1, lat + 1, lon + 1).joinToString(",") { "%.2f".format(java.util.Locale.US, it) }
        // aviationweather.gov sends no body when there are no stations, so answer "[]".
        return passThrough("https://aviationweather.gov/api/data/metar?bbox=$box&format=json", 300, empty = "[]")
    }

    // MARK: helpers
    /** Fetch a URL and hand its body to the page unchanged; failures become a 502 JSON error. */
    private fun passThrough(link: String, cacheSeconds: Int, empty: String = "{}"): Pair<Int, ByteArray> = try {
        val data = get(link, cacheSeconds)
        200 to (if (data.isEmpty()) empty.toByteArray() else data)
    } catch (e: Exception) {
        error(502, describe(e))
    }

    /** GET a URL, reusing a cached copy younger than cacheSeconds. Non-2xx statuses throw.
     *  The cache is shared across WebView threads, hence the synchronized blocks. */
    private fun get(link: String, cacheSeconds: Int): ByteArray {
        val now = System.currentTimeMillis()
        synchronized(cache) {
            cache[link]?.let { (time, data) -> if (now - time < cacheSeconds * 1000L) return data }
        }
        val conn = URL(link).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 8000
            conn.readTimeout = 10000
            conn.setRequestProperty("User-Agent", UA)
            conn.setRequestProperty("Accept", "application/json")
            val code = conn.responseCode
            if (code !in 200..299) throw IOException("HTTP $code")
            val data = if (code == 204) ByteArray(0) else conn.inputStream.use { it.readBytes() }
            synchronized(cache) {
                // Crude size cap: past 300 entries just start over.
                if (cache.size > 300) cache.clear()
                cache[link] = now to data
            }
            return data
        } finally {
            conn.disconnect()
        }
    }

    /** A readable error message, falling back to the exception's class name when it has none. */
    private fun describe(e: Exception) = e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName

    /** A {"error": message} JSON body paired with its status code. */
    private fun error(status: Int, message: String) = status to JSONObject().put("error", message).toString().toByteArray()
}
