package com.example.overhead

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.text.format.DateUtils
import android.view.View
import android.widget.RemoteViews
import org.json.JSONException
import org.json.JSONObject

/**
 * The Home Screen widget: the last plane overhead and today's count. It shows what the page last
 * sent (see glanceOf in app.js), so it stays current while the app is watching, including in the
 * background until Android reclaims it, and says how old the numbers are.
 */
class PlaneWidget : AppWidgetProvider() {
    /** Called when a widget is added and every 30 minutes, which also clears the count after midnight. */
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        manager.updateAppWidget(ids, draw(context))
    }

    companion object {
        private const val KEY = "glance"
        private fun prefs(context: Context) = context.getSharedPreferences("widget", Context.MODE_PRIVATE)

        /** Save the page's latest summary and redraw any widgets. */
        fun update(context: Context, json: String) {
            prefs(context).edit().putString(KEY, json).apply()
            val manager = AppWidgetManager.getInstance(context) ?: return   // null on devices without widgets
            val ids = manager.getAppWidgetIds(ComponentName(context, PlaneWidget::class.java))
            if (ids.isNotEmpty()) manager.updateAppWidget(ids, draw(context))
        }

        /** Build the widget from the saved summary. */
        fun draw(context: Context): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_plane)
            val open = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            views.setOnClickPendingIntent(android.R.id.background,
                PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))

            val glance = try {
                prefs(context).getString(KEY, null)?.let { JSONObject(it) }
            } catch (_: JSONException) {
                null
            }
            val last = glance?.optJSONObject("last")
            views.setTextViewText(R.id.name, last?.optString("name")
                ?: context.getString(if (glance == null) R.string.widget_start else R.string.widget_none))
            views.setTextViewText(R.id.kind, last?.optString("kind").orEmpty())
            views.setTextViewText(R.id.detail, last?.let {
                listOf(short(context, it.optLong("t")), it.optString("alt")).filter(String::isNotEmpty).joinToString(" · ")
            }.orEmpty())
            val lines = if (last == null) View.GONE else View.VISIBLE
            views.setViewVisibility(R.id.kind, lines)
            views.setViewVisibility(R.id.detail, lines)

            // A dash when the app hasn't run today, because the real number isn't known.
            val made = glance?.optLong("t") ?: 0
            views.setTextViewText(R.id.count, if (glance != null && DateUtils.isToday(made)) glance.optInt("today").toString() else "–")
            views.setTextViewText(R.id.updated, if (glance == null) "" else context.getString(R.string.widget_as_of, short(context, made)))
            return views
        }

        /** "3:42 PM" for today, otherwise "Dec 21". */
        private fun short(context: Context, time: Long): String = DateUtils.formatDateTime(context, time,
            if (DateUtils.isToday(time)) DateUtils.FORMAT_SHOW_TIME
            else DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_NO_YEAR)
    }
}
