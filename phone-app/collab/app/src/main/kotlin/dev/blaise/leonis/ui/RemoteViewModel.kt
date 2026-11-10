package dev.blaise.leonis.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import dev.blaise.leonis.remote.Event
import dev.blaise.leonis.remote.Mode
import dev.blaise.leonis.remote.Phase
import dev.blaise.leonis.remote.RemoteHub

/** The screens' handle on the process-wide relay engine. */
class RemoteViewModel(app: Application) : AndroidViewModel(app) {
    private val hub = RemoteHub.init(app)
    val state = hub.state
    val connected = hub.connected

    fun pair(codeKey: ByteArray, server: String) = hub.pair(codeKey, server)
    fun cancelPairing() = hub.dispatch(Event.CancelPairing)
    fun forget() = hub.dispatch(Event.Forget(hub.now()))
    fun send(text: String) = hub.send(text)
    fun sendAsPublic(requestId: String) = hub.resend(requestId, asPublic = true)
    fun retry(requestId: String) = hub.resend(requestId, asPublic = false)
    fun select(conversationId: String?) = hub.dispatch(Event.SelectConversation(conversationId))
    fun setPrivate(isPrivate: Boolean) = hub.dispatch(Event.SetPrivate(isPrivate))
    fun setMode(mode: Mode) = hub.dispatch(Event.SetMode(mode))
    fun approve(requestId: String, callId: String) = hub.dispatch(Event.Approve(requestId, callId, hub.now()))
    fun deny(requestId: String, callId: String) = hub.dispatch(Event.Deny(requestId, callId, hub.now()))
    fun disarm(requestId: String, callId: String) = hub.dispatch(Event.Disarm(requestId, callId))
    fun cancel(requestId: String) = hub.dispatch(Event.Cancel(requestId, hub.now()))
    fun sync() = hub.dispatch(Event.Sync(hub.now()))
    fun seen(alertId: String) = hub.dispatch(Event.Seen(alertId, hub.now()))
    fun dismissNotice() = hub.dispatch(Event.DismissNotice)

    /** On opening the app: sync when paired and the last sync is over 2 min old. */
    fun syncIfStale() {
        val s = state.value
        if (s.phase == Phase.PAIRED && hub.now() - s.lastSyncAt > 2 * 60_000L) sync()
    }

    fun hold() = hub.hold()
    fun release() = hub.release()

    var stayConnected: Boolean
        get() = hub.stayConnected
        set(v) { hub.stayConnected = v }
}
