package com.example.overhead

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import java.util.concurrent.atomic.AtomicInteger

/** Native Android notifications for the web app's plane alerts. */
class Alerts(private val context: Context) {
    private companion object {
        // Android groups notifications into channels the user can tune in Settings; we use one.
        const val CHANNEL = "alerts"
        // Each alert gets its own id so new ones don't replace older ones still on screen.
        val ids = AtomicInteger(1)
    }

    private val manager = context.getSystemService(NotificationManager::class.java)
    // Remembers whether we've already shown the permission prompt (see permission()).
    private val prefs = context.getSharedPreferences("overhead", Context.MODE_PRIVATE)

    // Creating a channel that already exists is a no-op, so this is safe on every launch.
    // High importance makes alerts pop up as banners with sound.
    init {
        val channel = NotificationChannel(CHANNEL, context.getString(R.string.channel_name), NotificationManager.IMPORTANCE_HIGH)
        channel.description = "A plane is flying over your location"
        manager.createNotificationChannel(channel)
    }

    /** "default", "granted" or "denied", in the web Notification API's terms. */
    fun permission(): String {
        // Android 13 (API 33) added a runtime permission for notifications; older versions
        // only have the per-app on/off switch in Settings.
        val allowed = if (Build.VERSION.SDK_INT >= 33)
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED &&
                manager.areNotificationsEnabled()
        else manager.areNotificationsEnabled()
        // Before API 33 there's nothing to ask for, so "not allowed" means the user turned
        // alerts off ("denied"). From API 33, "default" means we haven't asked yet.
        return when {
            allowed -> "granted"
            Build.VERSION.SDK_INT < 33 || prefs.getBoolean("askedNotify", false) -> "denied"
            else -> "default"
        }
    }

    /** Record that the permission prompt has been shown, so a refusal reads as "denied". */
    fun markAsked() = prefs.edit().putBoolean("askedNotify", true).apply()

    /** Post one plane alert, if the user allows notifications. */
    fun show(title: String, body: String, url: String) {
        if (permission() != "granted") return
        // Tapping an alert opens the flight on the live map, or the app when there's no link.
        val tap = if (url.isNotEmpty()) Intent(Intent.ACTION_VIEW, Uri.parse(url))
        else Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val id = ids.getAndIncrement()
        // FLAG_IMMUTABLE is required on Android 12+; the request code (id) keeps each alert's tap action separate.
        val pending = PendingIntent.getActivity(context, id, tap, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_plane)
            .setContentTitle(title)
            .setContentText(body)
            // Expandable text, so the whole multi-line description is readable.
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(pending)
            // Dismiss the alert once it's tapped.
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_EVENT)
            .build()
        manager.notify(id, notification)
    }
}
