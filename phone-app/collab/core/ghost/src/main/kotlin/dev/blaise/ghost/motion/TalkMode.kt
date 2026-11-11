package dev.blaise.ghost.motion

/**
 * Hands-free talk (Plan 4 §4): listen → send → speak → listen again, until "bye", silence, a tap,
 * Stop, the screen going off, or [maxTurns] exchanges. Pure, so it can't loop forever unseen.
 */
class TalkMode(private val maxTurns: Int = 12) {
    enum class State { OFF, LISTENING, THINKING, SPEAKING }
    enum class Action { NONE, LISTEN, SEND, SPEAK, END }
    sealed interface Event {
        object Start : Event
        data class Heard(val text: String) : Event
        object Silence : Event
        data class Answer(val text: String) : Event
        object Spoke : Event
        object Tap : Event
        object Stop : Event
        object ScreenOff : Event
    }

    var state = State.OFF
        private set
    private var turns = 0

    fun on(e: Event): Action {
        if (state == State.OFF) {
            if (e != Event.Start) return Action.NONE
            turns = 0; state = State.LISTENING; return Action.LISTEN
        }
        return when (e) {
            Event.Start -> Action.NONE
            Event.Tap, Event.Stop, Event.ScreenOff, Event.Silence -> end()
            is Event.Heard -> when {
                state != State.LISTENING -> Action.NONE
                e.text.isBlank() -> end()
                BYE.containsMatchIn(e.text) -> end()
                else -> { state = State.THINKING; Action.SEND }
            }
            is Event.Answer -> if (state == State.THINKING) { state = State.SPEAKING; turns++; Action.SPEAK } else Action.NONE
            Event.Spoke -> when {
                state != State.SPEAKING -> Action.NONE
                turns >= maxTurns -> end()
                else -> { state = State.LISTENING; Action.LISTEN }
            }
        }
    }

    private fun end(): Action { state = State.OFF; return Action.END }

    private companion object {
        val BYE = Regex("(?i)\\b(bye|goodbye|good night|goodnight|stop listening|that's all|that is all|thanks,? ghost|thank you,? ghost)\\b")
    }
}
