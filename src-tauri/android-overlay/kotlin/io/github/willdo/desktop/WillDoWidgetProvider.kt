package io.github.willdo.desktop

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class WillDoWidgetProvider : AppWidgetProvider() {

  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray
  ) {
    val snapshot = loadSnapshot(context)
    val isDark = isNightMode(context)
    val theme = resolveTheme(snapshot.skin, isDark)

    for (appWidgetId in appWidgetIds) {
      updateSingleWidget(context, appWidgetManager, appWidgetId, snapshot, theme)
    }
  }

  private data class WidgetSnapshot(
    val skin: String,
    val openCount: Int,
    val estimatedMin: Int,
    val capacityMin: Int,
    val topTitles: List<String>
  )

  private data class WidgetTheme(
    val backgroundRes: Int,
    val titleColor: Int,
    val bodyColor: Int,
    val secondaryColor: Int,
    val accentColor: Int,
    val dividerColor: Int
  )

  private fun updateSingleWidget(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    snapshot: WidgetSnapshot,
    theme: WidgetTheme
  ) {
    val views = RemoteViews(context.packageName, R.layout.willdo_widget)

    views.setInt(R.id.widget_root, "setBackgroundResource", theme.backgroundRes)
    views.setTextColor(R.id.widget_title, theme.titleColor)
    views.setTextColor(R.id.widget_summary, theme.secondaryColor)
    views.setTextColor(R.id.widget_add_btn, theme.accentColor)
    views.setTextColor(R.id.widget_empty, theme.secondaryColor)
    views.setInt(R.id.widget_divider, "setBackgroundColor", theme.dividerColor)

    views.setTextViewText(
      R.id.widget_summary,
      "${snapshot.estimatedMin}/${snapshot.capacityMin} dk"
    )

    val rowIds = intArrayOf(
      R.id.widget_task_1,
      R.id.widget_task_2,
      R.id.widget_task_3,
      R.id.widget_task_4
    )

    if (snapshot.topTitles.isEmpty()) {
      views.setViewVisibility(R.id.widget_empty, View.VISIBLE)
      for (id in rowIds) {
        views.setViewVisibility(id, View.GONE)
      }
    } else {
      views.setViewVisibility(R.id.widget_empty, View.GONE)
      for (i in rowIds.indices) {
        if (i < snapshot.topTitles.size) {
          views.setViewVisibility(rowIds[i], View.VISIBLE)
          views.setTextViewText(rowIds[i], "• ${snapshot.topTitles[i]}")
          views.setTextColor(rowIds[i], theme.bodyColor)
        } else {
          views.setViewVisibility(rowIds[i], View.GONE)
        }
      }
    }

    val openAppIntent = Intent(context, MainActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val openAppPendingIntent = PendingIntent.getActivity(
      context,
      REQUEST_CODE_OPEN_APP,
      openAppIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    views.setOnClickPendingIntent(R.id.widget_root, openAppPendingIntent)

    val quickAddIntent = Intent(context, MainActivity::class.java).apply {
      putExtra(MainActivity.EXTRA_QUICK_ADD, true)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val quickAddPendingIntent = PendingIntent.getActivity(
      context,
      REQUEST_CODE_QUICK_ADD,
      quickAddIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    views.setOnClickPendingIntent(R.id.widget_add_btn, quickAddPendingIntent)

    appWidgetManager.updateAppWidget(appWidgetId, views)
  }

  private fun loadSnapshot(context: Context): WidgetSnapshot {
    val defaultSnapshot = WidgetSnapshot(
      skin = SKIN_APPLE_HIG,
      openCount = 0,
      estimatedMin = 0,
      capacityMin = DEFAULT_CAPACITY_MIN,
      topTitles = emptyList()
    )

    return try {
      val dataFile = File(context.filesDir, DATA_FILE_NAME)
      if (!dataFile.exists() || !dataFile.isFile) return defaultSnapshot
      if (dataFile.length() > MAX_DATA_BYTES) return defaultSnapshot

      val raw = dataFile.readText(Charsets.UTF_8)
      val root = JSONObject(raw)
      val settings = root.optJSONObject("settings")
      val skin = when (settings?.optString("skin", SKIN_APPLE_HIG)) {
        SKIN_WINDOWS_FLUENT -> SKIN_WINDOWS_FLUENT
        SKIN_PAPER_INK -> SKIN_PAPER_INK
        else -> SKIN_APPLE_HIG
      }
      val rawCapacity = settings?.optInt("dailyCapacityMin", DEFAULT_CAPACITY_MIN)
        ?: DEFAULT_CAPACITY_MIN
      val capacityMin = rawCapacity.coerceIn(30, 960)

      val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
      val tasks = root.optJSONArray("tasks")
      val titles = ArrayList<String>(MAX_VISIBLE_TASKS)
      var openCount = 0
      var estimatedMin = 0

      if (tasks != null) {
        for (i in 0 until tasks.length()) {
          val task = tasks.optJSONObject(i) ?: continue
          if (task.optBoolean("completed", false)) continue
          if (task.optString("bucket", "") == BUCKET_FRIDGE) continue
          if (task.optString("due", "") != today) continue

          val title = task.optString("title", "").trim()
          if (title.isEmpty()) continue

          openCount += 1
          if (titles.size < MAX_VISIBLE_TASKS) {
            titles.add(title)
          }

          if (!task.isNull("estimateMin")) {
            val est = task.optInt("estimateMin", 0)
            if (est in 1..1440) {
              estimatedMin += est
            }
          }
        }
      }

      WidgetSnapshot(
        skin = skin,
        openCount = openCount,
        estimatedMin = estimatedMin,
        capacityMin = capacityMin,
        topTitles = titles
      )
    } catch (_: Exception) {
      defaultSnapshot
    }
  }

  private fun isNightMode(context: Context): Boolean {
    val mask = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    return mask == Configuration.UI_MODE_NIGHT_YES
  }

  private fun resolveTheme(skin: String, isDark: Boolean): WidgetTheme {
    return when (skin) {
      SKIN_WINDOWS_FLUENT -> if (isDark) {
        WidgetTheme(
          backgroundRes = R.drawable.widget_bg_fluent_dark,
          titleColor = Color.parseColor("#FFFFFF"),
          bodyColor = Color.parseColor("#F3F3F3"),
          secondaryColor = Color.parseColor("#C6C6C6"),
          accentColor = Color.parseColor("#60CDFF"),
          dividerColor = Color.parseColor("#24FFFFFF")
        )
      } else {
        WidgetTheme(
          backgroundRes = R.drawable.widget_bg_fluent_light,
          titleColor = Color.parseColor("#1B1B1B"),
          bodyColor = Color.parseColor("#1B1B1B"),
          secondaryColor = Color.parseColor("#5C5C5C"),
          accentColor = Color.parseColor("#004F99"),
          dividerColor = Color.parseColor("#1C000000")
        )
      }

      SKIN_PAPER_INK -> if (isDark) {
        WidgetTheme(
          backgroundRes = R.drawable.widget_bg_paper_dark,
          titleColor = Color.parseColor("#F2EDE4"),
          bodyColor = Color.parseColor("#F2EDE4"),
          secondaryColor = Color.parseColor("#BDB6AA"),
          accentColor = Color.parseColor("#83D1B3"),
          dividerColor = Color.parseColor("#3A3530")
        )
      } else {
        WidgetTheme(
          backgroundRes = R.drawable.widget_bg_paper_light,
          titleColor = Color.parseColor("#1C1917"),
          bodyColor = Color.parseColor("#1C1917"),
          secondaryColor = Color.parseColor("#57534E"),
          accentColor = Color.parseColor("#184A39"),
          dividerColor = Color.parseColor("#DDD5C7")
        )
      }

      else -> if (isDark) {
        WidgetTheme(
          backgroundRes = R.drawable.widget_bg_apple_dark,
          titleColor = Color.parseColor("#FFFFFF"),
          bodyColor = Color.parseColor("#F2F2F7"),
          secondaryColor = Color.parseColor("#A1A1A6"),
          accentColor = Color.parseColor("#3F9EFF"),
          dividerColor = Color.parseColor("#38383A")
        )
      } else {
        WidgetTheme(
          backgroundRes = R.drawable.widget_bg_apple_light,
          titleColor = Color.parseColor("#000000"),
          bodyColor = Color.parseColor("#1C1C1E"),
          secondaryColor = Color.parseColor("#5E5E63"),
          accentColor = Color.parseColor("#0062CE"),
          dividerColor = Color.parseColor("#E5E5EA")
        )
      }
    }
  }

  companion object {
    private const val DATA_FILE_NAME = "data.json"
    private const val MAX_DATA_BYTES = 10L * 1024L * 1024L
    private const val DEFAULT_CAPACITY_MIN = 360
    private const val MAX_VISIBLE_TASKS = 4
    private const val BUCKET_FRIDGE = "fridge"
    private const val SKIN_APPLE_HIG = "apple-hig"
    private const val SKIN_WINDOWS_FLUENT = "windows-fluent"
    private const val SKIN_PAPER_INK = "paper-ink"
    private const val REQUEST_CODE_OPEN_APP = 1001
    private const val REQUEST_CODE_QUICK_ADD = 1002

    fun requestUpdate(context: Context) {
      try {
        val manager = AppWidgetManager.getInstance(context)
        val component = ComponentName(context, WillDoWidgetProvider::class.java)
        val ids = manager.getAppWidgetIds(component)
        if (ids.isEmpty()) return

        val updateIntent = Intent(context, WillDoWidgetProvider::class.java).apply {
          action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
          putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
        }
        context.sendBroadcast(updateIntent)
      } catch (_: Exception) {
        // Ignore widget broadcast issues on restricted backgrounds.
      }
    }
  }
}
