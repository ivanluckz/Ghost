package com.ghostprime.connector

import android.graphics.Insets
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsets.Type
import android.view.WindowInsetsAnimation
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import java.util.concurrent.CountDownLatch
import kotlin.math.abs

// The app's own screens on phones of other shapes, with the keyboard, and while something moves (Stage.kt): nothing gets lost behind
// the glass, what you read stays where it is, and what turns doesn't keep the whole screen busy.
@RunWith(AndroidJUnit4::class)
class StageTest {
    @get:Rule val phone = Phone()
    @After fun back() = RuntimeEnvironment.setFontScale(1f)

    private val window get() = phone.activity.window.decorView
    private fun <T : View> find(id: Int): T = phone.activity.findViewById(id)
    private fun px(dp: Int) = Gp.px(phone.app, dp)
    private val tabs = listOf(R.id.tabAssistant, R.id.tabConnection, R.id.tabControl)
    private val pages = listOf(R.id.assistantPage, R.id.connectionPane, R.id.chatScroll)

    /** Lets a page glide to where it is going. It only moves when it is drawn. */
    private fun settle() { phone.rest(); phone.shot(); phone.rest() }

    /** Nothing is under a bar, and no word is cut off, except in texts with one of the words of [short]. */
    private fun clear(what: String, free: Rect = phone.free(), short: List<String> = emptyList()) {
        assertEquals("$what: behind a bar", emptyList<String>(), window.covered(free))
        assertEquals("$what: cut off", emptyList<String>(), window.cut().filter { t -> short.none { it in t } })
        assertEquals("$what: hard to tap", emptyList<String>(), window.awkward())
        val part = Rect()
        val hidden = window.all().filter { v -> v.isShown && v.isClickable && generateSequence(v.parent as? View) { it.parent as? View }.none { it is ScrollView || it is HorizontalScrollView } }
            .filter { !it.getGlobalVisibleRect(part) || part.width() < it.width || part.height() < it.height }.map { "$it" }.toList()
        assertEquals("$what: only partly there", emptyList<String>(), hidden)
        val torn = window.all().filterIsInstance<TextView>().filter { it.isShown && it !is EditText && it.layout != null }.flatMap { t ->
            val l = t.layout
            (0 until l.lineCount - 1).map { t.text.substring(l.getLineStart(it), l.getLineEnd(it)) }.filter { it.last().isLetterOrDigit() }
        }.toList()
        assertEquals("$what: words torn apart", emptyList<String>(), torn)
    }

    /** A finger that pulls the page up by [by] pixels, or down when that is negative. */
    private fun drag(by: Int) {
        val x = window.width / 2f; val y = window.height * .45f + by / 2f
        val start = SystemClock.uptimeMillis()
        fun finger(what: Int, at: Float) { window.dispatchTouchEvent(MotionEvent.obtain(start, SystemClock.uptimeMillis(), what, x, at, 0)); phone.rest(16) }
        finger(MotionEvent.ACTION_DOWN, y)
        for (i in 1..12) finger(MotionEvent.ACTION_MOVE, y - by * i / 12f)
        repeat(4) { finger(MotionEvent.ACTION_MOVE, y - by) } // it stops before it lets go, so nothing flies on
        finger(MotionEvent.ACTION_UP, y - by)
        phone.rest()
    }

    /** Whether a view is there to be seen and tapped. */
    private fun inSight(v: View) = Rect().let { v.isShown && v.getGlobalVisibleRect(it) && it.height() == v.height && it.top >= phone.free().top }

    @Test fun aSmallPhoneWithLargeLetters() {
        RuntimeEnvironment.setQualifiers("+w320dp-h568dp-xhdpi")
        RuntimeEnvironment.setFontScale(1.3f)
        phone.open()
        val head = find<View>(R.id.head)
        for ((i, tab) in tabs.withIndex()) {
            phone.tap(tab)
            clear("tab $i")
            phone.picture("small-$i")
            val page = find<Page>(pages[i])
            if (i == 2) continue // an empty chat has nothing to scroll
            assertTrue(inSight(head))
            drag(px(110))
            assertTrue("tab $i was scrolled", page.scrollY > px(60))
            // Without a composer below, there is enough left to read.
            assertEquals("the head makes room for reading", if (i == 0) View.INVISIBLE else View.VISIBLE, head.visibility)
            phone.picture("small-$i-reading")
            drag(-px(40))
            assertTrue("and comes back with the finger", inSight(head))
            page.toEnd(); settle()
            clear("the end of tab $i")
            assertTrue("the app's own scrolling leaves it alone", inSight(head))
        }
        phone.tap(R.id.tabAssistant)
        phone.tap(R.id.headSettings)
        clear("settings")
        phone.picture("small-settings")
        phone.tap(R.id.headSettings)
        everyStateOfATask("small")
    }

    /** What a task shows on the way, on a screen of another shape: an approval, a question, the end, and the end after Stop. */
    private fun everyStateOfATask(shape: String) {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Buy Sony WH-1000XM5 for $279.99", "details" to "Amazon · to your home address · card ending in 4242"))),
            Turn("", listOf(use("ask_user", "question" to "Amazon wants the 6-digit code it just texted you. What is it?"))), Turn("Ordered. It should arrive on Friday.", emptyList()),
            Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        val pane = find<Pane>(R.id.assistantPane); val head = find<View>(R.id.head)
        /** The whole card can be seen: what it asks, and the buttons for the answer. */
        fun allOf(what: String) {
            settle()
            clear(what)
            phone.picture("$shape-$what")
            val card = pane.asks!!.place()
            val top = if (pane.up.isShown) pane.up.place().bottom else if (head.isShown) head.place().bottom else phone.free().top
            val end = pane.down.place().top + pane.foot!!.saved // the switch above the composer may have made room, too
            assertTrue("$what: ${card.toShortString()} is between $top and $end", card.top >= top && card.bottom <= end)
        }
        Engine.submit("Buy me the Sony WH-1000XM5")
        phone.until("the approval card") { Engine.question != null }
        allOf("approval")
        if (shape == "small") {
            assertFalse("the head has made room", head.isShown)
            drag(-px(40))
            assertTrue("a finger brings it back, and what hangs below it", inSight(head) && inSight(pane.up))
            drag(px(60))
            assertFalse("and sends it away", head.isShown || pane.up.isShown)
        }
        Engine.resolve(Engine.question!!, true)
        phone.until("the question") { Engine.question?.approval == false }
        allOf("question")
        Engine.resolve(Engine.question!!, "123456")
        phone.until("the end") { !Engine.running }
        settle()
        val short = listOf("Ready ·", "Answered")
        clear("done", short = short)
        assertTrue("all is back", inSight(head) && inSight(pane.up) && find<Page>(R.id.assistantPage).atEnd(1))
        phone.picture("$shape-done")
        Engine.submit("Send it")
        phone.until("the second approval card") { Engine.question != null }
        Engine.stopAll()
        phone.until("the end") { !Engine.running }
        settle()
        clear("stopped", short = short)
        phone.picture("$shape-stopped")

        FakeLaptop(listOf("user" to "Clean up my Downloads folder", "assistant" to "There are 214 files. Shall I delete the 38 installers?"),
            listOf("Delete 38 files?" to "Old installers in Downloads, 2.6 GB. They go to the recycle bin."), mirroring = false).use { laptop ->
            phone.pair(laptop)
            phone.tap(R.id.tabControl)
            val cards = find<ViewGroup>(R.id.confirmList); val chat = find<ViewGroup>(R.id.chatList)
            phone.until("the laptop's chat and its question") { cards.childCount == 1 && chat.childCount == 3 }
            settle()
            phone.picture("$shape-control-asks")
            clear("the laptop asks", short = short)
            for (id in listOf(R.id.confirmTitle, R.id.confirmDetail, R.id.confirmNo, R.id.confirmYes)) assertTrue("$shape: ${phone.app.resources.getResourceEntryName(id)} can be seen", inSight(find(id)))
            assertTrue("the chat rests on its last message", find<Page>(R.id.chatScroll).atEnd(1))
            val last = chat.getChildAt(2).place(); val card = cards.getChildAt(0).place()
            assertTrue("${last.toShortString()} ends above ${card.toShortString()}", last.bottom <= card.top)
            val note = find<View>(R.id.controlNote)
            assertFalse("the question comes before the note that the mirror is off", note.isShown)
            find<View>(R.id.confirmNo).performClick()
            phone.until("the answer to arrive") { cards.childCount == 0 }
            phone.rest()
            assertTrue("now there is room for it", note.isShown)
        }
    }

    @Test fun sideways() {
        RuntimeEnvironment.setQualifiers("+w891dp-h411dp-land")
        phone.open()
        for ((i, tab) in tabs.withIndex()) {
            phone.tap(tab)
            clear("tab $i")
            phone.picture("sideways-$i")
            val free = find<Page>(pages[i]).let { it.height - it.paddingTop - it.paddingBottom }
            assertTrue("$free pixels are left to read in tab $i", free > phone.free().height() * if (i == 2) .4f else .5f) // the last has a line of advice, too
        }
        phone.tap(R.id.tabAssistant)
        phone.tap(R.id.headSettings)
        clear("settings")
        phone.picture("sideways-settings")
        phone.tap(R.id.headSettings)
        val free = phone.covers(Type.ime(), Insets.of(0, 0, 0, px(220)))
        clear("with the keyboard", free)
        phone.picture("sideways-keyboard")
        phone.covers(Type.ime(), Insets.NONE)
        everyStateOfATask("sideways")
    }

    @Test fun aTablet() {
        RuntimeEnvironment.setQualifiers("+w820dp-h1180dp-320dpi")
        phone.open()
        for ((i, tab) in tabs.withIndex()) { phone.tap(tab); clear("tab $i"); phone.picture("tablet-$i") }
        phone.tap(R.id.tabAssistant)
        phone.tap(R.id.headSettings)
        phone.picture("tablet-settings")
    }

    @Test fun everyEndCanBeReachedAboveTheKeyboard() {
        phone.bars(gestures = false)
        phone.open()
        for ((i, tab) in tabs.withIndex()) {
            phone.tap(tab)
            val free = phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
            clear("tab $i", free)
            find<Page>(pages[i]).toEnd(); settle()
            val end = (find<Page>(pages[i]).body as ViewGroup).let { it.getChildAt(it.childCount - 1).place().bottom }
            val foot = listOf(R.id.assistantPane, null, R.id.controlPane)[i]?.let { find<Pane>(it).down.place().top } ?: free.bottom
            assertTrue("the last line of tab $i ends at $end, above $foot", end <= foot)
            phone.picture("keyboard-$i")
            phone.covers(Type.ime(), Insets.NONE)
        }
    }

    @Test fun theFieldYouTypeInStaysAboveTheKeyboard() {
        phone.open()
        phone.tap(R.id.tabConnection)
        val token = find<EditText>(R.id.token)
        find<Page>(R.id.connectionPane).toEnd(); settle()
        token.requestFocus()
        var free = phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
        assertTrue("${token.place()} is above ${free.bottom}", token.place().bottom <= free.bottom && token.place().top >= find<View>(R.id.head).place().bottom)
        phone.covers(Type.ime(), Insets.NONE)

        phone.tap(R.id.tabAssistant)
        phone.tap(R.id.headSettings)
        val key = window.all().filterIsInstance<EditText>().first { it.isShown && it.hint == "API key" }
        key.requestRectangleOnScreen(Rect(0, 0, key.width, key.height), true)
        key.requestFocus(); phone.rest()
        val sheet = find<Pane>(R.id.assistantPane).sheet!!
        val high = sheet.height
        free = phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
        assertTrue("${key.place()} is above ${free.bottom}", key.place().bottom <= free.bottom)
        assertEquals("the sheet keeps its size and goes on behind the keyboard", high, sheet.height)
        clear("settings", free)
        phone.picture("keyboard-settings")
    }

    @Test fun theKeyboardTakesEverythingAlong() {
        phone.ai(FakeAi(Turn(List(40) { "Line $it of a long answer." }.joinToString("\n"), emptyList())))
        phone.accessibility()
        phone.open()
        Engine.submit("Tell me a lot")
        phone.until("the answer") { !Engine.running }
        settle()
        phone.slowly()
        val down = find<Pane>(R.id.assistantPane).down
        val last = window.all().filterIsInstance<TextView>().last { it.isShown && "Line 39" in it.text }
        fun foot() = down.place().bottom
        fun text() = last.place().bottom
        val foot = foot(); val text = text()
        val decor = window
        val slide = WindowInsetsAnimation(Type.ime(), null, 250)
        decor.dispatchWindowInsetsAnimationPrepare(slide)
        val all = WindowInsets.Builder(decor.rootWindowInsets).setInsets(Type.ime(), Insets.of(0, 0, 0, px(320))).setVisible(Type.ime(), true).build()
        decor.dispatchApplyWindowInsets(all)
        phone.rest(16)
        decor.dispatchWindowInsetsAnimationStart(slide, WindowInsetsAnimation.Bounds(Insets.NONE, Insets.of(0, 0, 0, px(320))))
        assertEquals("the composer starts from where it was", foot, foot())
        assertTrue("and so does the text: $text, ${text()}", abs(text - text()) <= 1)
        slide.fraction = .5f
        decor.dispatchWindowInsetsAnimationProgress(all, listOf(slide))
        val by = foot - foot()
        assertTrue("half way it is half as far: $by", by in px(130)..px(175))
        assertTrue("the text goes with it: ${text - text()}", abs(text - text() - by) <= 2)
        slide.fraction = 1f
        decor.dispatchWindowInsetsAnimationProgress(all, listOf(slide))
        decor.dispatchWindowInsetsAnimationEnd(slide)
        assertEquals(0f, down.translationY)
        assertTrue("the last line is above the composer", text() <= down.place().top)
    }

    @Test fun whatYouReadStaysWhereItIs() {
        phone.ai(FakeAi(Turn(List(60) { "Line $it of a long answer." }.joinToString("\n"), emptyList()), Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        phone.open()
        Engine.submit("Tell me a lot")
        phone.until("the answer") { !Engine.running }
        settle()
        val page = find<Page>(R.id.assistantPage)
        assertTrue("it rests on the last line", page.atEnd(1))
        window.all().first { it.isShown && it.contentDescription == "Close" }.performClick()
        settle()
        assertTrue("still, now that the run island is gone", page.atEnd(1))
        page.scrollTo(0, page.scrollY / 2); phone.rest()
        val answer = window.all().filterIsInstance<TextView>().first { it.isShown && "Line 39" in it.text }
        val was = answer.place().top
        phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
        assertEquals("the keyboard covers some of it, that is all", was, answer.place().top)
    }

    @Test fun aChatThatStillFitsStaysAboveTheKeyboardToo() {
        phone.ai(FakeAi(Turn(List(14) { "Line $it of an answer." }.joinToString("\n"), emptyList())))
        phone.accessibility()
        phone.open()
        Engine.submit("Tell me a little")
        phone.until("the answer") { !Engine.running }
        settle()
        val page = find<Page>(R.id.assistantPage)
        assertFalse("there is nothing to scroll yet", page.canScrollVertically(1) || page.canScrollVertically(-1))
        phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
        val last = window.all().filterIsInstance<TextView>().last { it.isShown && "Line 13" in it.text }.place().bottom
        val foot = find<Pane>(R.id.assistantPane).down.place().top
        assertTrue("the last line ends at $last, above $foot", last <= foot)
        // A new chat starts at its beginning, wherever the old one was.
        window.all().first { it.isShown && it.contentDescription == "New chat" }.performClick()
        settle()
        assertEquals(0, page.scrollY)
    }

    @Test fun aChatThatGrewBehindAnotherTabOpensAtItsEnd() = FakeLaptop(List(30) { (if (it % 2 == 0) "user" else "assistant") to "Message $it" }, listOf("Delete 38 files?" to "Old installers", "Restart now?" to "")).use { laptop ->
        phone.pair(laptop)
        phone.open()
        val chat = find<ViewGroup>(R.id.chatList); val cards = find<ViewGroup>(R.id.confirmList)
        phone.until("the laptop's chat") { chat.childCount == 31 && cards.childCount == 2 }
        phone.tap(R.id.tabControl)
        settle()
        val last = chat.getChildAt(30).place().bottom; val foot = find<Pane>(R.id.controlPane).down.place().top
        assertTrue("the last message ends at $last, above $foot", last <= foot && last > foot - px(60))
        phone.picture("two-questions")

        // The answered card leaves, and the other one is still the same.
        val first = cards.getChildAt(0)
        cards.getChildAt(1).findViewById<View>(R.id.confirmNo).performClick()
        phone.until("the answer to arrive") { cards.childCount == 1 }
        assertTrue(cards.getChildAt(0) === first && (first.foreground as GlowRing).isRunning)
        assertEquals("the other one's light has stopped", 2, Motion.loops.size) // the ghost in the head floats on
    }

    @Test fun anAnsweredQuestionDoesNotComeBack() = FakeLaptop(emptyList(), listOf("Delete 38 files?" to "")).use { laptop ->
        phone.pair(laptop)
        phone.open()
        val cards = find<ViewGroup>(R.id.confirmList)
        phone.until("the question") { cards.childCount == 1 }
        // The laptop has just written down its open questions, and is slow to send them. Meanwhile you answer.
        val written = CountDownLatch(1); val answered = CountDownLatch(1); val next = CountDownLatch(1)
        laptop.dawdle = { written.countDown(); answered.await() }
        phone.until("the list") { written.count == 0L }
        cards.getChildAt(0).findViewById<View>(R.id.confirmNo).performClick()
        phone.until("the answer to arrive") { cards.childCount == 0 }
        laptop.dawdle = { next.countDown() }
        answered.countDown()
        phone.until("the list after that") { assertEquals("it asks again", 0, cards.childCount); next.count == 0L }
        assertFalse(cards.isShown)
    }

    @Test fun moreQuestionsThanThereIsRoomFor() = FakeLaptop(listOf("user" to "Tidy up"), List(4) { "Question ${it + 1}?" to "What question ${it + 1} is about." }, mirroring = false).use { laptop ->
        phone.pair(laptop)
        phone.open()
        phone.tap(R.id.tabControl)
        val cards = find<ViewGroup>(R.id.confirmList); val pane = find<Pane>(R.id.controlPane)
        phone.until("the questions") { cards.childCount == 4 && find<ViewGroup>(R.id.chatList).childCount == 2 }
        settle()
        phone.picture("four-questions")
        assertTrue("on a screen of this size there is room for the note, too", inSight(find(R.id.controlNote)))
        assertTrue("some of the page can still be seen", pane.down.place().top - pane.up.place().bottom >= px(48))
        assertTrue("the first can be answered", inSight(cards.getChildAt(0).findViewById(R.id.confirmYes)))
        val stack = cards.parent as Stack
        stack.fullScroll(View.FOCUS_DOWN); settle()
        assertTrue("and the last, too", inSight(cards.getChildAt(3).findViewById(R.id.confirmYes)))
        phone.picture("four-questions-end")
        assertTrue(cards.getChildAt(3).place().bottom <= pane.foot!!.place().top)
    }

    @Test fun whoeverScrollsUpIsLeftInPeace() {
        phone.ai(FakeAi(Turn(List(60) { "Line $it of a long answer." }.joinToString("\n"), emptyList())))
        phone.accessibility()
        phone.open()
        Engine.submit("Tell me a lot")
        phone.until("the answer") { !Engine.running }
        settle()
        val page = find<Page>(R.id.assistantPage)
        assertTrue(page.atEnd(1))
        page.performAccessibilityAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD, null) // TalkBack, without a finger on the page
        settle()
        val at = page.scrollY
        assertFalse(page.atEnd())
        phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
        assertEquals("it isn't pulled back to the end", at, page.scrollY)
        phone.covers(Type.ime(), Insets.NONE)
        assertEquals(at, page.scrollY)
    }

    @Test fun nothingTurnsBehindAnotherTab() {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        phone.open()
        phone.slowly()
        Engine.submit("Send it")
        phone.until("the approval card") { Engine.question != null }
        phone.rest(1000)
        var asked = 0
        window.viewTreeObserver.addOnPreDrawListener { asked++; true }
        // How many of so many frames have something new. Each is really drawn: before that a view doesn't ask for the next one.
        fun frames(of: Int): Int { asked = 0; repeat(of) { phone.rest(16); phone.shot() }; return asked }
        val late = listOf(R.id.headNew, R.id.headSettings).map { phone.rest(16); Motion.spin(find(it), 3200) } // one of them begins in between the others
        frames(8)
        val open = frames(30)
        late.forEach { Motion.end(it) }
        phone.tap(R.id.tabConnection)
        phone.rest(1000)
        frames(8)
        val behind = frames(30)
        assertEquals("but its tab says that it is needed there", "Assistant\nneeds you", find<TextView>(R.id.tabAssistant).text.toString())
        assertTrue("the ring turns in $open of 30 frames, and whatever else does turns in the same ones", open in 12..18)
        assertTrue("and behind another tab $behind of 30 are drawn", behind <= 6)
    }

    @Test fun whatTurnsKeepsOnlyTheGlassBesideItBusy() {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        phone.open()
        phone.slowly()
        Engine.submit("Send it")
        phone.until("the approval card") { Engine.question != null }
        phone.rest(1000)
        val first = phone.shot().pixels()
        val before = Glass.nudged
        repeat(30) { phone.rest(16); phone.shot() }
        assertFalse("the ring turns", first.contentEquals(phone.shot().pixels()))
        assertTrue("pieces of glass drawn again in 30 frames: ${Glass.nudged - before}", Glass.nudged - before <= 3)
    }

    @Test fun nothingMovesWithoutAnimations() {
        phone.animations(false)
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        phone.open()
        phone.slowly()
        phone.tap(R.id.tabConnection)
        phone.tap(R.id.tabAssistant)
        phone.tap(R.id.headSettings)
        phone.tap(R.id.headSettings)
        Engine.submit("Send it")
        phone.until("the approval card") { Engine.question != null }
        phone.rest(64)
        assertEquals("loops", 0, Motion.loops.size)
        // (The ring round the dot of "Waiting for you" is see-through when it stands still, too.)
        val moved = window.all().filter { it.isShown && it.parent !is LiveDot && (it.translationX != 0f || it.translationY != 0f || it.scaleX != 1f || it.alpha != 1f) }.map { it.toString() }.toList()
        assertEquals("on its way", emptyList<String>(), moved)
        val a = phone.shot().pixels(); phone.rest(320)
        assertTrue("the picture stands still", a.contentEquals(phone.shot().pixels()))
        assertFalse(find<ScrollView>(R.id.assistantPage).canScrollVertically(1))
    }

    @Test fun itIsReadFromTopToBottom() {
        phone.open()
        val order = ArrayList<View>()
        (window as ViewGroup).addChildrenForAccessibility(order)
        val words = order.flatMap { it.all() }.mapNotNull { v -> v.contentDescription?.toString() ?: (v as? EditText)?.hint?.toString() ?: (v as? TextView)?.text?.toString() }
        val at = listOf("Settings", "Connection", "What should I do for\u00a0you?", "Find lo-fi music. YouTube · searches for you", "Talk", "Ask Ghost-Prime…", "Send").map { w -> words.indexOf(w).also { assertTrue("$w is not in $words", it >= 0) } }
        assertEquals("the head, the page, the composer", at.sorted(), at)
    }
}
