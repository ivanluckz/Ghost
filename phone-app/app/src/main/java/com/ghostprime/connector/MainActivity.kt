package com.ghostprime.connector

import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

// Three pages behind one head of glass (Stage). ASSISTANT: see AssistantPanel. CONNECTION: pair with the laptop (QR deep link,
// pasted link or the three fields), grant the two permissions the laptop needs to drive this phone, start/stop the connector; a 1 s
// ticker keeps every status word current. CONTROL LAPTOP: the reverse direction, see ControlPanel.
class MainActivity : AppCompatActivity() {
    companion object {
        @Volatile var front = false; private set
        @Volatile private var open: MainActivity? = null
        /** Makes room for the app that was in front before this one. */
        fun stepBack() { open?.run { runOnUiThread { moveTaskToBack(true) } } }

        // The tabs, from the left.
        private const val ASSISTANT = 0
        private const val CONTROL = 2

        /** An address that only exists inside a home or school network, as a laptop next to the phone has. */
        private val NEARBY = Regex("(10|127)(\\.\\d{1,3}){3}|(192\\.168|169\\.254|172\\.(1[6-9]|2\\d|3[01]))(\\.\\d{1,3}){2}|[a-z0-9-]*[a-z][a-z0-9-]*(\\.(local|lan))?|\\[?(::1|fe80:.*|f[cd][0-9a-f]{2}:.*)", RegexOption.IGNORE_CASE)
    }

    private lateinit var host: EditText
    private lateinit var port: EditText
    private lateinit var token: EditText
    private lateinit var stage: Stage
    private lateinit var pages: List<Page>
    private lateinit var tabs: GlassChoice
    private lateinit var tabAssistant: TextView
    private lateinit var tabControl: TextView
    private lateinit var assistant: AssistantPanel
    private lateinit var link: GlassDrawable
    private lateinit var control: ControlPanel
    private val ui = Handler(Looper.getMainLooper())
    private val REQ_CAPTURE = 7001
    private var tab = ASSISTANT
    private var waitingConfirms = 0
    private var version = ""
    private var linkWord = "Offline"
    private var linkColour = R.color.gp_text_3

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Engine.init(this)
        setContentView(R.layout.activity_main)
        stage = findViewById(R.id.root)
        stage.edgeToEdge(this)
        host = findViewById(R.id.host)
        port = findViewById(R.id.port)
        token = findViewById(R.id.token)
        tabs = findViewById(R.id.tabs)
        tabAssistant = findViewById(R.id.tabAssistant)
        tabControl = findViewById(R.id.tabControl)
        pages = listOf(findViewById(R.id.assistantPage), findViewById(R.id.connectionPane), findViewById(R.id.chatScroll))
        val assistantPane = findViewById<Pane>(R.id.assistantPane)
        assistant = AssistantPanel(this, pages[ASSISTANT], assistantPane)
        control = ControlPanel(this, stage)
        for ((page, over) in pages.zip(listOf(assistantPane, null, findViewById<Pane>(R.id.controlPane)))) stage.add(page, over)
        link = GlassDrawable(this, Gp.dp(this, 26f), GlassBody.HOT).also { findViewById<View>(R.id.linkCard).background = it }
        Gp.alive(findViewById(R.id.connectionPane))
        Gp.alive(findViewById(R.id.head))
        assistant.onStatus = { renderHeader(); renderTabs() }
        findViewById<View>(R.id.headNew).setOnClickListener { assistant.newChat() }
        findViewById<View>(R.id.headSettings).setOnClickListener { assistant.toggleSettings() }
        Gp.lead(findViewById(R.id.pastePair), R.drawable.ic_copy, 16)
        Gp.lead(findViewById(R.id.save), R.drawable.ic_reload, 16)
        control.onConfirmCount = { n -> if (n != waitingConfirms) { waitingConfirms = n; renderTabs() } }

        version = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: ""

        host.setText(Prefs.host(this))
        port.setText(Prefs.port(this).toString())
        token.setText(Prefs.token(this))

        tabs.onChoose = { showTab(it) }
        tabs.addOnLayoutChangeListener { v, l, _, r, _, wasL, _, wasR, _ -> if (r - l != wasR - wasL) v.post { renderTabs() } }

        findViewById<Button>(R.id.save).setOnClickListener {
            Prefs.save(this, host.text.toString().trim(), port.text.toString().toIntOrNull() ?: 8731, token.text.toString().trim())
            Toast.makeText(this, "Saved", Toast.LENGTH_SHORT).show()
            restartBridge()
            restartControl()
        }
        findViewById<Button>(R.id.pastePair).setOnClickListener {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val text = cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString()?.trim().orEmpty()
            if (!applyPairing(runCatching { Uri.parse(text) }.getOrNull())) {
                Toast.makeText(this, "No pairing link on the clipboard", Toast.LENGTH_LONG).show()
            }
        }
        findViewById<Button>(R.id.accessibility).setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            Toast.makeText(this, "Installed apps → Ghost-Prime → On (greyed out? App info → ⋮ → Allow restricted settings)", Toast.LENGTH_LONG).show()
        }
        findViewById<Button>(R.id.screen).setOnClickListener { requestScreenCapture() }
        findViewById<Button>(R.id.start).setOnClickListener { startConnector() }
        findViewById<Button>(R.id.stop).setOnClickListener { stopConnector() }

        showTab(savedInstanceState?.getInt("tab") ?: ASSISTANT)
        savedInstanceState?.getString("words")?.let { assistant.words = it }
        (lastCustomNonConfigurationInstance as? AssistantPanel.Typed)?.let { assistant.restore(it) }
        // Opened from the pairing QR (not again on rotate), and pairing asks by itself. Otherwise whoever has a key but never got to answer is asked here.
        if (savedInstanceState == null && !applyPairing(intent?.data)) assistant.allowNotifications()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", tab)
        outState.putString("words", assistant.words)
    }

    @Deprecated("Deprecated in Java")
    override fun onRetainCustomNonConfigurationInstance(): Any = assistant.typed()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyPairing(intent.data)
    }

    private fun showTab(which: Int) {
        if (which != tab) WindowCompat.getInsetsController(window, stage).hide(WindowInsetsCompat.Type.ime()) // its field goes with the page
        tab = which
        tabs.choose(which)
        assistant.front(which == ASSISTANT)
        stage.show(pages[which])
        findViewById<View>(R.id.headTools).visibility = if (which == ASSISTANT) View.VISIBLE else View.GONE
        renderTabs()
        renderHeader()
    }

    private fun renderTabs() {
        // What waits for your yes must be visible from the other tabs too: words plus the warn colour.
        tabAssistant.badge("Assistant", if (Engine.question != null && tab != ASSISTANT) "needs you" else "", tab != ASSISTANT)
        tabControl.badge("Control laptop", if (waitingConfirms > 0) "$waitingConfirms waiting" else "", tab != CONTROL)
    }

    private fun TextView.badge(name: String, more: String, lit: Boolean) {
        // On a small phone the name of a tab takes both lines. Then only the number stands behind it.
        val full = width > 0 && ' ' in name && paint.measureText(name) > width - paddingLeft - paddingRight
        val words = if (more.isEmpty()) name else if (full) "$name\u00a0·\u00a0${more.substringBefore(' ')}" else "$name\n$more"
        if (text.toString() != words) text = words
        contentDescription = if (more.isEmpty()) null else "$name, $more"
        if (more.isNotEmpty() && lit) setTextColor(ContextCompat.getColor(context, R.color.gp_warn_ink))
        else setTextColor(ContextCompat.getColorStateList(context, R.color.text_choice))
    }

    // ghostprime://pair?host=…&port=…&key=… (the QR in Ghost-Prime's Settings). Returns false when the link isn't a
    // pairing link. Any web page or message can hold such a link, and the computer it names can then see and use this
    // phone: so the user is asked first, with the address in plain sight. With "token" in place of "key" it comes from a
    // laptop app that knows no locked line (Line.kt).
    private fun applyPairing(uri: Uri?): Boolean {
        if (uri == null || uri.scheme != "ghostprime" || uri.host != "pair") return false
        val h = uri.getQueryParameter("host")?.trim().orEmpty()
        val p = uri.getQueryParameter("port")?.toIntOrNull() ?: 8731
        val t = uri.getQueryParameter("key")?.trim().orEmpty()
        if (!Regex("[A-Za-z0-9.:\\[\\]-]+").matches(h) || t.isEmpty()) {
            Toast.makeText(this, if (uri.getQueryParameter("token") == null) "That pairing link is incomplete" else "This code is from an older Ghost-Prime. Update it on the laptop, then scan the new code.", Toast.LENGTH_LONG).show()
            return true
        }
        if (h == Prefs.host(this) && p == Prefs.port(this) && t == Prefs.token(this)) pair(h, p, t) // the same computer again
        else AlertDialog.Builder(this)
            .setTitle("Connect to $h?")
            .setMessage("That computer will be able to see this phone's screen and use the phone. Connect only if you just scanned the code that Ghost-Prime shows on your own laptop." +
                if (NEARBY.matches(h)) "" else "\n\nCareful: this address is not in your own network.")
            .setPositiveButton("Connect", null)
            .setNegativeButton("Not now", null)
            .show().also { d -> d.getButton(AlertDialog.BUTTON_POSITIVE).onYes(1500) { d.dismiss(); pair(h, p, t) } } // a web page may have had you tapping
            .getButton(AlertDialog.BUTTON_POSITIVE).run {
                if (NEARBY.matches(h)) return@run
                setBackgroundResource(R.drawable.glass_button) // the red button is the one to press, and here it shouldn't be this one
                setTextColor(ContextCompat.getColorStateList(context, R.color.text_button))
            }
        return true
    }

    /** Saves it, fills the form and connects straight away. */
    private fun pair(h: String, p: Int, t: String) {
        Prefs.save(this, h, p, t)
        host.setText(h)
        port.setText(p.toString())
        token.setText(t)
        Notifications.ensurePermission(this)
        restartBridge()
        restartControl()
        Toast.makeText(this, "Paired with $h — connecting…", Toast.LENGTH_LONG).show()
    }

    override fun onResume() {
        super.onResume()
        front = true
        open = this
        GhostPet.refresh() // it steps aside while the app itself is open
        Motion.resumeLoops()
        Notifications.clearAttention(this)
        tick()
        control.start()
        WakeService.startIfWanted(this) // Android only allows it from here, with the app on screen
        BridgeService.startIfWanted(this)
    }

    override fun onPause() {
        super.onPause()
        front = false
        open = null
        GhostPet.refresh()
        assistant.stopListening()
        Motion.pauseLoops()
        ui.removeCallbacksAndMessages(null)
        control.stop()
    }

    override fun onDestroy() {
        control.destroy()
        assistant.destroy()
        super.onDestroy()
    }

    private fun restartControl() {
        control.stop()
        control.start()
    }

    private fun tick() {
        val a11y = GhostAccessibilityService.isReady()
        val screen = ScreenCaptureService.isReady()
        val bridge = BridgeService.connected
        val running = BridgeService.active
        val paired = Prefs.host(this).isNotBlank()
        val where = "${Prefs.host(this)}:${Prefs.port(this)}"
        val err = BridgeService.lastError

        // Status is always a word and a colour: success connected, warn waiting, danger a problem.
        val (word, detail, colour) = when {
            !paired -> Triple("Not paired", "Scan the QR in Ghost-Prime → Settings → Pair your phone, or fill in Pairing below.", R.color.gp_danger)
            bridge -> Triple("Connected", "Connected to the laptop at $where", R.color.gp_success)
            running && err.startsWith("wrong token") -> Triple("Wrong token", "The laptop refused the token. Scan the pairing QR again.", R.color.gp_danger)
            running -> Triple("Connecting", if (err.isNotEmpty()) "Laptop $where: $err" else "Looking for the laptop at $where…", R.color.gp_warn)
            else -> Triple("Stopped", "The connector is off, so the laptop can't use this phone. Tap Start connector.", R.color.gp_danger)
        }
        findViewById<TextView>(R.id.linkStatus).text = word
        findViewById<TextView>(R.id.linkDetail).text = detail
        Gp.light(findViewById(R.id.linkDot), colour)
        Gp.light(this, colour).let { if (it != link.tint) link.tint(it, .5f) }
        linkWord = word
        linkColour = colour
        renderHeader()
        findViewById<Button>(R.id.start).apply {
            isEnabled = paired && !running
            text = if (running) "Running" else "Start connector"
        }
        findViewById<Button>(R.id.stop).isEnabled = running

        findViewById<TextView>(R.id.a11yStatus).apply {
            text = if (a11y) "On" else "Off · the laptop can't tap or read the screen"
            setTextColor(ContextCompat.getColor(this@MainActivity, if (a11y) R.color.gp_success else R.color.gp_danger_ink))
        }
        findViewById<Button>(R.id.accessibility).text = if (a11y) "Settings" else "Turn on"
        findViewById<TextView>(R.id.screenStatus).apply {
            text = if (screen) "Granted" else if (a11y) "Not needed while Accessibility is on" else "Not granted · no screenshots"
            setTextColor(ContextCompat.getColor(this@MainActivity, if (screen || a11y) R.color.gp_success else R.color.gp_warn_ink))
        }
        findViewById<Button>(R.id.screen).text = if (screen) "Again" else "Grant"
        findViewById<TextView>(R.id.deviceLine).text = "This phone: ${Prefs.deviceName()} · v$version"
        assistant.tick()
        ui.postDelayed({ tick() }, 1000)
    }

    // Header live line: the Assistant's state on its tab, the laptop link elsewhere.
    private fun renderHeader() {
        val (word, colour) = if (tab == ASSISTANT) assistant.status() else linkWord to linkColour
        Gp.light(findViewById(R.id.headerDot), colour)
        findViewById<TextView>(R.id.headerStatus).run {
            text = word
            maxLines = if (colour == R.color.gp_warn) 2 else 1 // what needs you must be read to its end, on a small phone too
        }
    }

    private fun requestScreenCapture() {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        // From Android 14 on it would also offer one app alone, and then the laptop sees that one and nothing else.
        startActivityForResult(if (Build.VERSION.SDK_INT >= 34) mpm.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else mpm.createScreenCaptureIntent(), REQ_CAPTURE)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_CAPTURE && resultCode == Activity.RESULT_OK && data != null) {
            val i = Intent(this, ScreenCaptureService::class.java)
                .putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, resultCode)
                .putExtra(ScreenCaptureService.EXTRA_DATA, data)
            ContextCompat.startForegroundService(this, i)
            Toast.makeText(this, "Screen capture granted", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == AssistantPanel.REQ_WAKE && grantResults.isNotEmpty()) { // empty: nobody has answered
            assistant.onWakePermission(grantResults[0] == PackageManager.PERMISSION_GRANTED)
        }
        if (requestCode == Ears.REQ_MIC) {
            assistant.onMicPermission(grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED)
        }
        if (requestCode == ControlPanel.REQ_MIC) {
            control.onMicPermission(grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED)
        }
    }

    private fun startConnector() {
        if (host.text.toString().isBlank()) {
            Toast.makeText(this, "Set the laptop address first", Toast.LENGTH_LONG).show()
            return
        }
        Notifications.ensurePermission(this)
        Prefs.save(this, host.text.toString().trim(), port.text.toString().toIntOrNull() ?: 8731, token.text.toString().trim())
        BridgeService.start(this)
    }

    private fun stopConnector() {
        Prefs.saveLink(this, false)
        stopService(Intent(this, BridgeService::class.java))
        stopService(Intent(this, ScreenCaptureService::class.java))
    }

    private fun restartBridge() {
        stopService(Intent(this, BridgeService::class.java))
        if (host.text.toString().isNotBlank()) {
            BridgeService.start(this)
        }
    }
}
