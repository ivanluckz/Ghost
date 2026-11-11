package dev.blaise.leonis.ghost

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue

/** Who the buddy is: the cloud ghost (default) or the Ghost-Prime ghost (the collab). */
enum class Identity { CLOUD, GHOST }

/** Read once by the painters (not Compose); refreshed from prefs when it changes. */
object IdentityState {
    /** Snapshot state: Compose screens and the painters' draw passes both follow a change. */
    var current: Identity by androidx.compose.runtime.mutableStateOf(Identity.CLOUD)
    fun load(context: Context) { current = GhostPrefs(context).identity }
}
