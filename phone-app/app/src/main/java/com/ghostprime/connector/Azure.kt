package com.ghostprime.connector

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap

// Azure AI: the user's own Azure OpenAI or AI Foundry resource, by the rules of shared/azure.js, which the other apps
// use. The address is the user's, the key goes in an api-key header, the "model" is the name of a deployment, and each
// model family accepts different fields: a request that is refused for its form is changed and sent again, and what
// worked is remembered per deployment. Keep the two files in step.

object AzureAddress {
    private const val NAME = "[a-z0-9][a-z0-9-]{0,62}[a-z0-9]"
    private const val LIKE = "like https://my-resource.openai.azure.com"
    private val KEY = Regex("[0-9a-f]{32}|[a-z0-9]{65,}", RegexOption.IGNORE_CASE)
    // The names Microsoft hands out. Any other address would get the key too, so it needs the user's yes.
    private val OURS = Regex("($NAME)\\.(openai|services\\.ai|cognitiveservices)\\.azure\\.com")

    data class Found(val base: String, val host: String, val known: Boolean, val deployment: String)

    /** The resource's name or whatever was copied from the portal, made into the address to call. Throws a plain sentence when it can't be used. */
    fun parse(typed: String): Found {
        val s = typed.trim()
        require(s.isNotEmpty()) { "Enter your Azure resource's address, $LIKE" }
        // As a name it would be looked up on the internet, and anyone on the way could read it.
        require(!KEY.matches(s)) { "That looks like a key. This field is for the address, $LIKE" }
        if (Regex(NAME, RegexOption.IGNORE_CASE).matches(s)) return parse("https://$s.openai.azure.com")
        val whole = Regex("^[a-z][a-z0-9+.-]*://", RegexOption.IGNORE_CASE).containsMatchIn(s)
        val u = runCatching { URI(if (whole) s else "https://$s") }.getOrNull()
        val name = u?.host?.lowercase()
        if (u == null || name == null || (!whole && '.' !in name)) throw IllegalArgumentException("That isn't a web address. It should look $LIKE")
        require(u.scheme.equals("https", true)) { "The Azure address must start with https://, so the key is never sent in the open." }
        require(u.userInfo == null) { "Paste the address without a user name or password in it." }
        val own = if (u.port == -1) OURS.matchEntire(name) else null
        // The portal still shows some addresses on cognitiveservices; the chat API is documented on openai.azure.com.
        val host = if (own?.groupValues?.get(2) == "cognitiveservices") "${own.groupValues[1]}.openai.azure.com" else if (u.port == -1) name else "$name:${u.port}"
        val path = u.rawPath.orEmpty()
        val deployment = Regex("/deployments/([^/]+)").find(path)?.groupValues?.get(1).orEmpty()
        val rest = path.replace(Regex("/(?:chat/completions|responses|models)?/*$"), "") // a company gateway keeps its own path
        return Found("https://$host" + if (own != null || rest.isEmpty()) "/openai/v1" else rest, host, own != null,
            runCatching { URLDecoder.decode(deployment, "UTF-8") }.getOrDefault(deployment))
    }
}

/** A refusal, in words a person can act on. [kind]: filter, address, deployment, key, quota, busy, model, long or other. [said] and [code] are Azure's own. */
class AzureError(val kind: String, text: String, val said: String = "", val code: String = "") : IOException(text)

class Azure(private val key: String, private val model: String, private val base: String) : Provider {
    override val history = JSONArray() // in Chat Completions form, whichever of Azure's two APIs it goes to

    /** What this deployment's refusals taught us. */
    private class Ways {
        var responses: Boolean? = null // true: tools only work on the Responses API; false: there is no such API here
        var works = false              // the Responses API has answered: what it refuses later says nothing about the deployment
        var unthinking = false         // takes tools on Chat Completions only while it doesn't think
        var noEffort = false           // has no setting for how much to think
        var noCarry = false            // can't hand its thinking back
        var blind = false              // can't see pictures
    }
    private val ways get() = learned.getOrPut("$base|$model") { Ways() }

    /** Tokens used and not yet counted by anyone. A task that then fails or is stopped is billed too. */
    private var used = 0L
    fun takeUsed(): Long = used.also { used = 0 }

    // The Responses API's thinking has to go back untouched with the tool calls it led to: kept under the first call's id.
    private val thoughts = HashMap<String, JSONArray>()

    override fun user(text: String, image: String?) {
        history.put(JSONObject().put("role", "user").put("content", if (image == null) text else JSONArray().put(words(text)).put(picture(image))))
    }

    override fun results(results: List<ToolResult>) {
        for (r in results) history.put(JSONObject().put("role", "tool").put("tool_call_id", r.id).put("content", if (r.error && !r.text.startsWith("Error")) "Error: ${r.text}" else r.text))
        // Tool messages hold only words, so the pictures follow as a message of their own.
        val pictures = results.mapNotNull { it.image }
        if (pictures.isEmpty()) return
        history.put(JSONObject().put("role", "user").put("content", JSONArray().put(words("The screenshot you just took:")).apply { for (p in pictures) put(picture(p)) }))
    }

    private fun words(t: String) = JSONObject().put("type", "text").put("text", t)
    private fun picture(image: String) = JSONObject().put("type", "image_url")
        .put("image_url", JSONObject().put("url", "data:${AiClient.mime(image)};base64,$image"))

    private fun slim() {
        var pictures = 0; var lists = 0
        for (i in history.length() - 1 downTo 0) {
            val m = history.getJSONObject(i)
            if (m.optString("role") == "tool") m.optString("content").let { if (AiClient.hasScreen(it) && ++lists > 3) m.put("content", AiClient.slimText(it)) }
            val parts = m.optJSONArray("content") ?: continue
            for (k in parts.length() - 1 downTo 0)
                if (parts.getJSONObject(k).has("image_url") && ++pictures > 1) parts.put(k, words("(older screenshot left out)"))
        }
    }

    override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Turn {
        slim()
        val a = ask(system, tools, wait)
        if (a.calls.length() == 0 && a.text.isEmpty()) {
            history.put(JSONObject().put("role", "assistant").put("content", "(no answer)"))
            return Turn(if (a.why == "content_filter") "Azure's content filter stopped the answer. Try other words." else "Azure didn't answer (${a.why.ifEmpty { "no reason given" }}).", emptyList())
        }
        history.put(JSONObject().put("role", "assistant").put("content", a.text.ifEmpty { JSONObject.NULL }).apply { if (a.calls.length() > 0) put("tool_calls", a.calls) })
        return Turn(a.text, a.calls.objects().map {
            val f = it.getJSONObject("function")
            ToolCall(it.optString("id"), f.getString("name"), runCatching { JSONObject(f.optString("arguments")) }.getOrDefault(JSONObject()))
        })
    }

    // ---------- Asking ----------

    private class Answer(val text: String, val calls: JSONArray, val why: String)

    /** What the Responses API refused, while the other way in is tried. [notHere]: it refused as such, or for this model, and not this one request. */
    private class Refused(val error: AzureError, val notHere: Boolean)

    private fun ask(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Answer {
        if (!AiClient.canBeKey(key)) throw AzureError("key", AiClient.NOT_A_KEY)
        var changes = 0; var waits = 0
        var refused: Refused? = null
        while (true) {
            val modern = ways.responses == true && tools.isNotEmpty() && refused == null
            val sent = if (modern) forResponses(system, tools) else forChat(system, tools, ways.unthinking || refused != null)
            val r = try {
                // A redirect would take the key along to another site, so none is followed.
                AiClient.once("$base/${if (modern) "responses" else "chat/completions"}", mapOf("api-key" to key), sent, "Azure", follow = false)
            } catch (e: AiClient.NoLine) {
                if (e.sent) used += about(sent)
                throw if (e is AiClient.TooSlow) e else AiClient.NoLine(e.url, "Couldn't reach ${URI(base).authority}. Check the address in the Assistant settings, and that you're online.", e, e.sent)
            }
            val fine = r.code in 200..299
            if (fine) used += r.body.optJSONObject("usage")?.optLong("total_tokens")?.takeIf { it > 0 } ?: about(sent, r.body) // some gateways leave the number out
            if (fine && !modern) return fromChat(r.body).also { if (refused != null && !ways.works) { ways.responses = false; ways.unthinking = true } } // only what worked is remembered
            if (fine && r.body.optString("status") != "failed" && r.body.optJSONObject("error") == null) { ways.works = true; return fromResponses(r.body) }

            val code = if (fine) 500 else r.code // the Responses API reports some failures inside a normal answer
            val e = problem(code, r.body)
            if ((code == 400 || modern && code == 404) && e.kind != "filter" && e.kind != "long" && changes++ < 5) {
                if (changed(e, sent, modern, refused)) continue
                // Chat Completions without thinking is the other way in for tools.
                if (modern) { refused = Refused(e, code == 404 || Regex("responses api|operation|not supported|unsupported", RegexOption.IGNORE_CASE).containsMatchIn(e.said)); continue }
            }
            if (e.kind == "busy" && waits < WAITS.size) {
                val ms = howLong(r.line, waits++)
                if (ms <= 60_000) { wait(ms, if (code == 429) "Azure's limit for this minute is reached" else "Azure is busy"); continue }
            }
            throw e
        }
    }

    /** Tokens, when nobody tells: about four characters each, and a thousand for a picture. */
    private fun about(sent: JSONObject, answer: JSONObject? = null) = (sent.toString().replace(PICTURE, "x".repeat(4000)).length + (answer?.toString()?.length ?: 0)) / 4L

    private fun forChat(system: String, tools: List<ToolDef>, unthinking: Boolean) = JSONObject().put("model", model).apply {
        val messages = JSONArray().put(JSONObject().put("role", "system").put("content", system))
        for (m in history.objects()) messages.put(if (ways.blind && m.opt("content") is JSONArray) JSONObject(m.toString()).put("content", onlyWords(m.getJSONArray("content"))) else m)
        put("messages", messages)
        if (tools.isNotEmpty()) put("tools", JSONArray(tools.map { JSONObject().put("type", "function").put("function", described(it)) }))
        // Tapping through an app needs little thought, and thinking is most of the wait.
        if (unthinking && tools.isNotEmpty()) put("reasoning_effort", "none") else if (!ways.noEffort) put("reasoning_effort", "low")
    }

    /** The newest models take tools only here. The conversation is translated on the way out and back. */
    private fun forResponses(system: String, tools: List<ToolDef>) = JSONObject().put("model", model).apply {
        val input = JSONArray()
        fun say(role: String, content: Any) = input.put(JSONObject().put("type", "message").put("role", role).put("content", content))
        for (m in history.objects()) when (m.optString("role")) {
            "tool" -> input.put(JSONObject().put("type", "function_call_output").put("call_id", m.optString("tool_call_id")).put("output", m.optString("content")))
            "assistant" -> {
                val calls = m.optJSONArray("tool_calls")?.objects().orEmpty()
                val kept = calls.firstOrNull()?.let { thoughts[it.optString("id")] }
                if (kept != null) for (o in kept.objects()) input.put(o)
                else {
                    m.text("content").let { if (it.isNotEmpty()) say("assistant", it) }
                    for (c in calls) c.getJSONObject("function").let { f ->
                        input.put(JSONObject().put("type", "function_call").put("call_id", c.optString("id")).put("name", f.optString("name")).put("arguments", f.optString("arguments").ifEmpty { "{}" }))
                    }
                }
            }
            else -> m.optJSONArray("content").let { parts ->
                if (parts == null) say("user", m.optString("content"))
                else if (ways.blind) say("user", onlyWords(parts))
                else say("user", JSONArray(parts.objects().map {
                    if (it.has("image_url")) JSONObject().put("type", "input_image").put("image_url", it.getJSONObject("image_url").getString("url")).put("detail", "auto")
                    else JSONObject().put("type", "input_text").put("text", it.optString("text"))
                }))
            }
        }
        put("instructions", system)
        put("input", input)
        put("tools", JSONArray(tools.map { described(it).put("type", "function").put("strict", false) }))
        put("store", false) // Microsoft would keep the conversation otherwise
        if (!ways.noCarry) put("include", JSONArray().put("reasoning.encrypted_content"))
        if (!ways.noEffort) put("reasoning", JSONObject().put("effort", "low"))
    }

    private fun described(t: ToolDef) = JSONObject().put("name", t.name).put("description", t.description)
        .put("parameters", JSONObject().put("type", "object").put("properties", t.params).put("required", JSONArray(t.required)))

    private fun onlyWords(parts: JSONArray) = parts.objects().joinToString("\n") { if (it.has("image_url")) "(You can't see pictures. Use read_screen instead.)" else it.optString("text") }

    private fun fromChat(j: JSONObject): Answer {
        val choice = j.optJSONArray("choices")?.optJSONObject(0)
            ?: throw AzureError("address", "Something answered at that address, but not Azure's chat API. Check the address in the Assistant settings.")
        val m = choice.optJSONObject("message") ?: JSONObject()
        return Answer(m.text("content").ifEmpty { m.text("refusal") }, m.optJSONArray("tool_calls") ?: JSONArray(), choice.text("finish_reason"))
    }

    private fun fromResponses(j: JSONObject): Answer { // Microsoft's API description calls a message "output_message", OpenAI's own API "message"
        val out = j.optJSONArray("output") ?: JSONArray()
        val calls = out.objects().filter { it.optString("type") == "function_call" }
        val text = out.objects().filter { it.optString("type").endsWith("message") }.flatMap { it.optJSONArray("content")?.objects().orEmpty() }
            .joinToString("") { p -> p.text("text").ifEmpty { p.text("refusal") } }
        if (calls.isNotEmpty() && out.objects().any { it.optString("type") == "reasoning" && it.text("encrypted_content").isNotEmpty() }) thoughts[calls[0].optString("call_id")] = out
        return Answer(text.trim(), JSONArray(calls.map {
            JSONObject().put("id", it.optString("call_id")).put("type", "function").put("function", JSONObject().put("name", it.optString("name")).put("arguments", it.optString("arguments")))
        }), j.optJSONObject("incomplete_details")?.text("reason").orEmpty())
    }

    // ---------- Refusals ----------

    /** Changes how this deployment is asked from now on. False when another form won't help. */
    private fun changed(e: AzureError, sent: JSONObject, modern: Boolean, refused: Refused?): Boolean {
        val said = e.said
        fun says(re: String) = Regex(re, RegexOption.IGNORE_CASE).containsMatchIn(said)
        fun noWay(): Nothing {
            // Neither way works. If the first refusal was about something in this request, that is what the user can change.
            if (refused != null && !refused.notHere) throw refused.error
            learned.remove("$base|$model") // another model may have been put behind the name: the next message finds out again
            throw cantAct(said)
        }
        val effort = sent.optString("reasoning_effort")
        when {
            !ways.blind && says("image") && sent.toString().contains("\"data:image") -> ways.blind = true
            // Thinking it can't read any more is left out once. A model that can't hand over any isn't asked for it again.
            modern && says("encrypted") && !ways.noCarry -> if (thoughts.isEmpty()) ways.noCarry = true else thoughts.clear()
            modern && sent.has("reasoning") && says("reasoning|effort") -> ways.noEffort = true
            modern -> return false
            // A model that writes code (gpt-…-codex) can be on the Responses API only. Speech, pictures and embeddings are refused there too.
            sent.has("tools") && ways.responses == null && (e.code == "OperationNotSupported" || says("operation does not work with the specified model")) -> ways.responses = true
            sent.has("tools") && says("/v1/responses|responses api") -> if (effort == "none") noWay() else if (ways.responses == false) ways.unthinking = true else ways.responses = true
            effort.isNotEmpty() && says("reasoning.?effort") -> if (effort == "none") noWay() else ways.noEffort = true
            else -> return false
        }
        return true
    }

    private fun cantAct(said: String) = AzureError("model", "\"$model\" can't use Ghost-Prime's tools. Pick another deployment, such as gpt-6-luna or gpt-6-sol.", said)

    /** Never holds the key. */
    private fun problem(code: Int, j: JSONObject): AzureError {
        val e = j.optJSONObject("error") ?: JSONObject().put("message", j.text("error").ifEmpty { j.text("message") })
        val inner = e.optJSONObject("innererror")
        val name = e.text("code")
        val msg = e.text("message").replace(Regex("\\s+"), " ")
        val said = if (msg.isEmpty()) "" else " (Azure said: ${msg.take(200)})"
        fun no(kind: String, text: String) = AzureError(kind, text, msg, name)
        fun has(re: String) = Regex(re, RegexOption.IGNORE_CASE).containsMatchIn("${name.replace('_', ' ')} $msg")
        return when {
            name == "content_filter" || inner?.text("code") == "ResponsibleAIPolicyViolation" -> {
                val r = inner?.optJSONObject("content_filter_result") ?: inner?.optJSONObject("content_filter_results") ?: JSONObject()
                val why = r.keys().asSequence().filter { k -> r.optJSONObject(k)?.let { it.optBoolean("filtered") || it.optBoolean("detected") } == true }.joinToString { it.replace('_', ' ') }
                no("filter", "Azure's content filter blocked this${if (why.isEmpty()) "" else " ($why)"}. It can be wrong: try other words or a new chat. How strict it is, is set on the deployment in Azure.")
            }
            code in 300..399 -> no("address", "That address sends requests on to another site, so Ghost-Prime stopped before giving it the key. Check the Azure address in the Assistant settings.")
            name == "DeploymentNotFound" -> no("deployment", "Azure has no deployment called \"$model\" on this resource. Use the deployment's own name, not the model's. A new one can take five minutes to work.")
            code == 404 -> no("deployment", "Azure found nothing at that address for \"$model\". Check the address (it usually ends in .openai.azure.com) and the deployment's name.$said")
            code == 401 -> no("key", "Azure didn't accept the key. The key and the address must belong to the same resource.")
            code == 403 -> no("key", "Azure refused access. The resource may only allow certain networks, or have keys turned off.$said")
            code == 429 && has("insufficient.?quota|exceeded your current quota") -> no("quota", "This Azure account has no quota left for that model, so waiting won't help. Raise the quota in Azure AI Foundry, or use another deployment.")
            code == 429 -> no("busy", "The Azure deployment reached its limit for this minute. Wait a little, or raise its tokens per minute in Azure.")
            code >= 500 -> no("busy", "Azure is busy right now. Try again in a minute.")
            name == "OperationNotSupported" || has("operation does not work with the specified model") -> no("model", "\"$model\" can't chat: it may be a speech, image or embedding model. Pick another deployment.")
            has("context.?(length|window)|maximum context|too (long|large|many tokens)") -> no("long", "This got too long for \"$model\". Start a new chat, or use a deployment with more room.$said")
            has("\\btools?\\b|function.?call") -> no("model", cantAct(msg).message + said)
            else -> no("other", "Azure error $code$said")
        }
    }

    /** How long to wait before asking again: Azure's own number when it gives one. */
    private fun howLong(c: HttpURLConnection, attempt: Int): Long {
        fun header(name: String) = c.getHeaderField(name)?.toLongOrNull()?.takeIf { it > 0 }
        return header("retry-after-ms") ?: header("retry-after")?.times(1000) ?: WAITS[attempt]
    }

    companion object {
        private val WAITS = longArrayOf(2000, 5000, 10000)
        private val PICTURE = Regex("data:image[^\"]+")
        private val learned = ConcurrentHashMap<String, Ways>()
        internal fun forget() = learned.clear() // for the tests

        /**
         * One tiny message with a tool, to see that the address, the key and the deployment work. Null when they do, or a
         * sentence when Azure was too busy to tell. Throws what is wrong. It starts from nothing: another model may have
         * been put behind the same name.
         */
        fun check(key: String, model: String, base: String): String? {
            learned.remove("$base|$model")
            val ai = Azure(key, model, base)
            ai.user("Reply with OK.")
            return try {
                ai.call("Answer in one word.", listOf(ToolDef("ready", "Say that everything works."))) { _, _ -> throw AzureError("busy", "Azure is busy right now.") }
                null
            } catch (e: AzureError) { if (e.kind == "busy") "${e.message} It couldn't be tested just now." else throw e }
        }
    }
}

private fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }

/** optString makes the word "null" of a JSON null, and content is null whenever tools are called. */
private fun JSONObject.text(name: String) = if (isNull(name)) "" else optString(name).trim()
