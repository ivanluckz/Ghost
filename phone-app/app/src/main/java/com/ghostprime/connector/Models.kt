package com.ghostprime.connector

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/** The models you can pick from: the usual ones, and once there is a key, those the AI itself says it can use. */
internal object Models {
    class Model(val id: String, val words: String)

    private val USUAL = mapOf(
        "gemini" to listOf(
            Model("gemini-3.8-flash", "Gemini 3.8 Flash · fast"),
            Model("gemini-flash-latest", "Gemini Flash · always the newest"),
            Model("gemini-pro-latest", "Gemini Pro · always the newest")),
        "anthropic" to listOf(
            Model("claude-opus-5-6", "Opus 5.6 · for hard tasks"),
            Model("claude-sonnet-5-6", "Sonnet 5.6 · balanced"),
            Model("claude-haiku-5-5", "Haiku 5.5 · fastest, costs least"),
            Model("claude-fable-5-2", "Fable 5.2 · most capable, costs most")))

    /** The one that is used until you pick another; none for Azure, where every name is its owner's. */
    fun first(p: String): String = USUAL[p]?.first()?.id ?: ""

    /** [p]'s models, the usual ones first. For Azure the deployments that were saved on this phone: a key can't ask for their names. */
    fun of(c: Context, p: String): List<Model> {
        val usual = USUAL[p].orEmpty()
        val own = JSONArray(Prefs.models(c, p)).let { a -> List(a.length()) { i -> a.getJSONObject(i).let { Model(it.getString("id"), it.getString("words")) } } }
        if (own.isEmpty()) return usual
        val there = own.map { it.id }.toSet()
        return usual.filter { it.id in there || it.id.endsWith("-latest") } + own.filter { m -> usual.none { it.id == m.id } }
    }

    private fun save(c: Context, p: String, all: List<Model>) =
        Prefs.saveModels(c, p, JSONArray(all.map { JSONObject().put("id", it.id).put("words", it.words) }).toString())

    /** A deployment that Azure has answered for. Those of another resource go: they don't exist there. */
    fun deployed(c: Context, name: String, sameResource: Boolean) =
        save(c, "azure", listOf(Model(name, name)) + if (sameResource) of(c, "azure").filter { it.id != name }.take(11) else emptyList())

    /** Without a key there is nothing to know about: the usual ones again. */
    fun forget(c: Context, p: String) = Prefs.saveModels(c, p, "[]")

    // Gemini's list also has models that draw, speak or only listen. They can't work on a screen.
    private val NO_USE = Regex("embedding|tts|image|audio|live|robotics|aqa|learnlm|computer-use|omni|veo|lyria", RegexOption.IGNORE_CASE)

    /** Asks [p] what [key] can use, and keeps it. Costs nothing. Not on the screen's thread. */
    fun ask(c: Context, p: String, key: String) {
        val r = when (p) {
            "gemini" -> AiClient.once("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", mapOf("x-goog-api-key" to key), null, "Gemini")
            "anthropic" -> AiClient.once("https://api.anthropic.com/v1/models?limit=100", mapOf("x-api-key" to key, "anthropic-version" to "2023-06-01"), null, "Claude")
            else -> return
        }
        if (r.code !in 200..299) throw IOException(AiClient.errorText(if (p == "gemini") "Gemini" else "Claude", r.code, r.body))
        val all = (r.body.optJSONArray(if (p == "gemini") "models" else "data") ?: JSONArray()).let { a -> List(a.length()) { a.getJSONObject(it) } }
        val found = if (p == "gemini") all.filter { m ->
            val can = m.optJSONArray("supportedGenerationMethods") ?: JSONArray()
            (0 until can.length()).any { can.optString(it) == "generateContent" } && "gemini" in m.optString("name") && !NO_USE.containsMatchIn(m.optString("name"))
        }.map { it.getString("name").removePrefix("models/").let { id -> Model(id, it.optString("displayName").ifBlank { id }) } }
        else all.map { Model(it.getString("id"), it.optString("display_name").removePrefix("Claude ").ifBlank { it.getString("id") }) } // the newest first
        if (found.isEmpty()) throw IOException("It named no model that can do this.")
        // Two models can have one name, a version with a date and one without. Then the id tells them apart.
        val twice = found.groupingBy { it.words }.eachCount()
        val named = found.map { if (twice.getValue(it.words) > 1) Model(it.id, "${it.words} (${it.id})") else it }
        save(c, p, if (p == "gemini") named.sortedWith { a, b -> newer(b.id, a.id) } else named)
    }

    /** By the numbers in the name, so that 3.10 is newer than 3.8. */
    private fun newer(a: String, b: String): Int {
        fun v(s: String) = Regex("\\d+").findAll(s).map { it.value.take(9).toInt() }.toList()
        val x = v(a); val y = v(b)
        for (i in 0 until minOf(x.size, y.size)) if (x[i] != y[i]) return x[i].compareTo(y[i])
        return a.compareTo(b)
    }
}
