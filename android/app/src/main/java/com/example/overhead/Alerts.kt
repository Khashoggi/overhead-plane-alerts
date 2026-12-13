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
        const val CHANNEL = "alerts"
        val ids = AtomicInteger(1)
    }

    private val manager = context.getSystemService(NotificationManager::class.java)
    private val prefs = context.getSharedPreferences("overhead", Context.MODE_PRIVATE)

    init {
        val channel = NotificationChannel(CHANNEL, context.getString(R.string.channel_name), NotificationManager.IMPORTANCE_HIGH)
        channel.description = "A plane is flying over your location"
        manager.createNotificationChannel(channel)
    }

    /** "default", "granted" or "denied", in the web Notification API's terms. */
    fun permission(): String {
        val allowed = if (Build.VERSION.SDK_INT >= 33)
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED &&
                manager.areNotificationsEnabled()
        else manager.areNotificationsEnabled()
        return when {
            allowed -> "granted"
            Build.VERSION.SDK_INT < 33 || prefs.getBoolean("askedNotify", false) -> "denied"
            else -> "default"
        }
    }

    fun markAsked() = prefs.edit().putBoolean("askedNotify", true).apply()

    fun show(title: String, body: String, url: String) {
        if (permission() != "granted") return
        // Tapping an alert opens the flight on the live map, or the app when there's no link.
        val tap = if (url.isNotEmpty()) Intent(Intent.ACTION_VIEW, Uri.parse(url))
        else Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val id = ids.getAndIncrement()
        val pending = PendingIntent.getActivity(context, id, tap, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_plane)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(pending)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_EVENT)
            .build()
        manager.notify(id, notification)
    }
}
