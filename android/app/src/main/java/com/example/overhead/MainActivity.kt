package com.example.overhead

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.WindowInsets
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout

/** Hosts the bundled Overhead web app in a WebView, with native data fetching, location and alerts. */
class MainActivity : Activity() {
    private companion object {
        // Request codes that tell onRequestPermissionsResult which prompt was answered.
        const val REQ_LOCATION = 1
        const val REQ_NOTIFY = 2
        // The web app's dark navy background (ARGB), shown while the page loads.
        const val NIGHT = 0xFF0B1220.toInt()
    }

    private lateinit var web: WebView
    private lateinit var server: AppServer
    private lateinit var alerts: Alerts
    private lateinit var motion: Motion
    private lateinit var speech: Speech
    // A WebView geolocation prompt waiting for the Android location permission answer.
    private var pendingGeo: Pair<String, GeolocationPermissions.Callback>? = null
    // Ids of page location requests waiting for the location permission answer.
    private val pendingLocate = mutableListOf<Int>()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(true)   // chrome://inspect works, like Safari's inspector on iOS
        server = AppServer(assets)
        alerts = Alerts(this)
        motion = Motion(this)
        speech = Speech(this)

        web = WebView(this).apply {
            setBackgroundColor(NIGHT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true          // keeps settings and the alert log between launches
            settings.setGeolocationEnabled(true)
            // Lets the page play its alert sound without a tap first.
            settings.mediaPlaybackRequiresUserGesture = false
            // The page has no reason to read device files.
            settings.allowFileAccess = false
            // Exposes Bridge's @JavascriptInterface methods to the page as window.OverheadAndroid.
            addJavascriptInterface(Bridge(), "OverheadAndroid")
            // Client: serves our files and API, and sends outside links to the browser. Chrome: location prompts.
            webViewClient = Client()
            webChromeClient = Chrome()
        }

        val root = FrameLayout(this).apply {
            setBackgroundColor(NIGHT)
            addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            // Keep the page clear of the status bar, notch and navigation bar (Android 15 draws edge to edge).
            setOnApplyWindowInsetsListener { v, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                    v.setPadding(b.left, b.top, b.right, b.bottom)
                } else {
                    @Suppress("DEPRECATION")
                    v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop,
                        insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
                insets
            }
        }
        setContentView(root)
        // The trailing slash serves index.html (see AppServer.file).
        web.loadUrl("${AppServer.BASE}/")
    }

    // Scanning keeps going while the app is in the background (the page's timers aren't paused),
    // until Android reclaims the app.

    override fun onDestroy() {
        motion.stop()
        speech.close()
        web.destroy()
        super.onDestroy()
    }

    // Back goes back within the page's history first, then leaves the app.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    // The user answered a permission prompt we showed.
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        when (requestCode) {
            REQ_LOCATION -> {
                // Either fine (GPS) or coarse (approximate) location is enough.
                val granted = grantResults.any { it == PackageManager.PERMISSION_GRANTED }
                // Answer the WebView's own geolocation prompt, if one was waiting.
                pendingGeo?.let { (origin, callback) -> callback.invoke(origin, granted, false) }
                pendingGeo = null
                // Then serve, or fail, every location request that queued up while we asked.
                val ids = pendingLocate.toList()
                pendingLocate.clear()
                ids.forEach { if (granted) locate(it) else locationFailed(it, "Location access was not allowed.") }
            }
            REQ_NOTIFY -> {
                alerts.markAsked()
                sendPermission()
            }
        }
    }

    /** Tell the page the current notification permission ("default", "granted" or "denied"). */
    private fun sendPermission() {
        val value = alerts.permission()
        web.evaluateJavascript("window.__ovPerm && window.__ovPerm('$value')", null)
    }

    /** One location fix for the page: a recent saved fix if there is one, otherwise the first new one. */
    @SuppressLint("MissingPermission")
    private fun locate(id: Int) {
        // No permission yet: queue the request, and ask only once even if several pile up.
        if (!hasLocation()) {
            pendingLocate.add(id)
            if (pendingLocate.size == 1) {
                requestPermissions(
                    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                    REQ_LOCATION,
                )
            }
            return
        }
        // Try every location source that is switched on; "fused" is Google Play's combined provider.
        val lm = getSystemService(LocationManager::class.java)
        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, "fused")
            .filter { it in lm.allProviders && runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
        if (providers.isEmpty()) {
            return locationFailed(id, "Location is turned off on this phone. Turn it on in Settings, or type your latitude and longitude.")
        }
        // A fix from the last 2 minutes is good enough and answers instantly.
        val known = providers.mapNotNull { runCatching { lm.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.time }
        if (known != null && System.currentTimeMillis() - known.time < 2 * 60_000) return locationFound(id, known)

        // Otherwise listen for a fresh fix from every provider and take the first one that
        // arrives, or give up after 20 s. `done` makes sure the page is answered exactly once.
        var done = false
        val handler = Handler(Looper.getMainLooper())
        lateinit var listener: LocationListener
        val finish = { loc: Location? ->
            if (!done) {
                done = true
                lm.removeUpdates(listener)
                handler.removeCallbacksAndMessages(null)
                if (loc != null) locationFound(id, loc)
                else locationFailed(id, "No location fix yet. Try again outside, or type your latitude and longitude.")
            }
        }
        listener = object : LocationListener {
            override fun onLocationChanged(location: Location) { finish(location) }
            override fun onProviderEnabled(provider: String) {}
            override fun onProviderDisabled(provider: String) {}
            @Deprecated("Deprecated in Java")
            override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        }
        providers.forEach { runCatching { lm.requestLocationUpdates(it, 0L, 0f, listener, Looper.getMainLooper()) } }
        handler.postDelayed({ finish(known) }, 20_000)   // fall back to an older fix rather than nothing
    }

    /** Send a position back to the page's geolocation shim. */
    private fun locationFound(id: Int, loc: Location) {
        web.evaluateJavascript("window.__ovLocation($id, true, ${loc.latitude}, ${loc.longitude}, ${loc.accuracy})", null)
    }

    /** Send an error back to the page. The text goes in a single-quoted JS string, so strip
     *  backslashes and swap straight quotes for curly ones to keep the script valid. */
    private fun locationFailed(id: Int, message: String) {
        val text = message.replace("\\", "").replace("'", "’")
        web.evaluateJavascript("window.__ovLocation($id, false, '$text')", null)
    }

    /** True if the user has allowed either precise or approximate location. */
    private fun hasLocation() =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    /** Open a link in another app (usually the browser); silently ignore if nothing can open it. */
    fun openExternally(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: ActivityNotFoundException) {
        }
    }

    /** Called from the page's Notification shim (see AppServer.SHIM). Runs on a background thread. */
    private inner class Bridge {
        @JavascriptInterface
        // The page reads Notification.permission synchronously, so this answers directly.
        fun permission(): String = alerts.permission()

        @JavascriptInterface
        // Shows Android's notification prompt (Android 13+); the answer arrives in
        // onRequestPermissionsResult and is sent to the page through sendPermission().
        fun requestPermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= 33 && alerts.permission() != "granted") {
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
                } else {
                    sendPermission()
                }
            }
        }

        @JavascriptInterface
        // The page wants a location; WebView APIs must be used on the UI thread.
        fun locate(id: Int) {
            runOnUiThread { this@MainActivity.locate(id) }
        }

        @JavascriptInterface
        // Show a plane alert (see Alerts.show).
        fun notify(title: String, body: String, url: String) {
            alerts.show(title, body, url)
        }

        @JavascriptInterface
        // Read an alert aloud (see Speech).
        fun speak(text: String) = speech.say(text)

        @JavascriptInterface
        // Open the share sheet for a file the page made (see ShareProvider).
        fun share(name: String, mime: String, base64: String) {
            val file = ShareProvider.save(this@MainActivity, name, base64) ?: return
            val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, file)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            // ClipData carries the read permission through the chooser to the app that's picked.
            send.clipData = android.content.ClipData.newRawUri(name, file)
            runOnUiThread { startActivity(Intent.createChooser(send, null)) }
        }

        @JavascriptInterface
        // Asked once at page load, to show or hide the "Point me to it" button.
        fun hasMotion(): Boolean = motion.available

        @JavascriptInterface
        // Send which way the phone points until motionStop (see Motion).
        fun motionStart(lat: Double, lon: Double) {
            runOnUiThread {
                motion.start(lat, lon) { matrix, north ->
                    web.evaluateJavascript("window.__ovMotion && window.__ovMotion([$matrix], $north)", null)
                }
            }
        }

        @JavascriptInterface
        fun motionStop() {
            runOnUiThread { motion.stop() }
        }
    }

    /** Routes requests: our own host is answered by AppServer; anything else leaves the app. */
    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = server.handle(request)

        // Links to other sites (Planespotters, flight maps, credits) open in the browser.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == AppServer.HOST) return false
            openExternally(request.url)
            return true
        }
    }

    /** Handles the WebView's geolocation permission prompts. */
    private inner class Chrome : WebChromeClient() {
        // The page's "Where are you?" prompt and "Use my current location" button ask here.
        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            if (hasLocation()) {
                callback.invoke(origin, true, false)
            } else {
                pendingGeo = origin to callback
                requestPermissions(
                    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                    REQ_LOCATION,
                )
            }
        }

        // The page cancelled its request before we got an answer.
        override fun onGeolocationPermissionsHidePrompt() {
            pendingGeo = null
        }
    }
}
