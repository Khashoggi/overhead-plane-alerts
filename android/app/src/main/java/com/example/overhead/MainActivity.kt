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
        const val REQ_LOCATION = 1
        const val REQ_NOTIFY = 2
        const val NIGHT = 0xFF0B1220.toInt()
    }

    private lateinit var web: WebView
    private lateinit var server: AppServer
    private lateinit var alerts: Alerts
    private var pendingGeo: Pair<String, GeolocationPermissions.Callback>? = null
    private val pendingLocate = mutableListOf<Int>()

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(true)   // chrome://inspect works, like Safari's inspector on iOS
        server = AppServer(assets)
        alerts = Alerts(this)

        web = WebView(this).apply {
            setBackgroundColor(NIGHT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true          // keeps settings and the alert log between launches
            settings.setGeolocationEnabled(true)
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            addJavascriptInterface(Bridge(), "OverheadAndroid")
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
        web.loadUrl("${AppServer.BASE}/")
    }

    // Scanning keeps going while the app is in the background (the page's timers aren't paused),
    // until Android reclaims the app.

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        when (requestCode) {
            REQ_LOCATION -> {
                val granted = grantResults.any { it == PackageManager.PERMISSION_GRANTED }
                pendingGeo?.let { (origin, callback) -> callback.invoke(origin, granted, false) }
                pendingGeo = null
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

    private fun sendPermission() {
        val value = alerts.permission()
        web.evaluateJavascript("window.__ovPerm && window.__ovPerm('$value')", null)
    }

    /** One location fix for the page: a recent saved fix if there is one, otherwise the first new one. */
    @SuppressLint("MissingPermission")
    private fun locate(id: Int) {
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
        val lm = getSystemService(LocationManager::class.java)
        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, "fused")
            .filter { it in lm.allProviders && runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
        if (providers.isEmpty()) {
            return locationFailed(id, "Location is turned off on this phone. Turn it on in Settings, or type your latitude and longitude.")
        }
        val known = providers.mapNotNull { runCatching { lm.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.time }
        if (known != null && System.currentTimeMillis() - known.time < 2 * 60_000) return locationFound(id, known)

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

    private fun locationFound(id: Int, loc: Location) {
        web.evaluateJavascript("window.__ovLocation($id, true, ${loc.latitude}, ${loc.longitude}, ${loc.accuracy})", null)
    }

    private fun locationFailed(id: Int, message: String) {
        val text = message.replace("\\", "").replace("'", "’")
        web.evaluateJavascript("window.__ovLocation($id, false, '$text')", null)
    }

    private fun hasLocation() =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun openExternally(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: ActivityNotFoundException) {
        }
    }

    /** Called from the page's Notification shim (see AppServer.SHIM). Runs on a background thread. */
    private inner class Bridge {
        @JavascriptInterface
        fun permission(): String = alerts.permission()

        @JavascriptInterface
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
        fun locate(id: Int) {
            runOnUiThread { this@MainActivity.locate(id) }
        }

        @JavascriptInterface
        fun notify(title: String, body: String, url: String) {
            alerts.show(title, body, url)
        }
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = server.handle(request)

        // Links to other sites (Planespotters, flight maps, credits) open in the browser.
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == AppServer.HOST) return false
            openExternally(request.url)
            return true
        }
    }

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

        override fun onGeolocationPermissionsHidePrompt() {
            pendingGeo = null
        }
    }
}
