package dev.blaise.leonis.remote

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import android.util.Log
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * The one relay engine of the process, shared by the screens, RelayService, PollJobService and the
 * Deny action. Everything touching the engine runs on one thread, so the reducer's steps (and the
 * seq reservations) never interleave. The screens read [state].
 */
object RemoteHub {
    private const val TAG = "leonis"
    private val thread = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "leonis-relay").apply { isDaemon = true } }

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state
    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected

    private lateinit var appContext: Context
    private lateinit var vault: KeyVault
    private lateinit var notes: RelayNotifications
    private var engine: RemoteEngine? = null
    private var lastPhase: Phase? = null

    fun init(context: Context): RemoteHub {
        synchronized(this) {
            if (engine != null) return this
            appContext = context.applicationContext
            dev.blaise.leonis.control.PhoneControl.init(appContext)
            vault = KeyVault(appContext)
            notes = RelayNotifications(appContext)
            notes.ensureChannels()
            val initial = RemoteSession.restore(vault.load())
            _state.value = initial
            lastPhase = initial.phase
            val host = object : EngineHost {
                override fun persist(p: Persisted) = vault.save(p)
                override fun notify(n: PhoneNotification) = notes.post(n)
                override fun cancelNotification(tag: String) = notes.cancel(tag)
                override fun onState(s: State) {
                    _state.value = s
                    phaseChanged(s.phase)
                }
                override fun onConnected(connected: Boolean) { _connected.value = connected }
                override fun log(message: String) { Log.i(TAG, message) }
            }
            // v2 P6: the direct LAN link; its callbacks hop onto the relay thread like everything else.
            val lan = LanClient(
                session = { _state.value.session }, device = deviceName(),
                onMessage = { m -> dispatch(Event.LanMessage(m, now())) },
                onState = { up -> dispatch(Event.LanState(up)) },
                log = { Log.i(TAG, it) },
            )
            engine = RemoteEngine(initial, RelayClient { _state.value.server }, host, post = { thread.execute(it) }, lan = lan,
                devices = dev.blaise.leonis.control.PhoneControl.handler)   // v2 P7
            // Expire reassembly and a pairing nobody answered.
            thread.scheduleWithFixedDelay({ withEngine { it.dispatch(Event.Tick(System.currentTimeMillis())) } }, 15, 15, TimeUnit.SECONDS)
            if (initial.phase == Phase.PAIRED) PollJobService.schedule(appContext)
        }
        return this
    }

    private fun withEngine(block: (RemoteEngine) -> Unit) {
        val e = engine ?: return
        try {
            block(e)
        } catch (x: Exception) {
            Log.w(TAG, "relay: step failed (${x.javaClass.simpleName})")
        }
    }

    private fun phaseChanged(phase: Phase) {
        if (phase == lastPhase) return
        lastPhase = phase
        if (phase == Phase.PAIRED) PollJobService.schedule(appContext) else PollJobService.cancel(appContext)
    }

    fun dispatch(event: Event, then: (() -> Unit)? = null) {
        thread.execute {
            withEngine { it.dispatch(event) }
            then?.invoke()
        }
    }

    /** Keep the stream open while the app is on screen or RelayService runs. */
    fun hold() = thread.execute { withEngine { it.hold() } }
    fun release() = thread.execute { withEngine { it.release() } }

    fun pollOnce(done: () -> Unit) {
        thread.execute {
            withEngine { it.pollOnce() }
            done()
        }
    }

    fun now() = System.currentTimeMillis()
    fun newId(): String = "p" + UUID.randomUUID().toString().replace("-", "").take(12)

    /** Generates the ephemeral X25519 pair on the relay thread and sends `hello`. */
    fun pair(codeKey: ByteArray, server: String) {
        thread.execute {
            withEngine {
                val eph = RelayCrypto.generateEphemeral()
                it.dispatch(Event.StartPairing(codeKey, server, deviceName(), appVersion(), eph, now()))
            }
        }
        RelayService.start(appContext)
    }

    fun send(text: String) {
        dispatch(Event.Send(newId(), text, now()))
        RelayService.start(appContext)
    }

    fun resend(requestId: String, asPublic: Boolean) {
        dispatch(Event.Resend(requestId, newId(), asPublic, now()))
        RelayService.start(appContext)
    }

    var stayConnected: Boolean
        get() = vault.stayConnected
        set(v) {
            vault.stayConnected = v
            if (v) RelayService.start(appContext)
        }

    private fun deviceName(): String =
        Settings.Global.getString(appContext.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() }
            ?: "${Build.MANUFACTURER} ${Build.MODEL}"

    private fun appVersion(): String = try {
        appContext.packageManager.getPackageInfo(appContext.packageName, PackageManager.PackageInfoFlags.of(0)).versionName ?: "0"
    } catch (e: PackageManager.NameNotFoundException) {
        "0"
    }
}
