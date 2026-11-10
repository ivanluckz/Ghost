package dev.blaise.leonis.mochi.care

import android.app.ActivityOptions
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import dev.blaise.mochi.care.Note
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.lang.ref.WeakReference

/**
 * Mochi's view of the notification shade (design §5). Only runs once the person grants Notification
 * access in Settings; until then [NoteStore.notes] stays empty and the jobs say how to turn it on.
 * Nothing here leaves the phone: the text reaches the model only through list_notifications,
 * which the person has to ask for.
 */
class MochiNotificationListener : NotificationListenerService() {
    // The whole shade is fetched once, on connect; after that only the one notification that changed
    // is read (a chatty group or a progress bar must not mean a full transfer on every update).
    override fun onListenerConnected() {
        NoteStore.attach(this)
        val active = runCatching { activeNotifications?.toList() }.getOrNull().orEmpty()
        NoteStore.replace(active.mapNotNull { entry(it) })
    }
    override fun onListenerDisconnected() { NoteStore.detach(this) }
    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        sbn ?: return
        val e = entry(sbn)
        if (e == null) NoteStore.remove(sbn.key) else NoteStore.put(e)
    }
    override fun onNotificationRemoved(sbn: StatusBarNotification?) { sbn?.let { NoteStore.remove(it.key) } }
    override fun onDestroy() { NoteStore.detach(this); super.onDestroy() }

    /** One notification, or null when it is a group summary or can't be read (a bad parcel never crashes Mochi). */
    private fun entry(s: StatusBarNotification): NoteStore.Entry? = runCatching {
        val n = toNote(s) ?: return@runCatching null
        NoteStore.Entry(n, s.notification.contentIntent, s.notification.flags and Notification.FLAG_AUTO_CANCEL != 0)
    }.getOrNull()

    private fun toNote(s: StatusBarNotification): Note? {
        val n = s.notification ?: return null
        if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null   // the group's children are counted instead
        val x = n.extras
        val title = x.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = (x.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: x.getCharSequence(Notification.EXTRA_TEXT))?.toString()
        val template = x.getString(Notification.EXTRA_TEMPLATE).orEmpty()
        val people = n.category in PEOPLE_CATEGORIES || template.contains("MessagingStyle") ||
            !x.getParcelableArrayList(Notification.EXTRA_PEOPLE_LIST, android.app.Person::class.java).isNullOrEmpty()
        return Note(
            key = s.key, pkg = s.packageName, app = appLabel(s.packageName), title = title, text = text,
            postedMs = s.postTime, ongoing = s.isOngoing || !s.isClearable, category = n.category, people = people,
        )
    }

    private val labels = HashMap<String, String>()
    private fun appLabel(pkg: String) = labels.getOrPut(pkg) {
        runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() }.getOrDefault(pkg)
    }

    /** Opens what the notification points at, as a tap in the shade would. */
    fun open(key: String): Boolean {
        val e = NoteStore.entry(key) ?: return false
        val pi = e.contentIntent ?: return false
        val opts = ActivityOptions.makeBasic().apply {
            if (Build.VERSION.SDK_INT >= 34) setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED)
        }.toBundle()
        // The posting app may have cancelled its intent: that is "nothing to open", never a crash.
        if (runCatching { pi.send(this, 0, null, null, null, null, opts) }.isFailure) return false
        if (e.autoCancel) runCatching { cancelNotification(key) }
        return true
    }

    fun dismiss(key: String): Boolean = runCatching { cancelNotification(key) }.isSuccess

    companion object {
        private val PEOPLE_CATEGORIES = setOf(Notification.CATEGORY_MESSAGE, Notification.CATEGORY_CALL, Notification.CATEGORY_EMAIL, Notification.CATEGORY_MISSED_CALL)

        fun granted(context: Context): Boolean =
            context.getSystemService(NotificationManager::class.java)
                .isNotificationListenerAccessGranted(ComponentName(context, MochiNotificationListener::class.java))
    }
}

/** The shade as Mochi last saw it, shared by the jobs and the care engine. */
object NoteStore {
    /** Only what Mochi needs: the flattened text and how to open it (no icons or pictures kept). */
    data class Entry(val note: Note, val contentIntent: PendingIntent?, val autoCancel: Boolean)

    private val _notes = MutableStateFlow<List<Note>>(emptyList())
    val notes: StateFlow<List<Note>> = _notes
    private val byKey = LinkedHashMap<String, Entry>()
    @Volatile private var live: WeakReference<MochiNotificationListener>? = null

    /** What list_notifications last showed the model, kept across messages so "clear number 3" means the same one (cleared by New chat). */
    @Volatile var listed: List<Note> = emptyList()

    internal fun attach(l: MochiNotificationListener) { live = WeakReference(l) }
    internal fun detach(l: MochiNotificationListener) {
        if (live?.get() === l) { live = null; synchronized(byKey) { byKey.clear() }; _notes.value = emptyList() }
    }
    internal fun replace(entries: List<Entry>) = synchronized(byKey) { byKey.clear(); entries.forEach { byKey[it.note.key] = it }; publish() }
    internal fun put(e: Entry) = synchronized(byKey) { byKey[e.note.key] = e; publish() }
    internal fun remove(key: String) = synchronized(byKey) { if (byKey.remove(key) != null) publish() }
    internal fun entry(key: String): Entry? = synchronized(byKey) { byKey[key] }
    private fun publish() { _notes.value = byKey.values.map { it.note } }

    /** Null while Notification access is off or the listener is not connected yet. */
    val listener: MochiNotificationListener? get() = live?.get()
}
