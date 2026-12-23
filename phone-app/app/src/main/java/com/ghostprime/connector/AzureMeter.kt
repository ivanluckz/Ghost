package com.ghostprime.connector

import android.content.Context
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// What the user's own Azure deployment used on this phone this month, and the stop they can set for it. It is the one AI
// that bills every answer, and Azure's budgets only send a warning. Tokens and not money: what a million of them cost
// depends on the model, the region and the contract. The PC app and the browser each count for themselves.
object AzureMeter {
    val LIMITS = listOf(0L, 1, 2, 5, 10, 20, 50).map { it * 1_000_000 } // 0 = never

    private fun sp(c: Context) = c.getSharedPreferences("azure_meter", Context.MODE_PRIVATE)
    private fun now(form: String) = SimpleDateFormat(form, Locale.UK).format(Date())
    fun words(n: Long) = "%,d".format(Locale.UK, n)

    fun used(c: Context): Long = sp(c).run { if (getString("month", "") == now("yyyy-MM")) getLong("tokens", 0) else 0 }
    fun count(c: Context, tokens: Long) {
        if (tokens > 0) sp(c).edit().putLong("tokens", used(c) + tokens).putString("month", now("yyyy-MM")).apply()
    }

    fun limit(c: Context): Long = sp(c).getLong("limit", 0)
    fun saveLimit(c: Context, tokens: Long) = sp(c).edit().putLong("limit", tokens).apply()

    /** Why Azure isn't asked any more this month, or null. */
    fun stop(c: Context): String? {
        val limit = limit(c)
        if (limit == 0L || used(c) < limit) return null
        return "Azure stops at ${words(limit)} tokens a month, as you set it, and ${now("MMMM")} is there. Raise it in the Assistant settings, or pick another AI there."
    }
}
