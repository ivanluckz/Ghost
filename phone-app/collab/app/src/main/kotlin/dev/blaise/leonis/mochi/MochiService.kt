package dev.blaise.leonis.mochi

import android.os.BatteryManager
import dev.blaise.leonis.mochi.care.Bubble
import dev.blaise.leonis.mochi.care.BubbleAction
import dev.blaise.leonis.mochi.care.CareEngine
import dev.blaise.leonis.mochi.care.GeminiRelay
import dev.blaise.leonis.mochi.voice.VoiceControl
import dev.blaise.leonis.mochi.care.CarePrefs
import dev.blaise.leonis.mochi.care.intent
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.PixelFormat
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.PopupMenu
import dev.blaise.leonis.AppVisibility
import dev.blaise.leonis.MainActivity
import dev.blaise.leonis.R
import dev.blaise.leonis.control.ScreenWatch
import dev.blaise.leonis.mochi.sheet.MochiSheetActivity
import dev.blaise.mochi.BuddyPhysics
import dev.blaise.mochi.Mood
import dev.blaise.mochi.Pt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * The one always-on Mochi service (design §1 "One service"). Foreground with a minimised "Mochi is
 * with you" notification; owns the floating BuddyView. "Buddy off" keeps the service and drops the
 * view; "Mochi off entirely" stops it. Survives a missing overlay permission by simply showing nothing.
 */
class MochiService : Service() {
    private lateinit var prefs: MochiPrefs
    private lateinit var wm: WindowManager
    internal var view: BuddyView? = null
        private set
    private var lp: WindowManager.LayoutParams? = null
    internal val handler = Handler(Looper.getMainLooper())
    private var screenOn = true
    private var powerSave = false
    private var parkedByScreen = false
    private var appInFront = false
    private var sheetOpen = false
    private var dockSaved: dev.blaise.mochi.Pt? = null
    private val unhide = Runnable { refreshNow() }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var care: CarePrefs
    private lateinit var bubble: Bubble
    private var lastLevel = -1
    private var lastPlugged = false
    internal var heldMood = false
    private var voice: VoiceControl? = null

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    screenOn = false
                    view?.stop()
                    bubble.dismiss()
                    voice?.stop()   // voice control never listens in the dark
                    // Kept from the first "off" until the next unlock: a glance at the lock screen does not reset "away".
                    if (care.screenOffAt == 0L) care.screenOffAt = System.currentTimeMillis()
                    // The screen is off, so no activity of ours is on it: the safest moment to switch the launcher icon.
                    IconSwitcher.apply(this@MochiService, SkyState.look(this@MochiService))
                }
                // Unlocking re-reads everything: "Hide for an hour" is wall-clock time, and the Handler's uptime stops in deep sleep.
                Intent.ACTION_SCREEN_ON -> { screenOn = true; refreshNow() }
                Intent.ACTION_USER_PRESENT -> { screenOn = true; refreshNow(); CareEngine.check(this@MochiService, CareEngine.Trigger.UNLOCK) }
                // Sticky and chatty (temperature, voltage): only a new level or plug state counts.
                Intent.ACTION_BATTERY_CHANGED -> {
                    val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                    val plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
                    if (level != lastLevel || plugged != lastPlugged) { lastLevel = level; lastPlugged = plugged; CareEngine.check(this@MochiService, CareEngine.Trigger.BATTERY) }
                }
                PowerManager.ACTION_POWER_SAVE_MODE_CHANGED -> { powerSave = getSystemService(PowerManager::class.java).isPowerSaveMode; applyParking() }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        IdentityState.load(this)
        instance = this
        appInFront = AppVisibility.inFront
        prefs = MochiPrefs(this)
        wm = getSystemService(WindowManager::class.java)
        care = CarePrefs(this)
        bubble = Bubble(this, wm).also { b -> b.onGone = { if (!heldMood) view?.setMood(Mood.IDLE) } }
        // The adb test hook (debuggable builds only), guarded by DUMP which apps can't hold.
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
            registerReceiver(voiceTest, IntentFilter("dev.blaise.leonis.debug.VOICE"), android.Manifest.permission.DUMP, null, RECEIVER_EXPORTED)
        powerSave = getSystemService(PowerManager::class.java).isPowerSaveMode
        startForeground(NOTE_ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        // Our own windows are filtered out by the accessibility service; appInFront covers our screens.
        scope.launch { ScreenWatch.front.collect { f -> setParkedByScreen(f.fullscreen || (f.pkg != null && f.pkg in prefs.quietApps)) } }
        registerReceiver(receiver, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF); addAction(Intent.ACTION_SCREEN_ON)
            addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
            addAction(Intent.ACTION_BATTERY_CHANGED)
        }, RECEIVER_NOT_EXPORTED)
        // USER_PRESENT comes from System UI, not the system process, so a not-exported receiver never
        // gets it. It is a protected broadcast (only the platform may send it), so exporting is safe.
        registerReceiver(receiver, IntentFilter(Intent.ACTION_USER_PRESENT), RECEIVER_EXPORTED)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_HIDE_HOUR) prefs.hiddenUntil = System.currentTimeMillis() + HOUR_MS
        refreshNow()
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(unhide)
        bubble.dismiss()
        voice?.shutdown(); voice = null
        runCatching { unregisterReceiver(voiceTest) }
        scope.cancel()
        runCatching { unregisterReceiver(receiver) }
        removeView()
        instance = null
        super.onDestroy()
    }

    /** Re-reads the prefs and the sky and shows, moves, resizes or hides the buddy accordingly. */
    fun refreshNow() {
        IdentityState.load(this)
        handler.removeCallbacks(unhide)
        if (prefs.mochiOff) { stopSelf(); return }
        val hiddenFor = prefs.hiddenUntil - System.currentTimeMillis()
        val wanted = prefs.buddyOn && hiddenFor <= 0 && Settings.canDrawOverlays(this)
        if (!wanted) {
            removeView()
            if (prefs.buddyOn && hiddenFor > 0) handler.postDelayed(unhide, hiddenFor)
            getSystemService(NotificationManager::class.java).notify(NOTE_ID, notification())
            return
        }
        val sizePx = (prefs.size.dp * resources.displayMetrics.density).toInt()
        val v = view ?: addView(sizePx) ?: return
        if (lp?.width != sizePx) { lp?.width = sizePx; lp?.height = sizePx; place(); runCatching { wm.updateViewLayout(v, lp) } }
        v.look = SkyState.look(this)
        applyParking()
        getSystemService(NotificationManager::class.java).notify(NOTE_ID, notification())
    }

    private fun addView(sizePx: Int): BuddyView? {
        val params = WindowManager.LayoutParams(
            sizePx, sizePx,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START }
        lp = params
        place()
        val v = BuddyView(this, host)
        return try {
            wm.addView(v, params)
            view = v
            v
        } catch (e: Exception) { // BadTokenException / SecurityException: permission pulled while we run
            if (!refusedLogged) { refusedLogged = true; Log.w(TAG, "mochi: overlay refused (${e.javaClass.simpleName}); the buddy stays hidden") }
            lp = null
            null
        }
    }
    private var refusedLogged = false

    private fun place() {
        val s = screen()
        val p = lp ?: return
        val at = BuddyPhysics.restore(prefs.posX, prefs.posY, s.x, s.y, p.width.toFloat())
        p.x = at.x.toInt(); p.y = at.y.toInt()
    }

    private fun removeView() {
        view?.let { runCatching { wm.removeViewImmediate(it) } }
        view = null
        lp = null
    }

    private fun screen(): Pt = wm.currentWindowMetrics.bounds.let { Pt(it.width().toFloat(), it.height().toFloat()) }

    private fun applyParking() {
        val v = view ?: return
        // Over the app's own screens Mochi disappears entirely; but while its own panel is open it stays
        // on, docked at a corner, so it looks like it's with you and working rather than vanishing.
        val hidden = appInFront && !sheetOpen
        v.visibility = if (hidden) View.INVISIBLE else View.VISIBLE
        v.park(!sheetOpen && (powerSave || parkedByScreen))
        if (!canSpeak()) bubble.dismiss()
        if (!screenOn || hidden) v.stop() else if (sheetOpen || (!powerSave && !parkedByScreen)) v.start()
    }

    /** Mochi's own panel is open over the app: keep the buddy visible, docked clear of the panel at the top-right. */
    fun setSheetOpen(on: Boolean) {
        if (sheetOpen == on) return
        sheetOpen = on
        val v = view; val p = lp
        if (on && v != null && p != null) {
            dockSaved = dev.blaise.mochi.Pt(p.x.toFloat(), p.y.toFloat())
            val s = screen()
            val margin = (12 * resources.displayMetrics.density)
            p.x = (s.x - p.width - margin).toInt()
            p.y = (margin * 5).toInt()
            runCatching { wm.updateViewLayout(v, p) }
        } else if (!on && v != null && p != null) {
            dockSaved?.let { p.x = it.x.toInt(); p.y = it.y.toInt(); runCatching { wm.updateViewLayout(v, p) } }
            dockSaved = null
        }
        applyParking()
    }

    /** Voice control is made on first use, so its speech engine isn't bound for people who never use it. */
    private fun voice(): VoiceControl = voice ?: VoiceControl(this).also { voice = it }
    internal fun setVoice(on: Boolean?) { val v = voice(); if (on == null) v.toggle() else v.setOn(on) }

    private val voiceTest = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) { i.getStringExtra("text")?.let { voice().testPhrase(it) } }
    }

    /** While voice control listens, the service also declares the microphone, so Android lets it hear with another app in front. */
    internal fun micForeground(on: Boolean): Boolean = try {
        val type = if (on) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        if (on && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) false
        else { startForeground(NOTE_ID, notification(), type); true }
    } catch (e: Exception) {
        Log.w(TAG, "mochi: microphone service type refused (${e.javaClass.simpleName})"); false
    }

    private fun canSpeak(): Boolean = view?.visibility == View.VISIBLE && screenOn && (!appInFront || sheetOpen) && (sheetOpen || (!powerSave && !parkedByScreen)) && lp != null

    /** Says [line] in a bubble beside the buddy; false when the buddy can't be seen right now. */
    internal fun sayHere(line: String, action: BubbleAction, mood: Mood, keepMood: Boolean): Boolean {
        if (!canSpeak()) {
            // Unseen: only bedtime's sleepiness is worth keeping for when the buddy comes back.
            if (keepMood) { heldMood = true; view?.setMood(mood) }
            return false
        }
        val p = lp ?: return false
        val s = screen()
        heldMood = true   // the old bubble going away must not reset the new mood
        bubble.show(line, p.x, p.y, p.width, s.x.toInt(), s.y.toInt()) { action.intent(this)?.let { runCatching { startActivity(it) } } }
        heldMood = keepMood
        view?.setMood(mood)
        return bubble.showing
    }

    /** Called with whether the app in front (fullscreen, or a quiet app) wants Mochi out of the way. */
    fun setParkedByScreen(on: Boolean) { parkedByScreen = on; applyParking() }

    /** The app itself is in front: Mochi never floats over its own screens (no accessibility needed for this one). */
    fun setAppInFront(on: Boolean) { appInFront = on; applyParking() }

    private val host = object : BuddyView.Host {
        override fun screen(): Pt = this@MochiService.screen()
        override fun size(): Float = lp?.width?.toFloat() ?: 0f
        override fun move(x: Float, y: Float) { bubble.dismiss(); val p = lp ?: return; val v = view ?: return; p.x = x.toInt(); p.y = y.toInt(); runCatching { wm.updateViewLayout(v, p) } }
        override fun position(): Pt = lp?.let { Pt(it.x.toFloat(), it.y.toFloat()) } ?: Pt(0f, 0f)
        override fun onTap() { runCatching { startActivity(MochiSheetActivity.intent(this@MochiService)) } }
        override fun onLongPress(anchor: View) {
            view?.setMood(Mood.THINKING)
            // The overlay window may lie outside the screen (parking), so the popup is not pushed back on-screen
            // by itself: open it towards the screen's centre.
            val onRight = position().x + size() / 2 > screen().x / 2
            val menu = PopupMenu(this@MochiService, anchor, if (onRight) Gravity.END else Gravity.START)
            menu.menu.add(0, 1, 0, "Ask Mochi")
            menu.menu.add(0, 5, 1, "What's on my screen?")
            menu.menu.add(0, 6, 1, if (voice?.active == true) "Stop voice control" else "Voice control")
            menu.menu.add(0, 2, 2, "Hide for an hour")
            val sizes = menu.menu.addSubMenu(0, 3, 3, "Size")
            BuddySize.values().forEachIndexed { i, s -> sizes.add(1, 10 + i, i, s.name) }
            menu.menu.add(0, 4, 4, "Mochi settings")
            menu.setOnMenuItemClickListener { item ->
                when (item.itemId) {
                    1 -> onTap()
                    6 -> setVoice(null)
                    5 -> runCatching { startActivity(MochiSheetActivity.intent(this@MochiService, prompt = MochiSheetActivity.PROMPT_SCREEN)) }
                    2 -> { prefs.hiddenUntil = System.currentTimeMillis() + HOUR_MS; refreshNow() }
                    4 -> startActivity(Intent(this@MochiService, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP).putExtra(MainActivity.EXTRA_TAB, MainActivity.TAB_PHONE))
                    in 10..12 -> { prefs.size = BuddySize.values()[item.itemId - 10]; refreshNow() }
                }
                true
            }
            menu.setOnDismissListener { view?.setMood(Mood.IDLE) }
            runCatching { menu.show() }.onFailure { Log.w(TAG, "mochi: menu could not open (${it.javaClass.simpleName})") }
        }
        override fun onPositionSettled(fx: Float, fy: Float) { prefs.posX = fx; prefs.posY = fy }
    }

    private fun notification(): Notification {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Mochi", NotificationManager.IMPORTANCE_MIN).apply { description = "Mochi is with you" })
        val open = PendingIntent.getActivity(this, 20, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val hide = PendingIntent.getService(this, 21, Intent(this, MochiService::class.java).setAction(ACTION_HIDE_HOUR), PendingIntent.FLAG_IMMUTABLE)
        val hidden = prefs.hiddenUntil > System.currentTimeMillis()
        val floating = prefs.buddyOn && !hidden
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_mochi_notif)
            .setContentTitle(when { hidden -> "Mochi is resting for a bit"; !prefs.buddyOn -> "Mochi is here, quietly"; else -> "Mochi is with you" })
            .setContentText(when { hidden -> "Back in under an hour."; !prefs.buddyOn -> "The floating buddy is off; Mochi still looks after the phone."; else -> "Floating over your apps. Long-press Mochi for the menu." })
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(open)
            .apply { if (floating) addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Hide for an hour", hide).build()) }
            .build()
    }

    companion object {
        private const val TAG = "Mochi"
        private const val CHANNEL = "mochi"
        private const val NOTE_ID = 30
        private const val HOUR_MS = 60L * 60 * 1000
        const val ACTION_HIDE_HOUR = "dev.blaise.leonis.mochi.HIDE_HOUR"

        @Volatile var instance: MochiService? = null
            private set

        /** True when Mochi is on at all (the service should run), buddy or not. */
        fun wanted(context: Context): Boolean = !MochiPrefs(context).mochiOff

        /**
         * Starts the service if it is not running, otherwise refreshes the running one in place. A
         * foreground start from the background can be refused (Android 12+); that is logged, not fatal.
         */
        fun start(context: Context) {
            val running = instance
            if (running != null) { running.refreshNow(); return }
            try {
                context.startForegroundService(Intent(context, MochiService::class.java))
            } catch (e: ForegroundServiceStartNotAllowedException) {
                Log.w(TAG, "mochi: the system refused a background start; Mochi returns when the app is opened")
            }
        }

        fun appInFront(on: Boolean) { instance?.setAppInFront(on) }

        /** Mochi's conversation panel is open over the app: the buddy stays, docked at a corner. */
        fun sheetOpen(on: Boolean) { instance?.let { s -> s.handler.post { s.setSheetOpen(on) } } }

        /** A nudge: the bubble when the buddy is on screen, otherwise a quiet notification. Any thread. */
        fun say(context: Context, line: String, action: BubbleAction, mood: Mood, keepMood: Boolean = false) {
            val app = context.applicationContext
            if (GeminiRelay.running) return   // nothing lands on the relay's cover
            val s = instance
            if (s == null) { Bubble.notify(app, line, action); return }
            s.handler.post { if (!s.sayHere(line, action, mood, keepMood)) Bubble.notify(app, line, action) }
        }

        /** Voice control on, off, or (null) the other way round: the Mochi tab, the sheet, the buddy's menu, talk mode. */
        fun voiceControl(context: Context, on: Boolean? = null) {
            val s = instance
            if (s == null) { if (on == false) return; start(context); android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ instance?.setVoice(on) }, 600); return }
            s.handler.post { s.setVoice(on) }
        }

        fun micOn(context: Context): Boolean = instance?.micForeground(true) ?: false
        fun micOff(context: Context) { instance?.micForeground(false) }

        /** Wake time: a sleepy buddy from last night's goodnight wakes up. */
        fun wake() { instance?.let { s -> s.handler.post { if (s.heldMood) { s.heldMood = false; s.view?.setMood(Mood.IDLE) } } } }

        /** The sheet mirrors its mood on the buddy. */
        fun mood(m: Mood) { instance?.handler?.post { instance?.view?.setMood(m) } }

        /** Re-read prefs and sky; stops the service when Mochi is off entirely. */
        fun refresh(context: Context) {
            if (MochiPrefs(context).mochiOff) { context.stopService(Intent(context, MochiService::class.java)); return }
            start(context)
        }
    }
}
