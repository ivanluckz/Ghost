package dev.blaise.leonis.mochi

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import dev.blaise.leonis.mochi.sheet.MochiSheetActivity
import dev.blaise.leonis.R
import dev.blaise.mochi.MochiLook
import dev.blaise.mochi.MoodAnimator

/** The 2×2 home-screen Mochi: a bitmap of Mochi on its sky, tapped to open the app. */
class MochiWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        render(context, manager, ids, SkyState.look(context))
    }

    override fun onEnabled(context: Context) {
        SkyAlarm.schedule(context)
    }

    companion object {
        private const val PX = 256

        fun updateAll(context: Context, look: MochiLook = SkyState.look(context)) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, MochiWidget::class.java))
            if (ids.isNotEmpty()) render(context, manager, ids, look)
        }

        private fun render(context: Context, manager: AppWidgetManager, ids: IntArray, look: MochiLook) {
            val bitmap = MochiBitmaps.render(MochiFrame(look, MoodAnimator().pose(0.0), sky = true), PX)
            val open = PendingIntent.getActivity(context, 50, MochiSheetActivity.intent(context), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            for (id in ids) {
                val views = RemoteViews(context.packageName, R.layout.mochi_widget)
                views.setImageViewBitmap(R.id.mochi, bitmap)
                views.setOnClickPendingIntent(R.id.mochi, open)
                manager.updateAppWidget(id, views)
            }
        }
    }
}
