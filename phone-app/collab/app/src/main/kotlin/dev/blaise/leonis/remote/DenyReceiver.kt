package dev.blaise.leonis.remote

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The approval notification's only action. Allow always happens in the app. */
class DenyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val requestId = intent.getStringExtra(EXTRA_REQUEST) ?: return
        val callId = intent.getStringExtra(EXTRA_CALL) ?: return
        val pending = goAsync()
        val hub = RemoteHub.init(context)
        hub.dispatch(Event.Deny(requestId, callId, hub.now())) { pending.finish() }
        RelayNotifications(context).cancel("approval:$requestId:$callId")
    }

    companion object {
        const val EXTRA_REQUEST = "requestId"
        const val EXTRA_CALL = "callId"
    }
}
