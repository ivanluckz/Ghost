package com.ghostprime.connector

import android.content.Context
import java.io.IOException

/** Something that is running and can be told to stop. */
interface Job { var stopped: Boolean }

// "Hey Ghost, open my slides on my laptop." The laptop's own Ghost-Prime does the work; this recognises
// that a request is for it, hands it over and follows it (pc-app: tools/browser-bridge.js, tracked tasks).
object Laptop {
    private const val IT = "(?:laptop|computer|pc|mac ?book|mac|desktop)"
    private const val MY = "(?:my|the|our)"
    private const val DO = "(?:open|play|pause|stop|close|search|find|show|start|turn|set|write|type|take|check|read|go|send|make|create|run|lock|mute|download|remind)"
    // What can be ordered where the laptop is named as the place: there these are verbs too, and a few words are enough by themselves.
    private const val ORDER = "(?:(?:$DO|launch|resume|put|switch|install|update|print|save|copy|move|delete|rename|skip|look up|finish|continue|translate|connect|share|record|book|join)\\b.+?|" +
        "play|pause|resume|continue|skip|louder|quieter|volume (?:up|down)|(?:next|previous) (?:song|track|video|episode|slide|page|tab))"
    private const val QUESTION = "(?:what|who|when|where|why|how)\\b.+?"
    private const val PLEASE = "(?:(?:please|hey(?: ghost)?|(?:can|could|would|will) you),? )*"
    private fun rx(s: String) = Regex(s, RegexOption.IGNORE_CASE)
    private val SAID = rx("\\b$MY $IT\\b|^$IT\\b")
    private val PATTERNS = listOf(
        rx("^$PLEASE(?:on|using) $MY $IT,? $PLEASE((?:$ORDER|$QUESTION)[.!?]*)$"), // not "On my laptop the screen is broken"
        rx("^$PLEASE(?:tell|ask|get|have|make) $MY $IT to ((?!(?:the|an?|my|our|work)\\b).+)$"), // not "Get my laptop to the shop"
        rx("^(?:$IT,|(?:$MY )?$IT:) ?$PLEASE(.+)$"),
        rx("^$MY $IT, ?$PLEASE((?:$ORDER|$QUESTION)[.!?]*)$"), // not "My laptop, the one from work, is slow"
        rx("^$IT $PLEASE((?:turn|$DO(?! (?:up|in|out)\\b))\\b.+)$"), // speech has no comma; the verb keeps "computer science homework" out
        rx("^$PLEASE($ORDER),? (?:on|using) $MY $IT(?:,? please)?[.!?]*$")) // not "What's on my laptop?"
    private val POWER = rx("^$PLEASE(lock|unlock|mute|unmute|restart|shut ?down|turn off|wake up) $MY $IT(?:,? please)?[.!?]*$")
    private val ON_THIS_SCREEN = rx("\\b(this|these|here)\\b")
    private val SAID_BEFORE = rx("\\b(it|that|those|them)\\b")
    // After these "on my laptop" may belong to what is said, not to where it should be done: "Write to Paul about the crack on my laptop".
    private val MORE = rx("\\b(and|then|how|why|what|when|where|who|which|whether|if|because|while|until|before|after|remind\\w*)\\b|^(write|send)\\b.*\\b(to|mail|email|message|letter)\\b.*\\babout\\b|^take\\b.*\\b(photo|picture|selfie|video)\\b")

    /** The user spoke of their laptop. Without that the AI isn't offered the laptop: nothing it reads on a screen can send it there. */
    fun mentioned(text: String) = SAID.containsMatchIn(text.trim())

    /**
     * The words for the laptop when the whole request is plainly for it, so it needs no AI on the phone. Null when
     * the phone's AI has to look first: "this" is something on the phone's screen, "it" too unless you were just
     * [talking] with the laptop, and "set an alarm and open my slides on my laptop" may be one for each. A question about
     * the laptop is for the phone's AI too: it can still hand it over.
     */
    fun direct(text: String, talking: Boolean = false): String? {
        val t = text.trim()
        POWER.find(t)?.let { return "${it.groupValues[1].replaceFirstChar { c -> c.uppercase() }} this computer" }
        for ((i, p) in PATTERNS.withIndex()) {
            val rest = p.find(t)?.groupValues?.get(1)?.trim() ?: continue
            if (ON_THIS_SCREEN.containsMatchIn(rest) || !talking && SAID_BEFORE.containsMatchIn(rest)) return null
            if (i == PATTERNS.lastIndex && MORE.containsMatchIn(rest)) return null
            return rest.replaceFirstChar { it.uppercase() }
        }
        return null
    }

    fun paired(c: Context) = Prefs.host(c).isNotBlank()

    /** The laptop writes markdown; these marks would only be noise here. */
    fun plain(s: String) = s
        .replace(Regex("```[a-zA-Z0-9]*\\n?"), "").replace("**", "").replace("`", "")
        .replace(Regex("(?m)^#{1,6}\\s+"), "").trim()
}

/** One task on the laptop, from handing it over to its answer. Blocks: run it off the main thread. */
class LaptopTask(private val ctx: Context, private val ui: PhoneAgent.Ui, private val instant: Boolean, private val parent: Job? = null) : Job {
    @Volatile override var stopped = false
    private val halted get() = stopped || parent?.stopped == true

    companion object { var patience = 30_000L } // how long the Wi-Fi may be gone before giving up

    fun run(prompt: String): String {
        var done = ui.step("Asking your laptop")
        val id = try { LaptopApi.give(ctx, prompt, instant) } catch (e: Exception) {
            val why = (e as? LaptopApi.HttpError)?.message ?: "I can't reach your laptop. Is Ghost-Prime open there, and are both on the same Wi-Fi?"
            done(false, why)
            throw IllegalStateException(why)
        } ?: return "Sent to your laptop. Update Ghost-Prime there and I can tell you how it goes.".also { done(true, null) }

        var since = -1
        var shown = ""
        var lostAt = 0L
        val asked = HashSet<Int>()
        while (true) {
            if (halted) {
                runCatching { LaptopApi.stop(ctx, id) }
                done(false, "Stopped")
                return "Stopped."
            }
            val t = try { LaptopApi.follow(ctx, id, since).also { lostAt = 0 } } catch (e: LaptopApi.HttpError) {
                done(false, e.message)
                throw IllegalStateException(if (e.code == 404) "Ghost-Prime on the laptop was restarted, so I lost track of that." else e.message)
            } catch (e: IOException) {
                val now = System.currentTimeMillis()
                if (lostAt == 0L) lostAt = now
                if (now - lostAt > patience) {
                    done(false, "No connection")
                    throw IllegalStateException("I lost the connection to your laptop. It may still be working on it.")
                }
                Thread.sleep(700)
                continue
            }
            since = t.seq
            val label = if (t.state == "queued") "Waiting for your laptop to finish something else" else t.step.ifEmpty { "Working" }.let { "Laptop: $it" }
            if (t.state == "running" && label != shown || t.state == "queued" && since > 0) {
                done(true, null)
                done = ui.step(label)
                shown = label
            }
            when (t.state) {
                "done" -> { done(true, null); return Laptop.plain(t.reply).ifEmpty { "Done." } }
                "failed" -> { done(false, t.reply); throw IllegalStateException("Your laptop couldn't do it: ${Laptop.plain(t.reply).ifEmpty { "no reason given" }}") }
                "stopped" -> { done(false, "Stopped"); return "It was stopped on the laptop." }
            }
            // A card that was just answered can still be listed for a moment: don't ask the laptop in a tight loop.
            if (t.pending.isNotEmpty() && t.pending.all { it.id in asked }) Thread.sleep(300)
            for (c in t.pending) if (asked.add(c.id)) {
                // It can also be answered on the laptop, or run out there: then the card here goes away.
                var gone = false
                val yes = ui.approveWhile("On your laptop: ${c.title}", c.detail) {
                    runCatching { LaptopApi.confirms(ctx).any { it.id == c.id } }.getOrDefault(true).also { gone = !it }
                }
                if (!gone && !halted) try { LaptopApi.answer(ctx, c.id, yes) } catch (e: Exception) {
                    // 404: it closed in the same moment. Otherwise ask again: a lost "yes" must not look given.
                    if ((e as? LaptopApi.HttpError)?.code != 404) asked.remove(c.id)
                }
            }
        }
    }
}
