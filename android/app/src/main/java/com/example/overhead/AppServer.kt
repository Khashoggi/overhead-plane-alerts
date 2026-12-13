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
        private const val UA = "Overhead-app/1.0 (Android)"
        private val TYPES = mapOf(
            "html" to "text/html", "js" to "text/javascript", "json" to "application/json", "png" to "image/png",
            "svg" to "image/svg+xml", "webmanifest" to "application/manifest+json", "css" to "text/css",
        )

        /** Runs before app.js: marks the page as the native app and maps the Notification API onto Android alerts. */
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
})();
"""
    }

    private val cache = LinkedHashMap<String, Pair<Long, ByteArray>>()

    fun handle(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (url.host != HOST) return null
        val path = url.path.orEmpty()
        return when {
            path.startsWith("/api/") -> api(url).let { (status, body) -> respond(status, "application/json", body) }
            path == "/__native.js" -> respond(200, "text/javascript", SHIM.toByteArray())
            else -> file(path)
        }
    }

    // MARK: bundled files
    private fun file(rawPath: String): WebResourceResponse {
        val path = if (rawPath.isEmpty() || rawPath == "/") "/index.html" else rawPath
        val name = path.trimStart('/')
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

    private fun respond(status: Int, mime: String, body: ByteArray): WebResourceResponse {
        val reason = when (status) { 200 -> "OK"; 400 -> "Bad Request"; 404 -> "Not Found"; else -> "Bad Gateway" }
        val headers = mapOf("Cache-Control" to "no-store", "Access-Control-Allow-Origin" to "*")
        return WebResourceResponse(mime, "utf-8", status, reason, headers, ByteArrayInputStream(body))
    }

    // MARK: API
    private fun api(url: Uri): Pair<Int, ByteArray> = when (url.path) {
        "/api/aircraft" -> aircraft(url)
        "/api/photo" -> photo(url)
        "/api/imagesearch" -> imageSearch(url)
        "/api/metar" -> metar(url)
        else -> error(404, "unknown endpoint")
    }

    private fun aircraft(url: Uri): Pair<Int, ByteArray> {
        val lat = url.getQueryParameter("lat")?.toDoubleOrNull()
        val lon = url.getQueryParameter("lon")?.toDoubleOrNull()
        if (lat == null || lon == null || kotlin.math.abs(lat) > 90 || kotlin.math.abs(lon) > 180) {
            return error(400, "need lat, lon, r")
        }
        val r = kotlin.math.ceil(url.getQueryParameter("r")?.toDoubleOrNull() ?: 10.0).toInt().coerceIn(1, 50)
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
                val obj = JSONObject(String(get(link, 4)))
                val ac = obj.optJSONArray("ac") ?: obj.optJSONArray("aircraft") ?: JSONArray()
                return 200 to JSONObject().put("ac", ac).put("source", name).toString().toByteArray()
            } catch (e: Exception) {
                errors.add("$name: ${describe(e)}")
            }
        }
        return error(502, errors.joinToString(" · "))
    }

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

    private fun imageSearch(url: Uri): Pair<Int, ByteArray> {
        val reg = url.getQueryParameter("reg").orEmpty().uppercase()
        if (!Regex("^[A-Z0-9-]{2,10}$").matches(reg)) return error(400, "need reg")
        return passThrough("https://api.openverse.org/v1/images/?q=$reg&page_size=10&mature=false", 86400)
    }

    private fun metar(url: Uri): Pair<Int, ByteArray> {
        val lat = url.getQueryParameter("lat")?.toDoubleOrNull()
        val lon = url.getQueryParameter("lon")?.toDoubleOrNull()
        if (lat == null || lon == null) return error(400, "need lat, lon")
        val box = listOf(lat - 1, lon - 1, lat + 1, lon + 1).joinToString(",") { "%.2f".format(java.util.Locale.US, it) }
        return passThrough("https://aviationweather.gov/api/data/metar?bbox=$box&format=json", 300, empty = "[]")
    }

    // MARK: helpers
    private fun passThrough(link: String, cacheSeconds: Int, empty: String = "{}"): Pair<Int, ByteArray> = try {
        val data = get(link, cacheSeconds)
        200 to (if (data.isEmpty()) empty.toByteArray() else data)
    } catch (e: Exception) {
        error(502, describe(e))
    }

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
                if (cache.size > 300) cache.clear()
                cache[link] = now to data
            }
            return data
        } finally {
            conn.disconnect()
        }
    }

    private fun describe(e: Exception) = e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName

    private fun error(status: Int, message: String) = status to JSONObject().put("error", message).toString().toByteArray()
}
