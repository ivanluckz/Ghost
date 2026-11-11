package dev.blaise.leonis.ghost

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import dev.blaise.leonis.ghost.sheet.GhostSheetActivity
import dev.blaise.leonis.R
import dev.blaise.ghost.GhostLook
import dev.blaise.ghost.MoodAnimator

/** The 2×2 home-screen Ghost: a bitmap of Ghost on its sky, tapped to open the app. */
class GhostWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        render(context, manager, ids, SkyState.look(context))
    }

    override fun onEnabled(context: Context) {
        SkyAlarm.schedule(context)
    }

    companion object {
        private const val PX = 256

        fun updateAll(context: Context, look: GhostLook = SkyState.look(context)) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, GhostWidget::class.java))
            if (ids.isNotEmpty()) render(context, manager, ids, look)
        }

        private fun render(context: Context, manager: AppWidgetManager, ids: IntArray, look: GhostLook) {
            val bitmap = GhostBitmaps.render(GhostFrame(look, MoodAnimator().pose(0.0), sky = true), PX)
            val open = PendingIntent.getActivity(context, 50, GhostSheetActivity.intent(context), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            for (id in ids) {
                val views = RemoteViews(context.packageName, R.layout.ghost_widget)
                views.setImageViewBitmap(R.id.ghost, bitmap)
                views.setOnClickPendingIntent(R.id.ghost, open)
                manager.updateAppWidget(id, views)
            }
        }
    }
}
