package dev.livingbot.companion.net

import dev.livingbot.companion.data.Bot
import dev.livingbot.companion.data.ChatMessage
import dev.livingbot.companion.data.Conversation
import dev.livingbot.companion.data.Interaction
import dev.livingbot.companion.data.LastMessage
import dev.livingbot.companion.data.QuestionField
import dev.livingbot.companion.data.QuestionOption
import dev.livingbot.companion.data.Snapshot
import dev.livingbot.companion.data.TaskItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID

class ApiException(message: String) : Exception(message)

private fun JSONArray.objects(): List<JSONObject> = (0 until length()).mapNotNull { optJSONObject(it) }
private fun JSONArray.strings(): List<String> = (0 until length()).mapNotNull { optString(it, null) }

class WorkbenchApi(val baseUrl: String, private val token: String) {

    private fun request(method: String, path: String, body: JSONObject? = null): String {
        val conn = URL(baseUrl + path).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 8_000
        conn.readTimeout = 15_000
        conn.setRequestProperty("Authorization", "Bearer $token")
        conn.setRequestProperty("Accept", "application/json")
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
        }
        try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) {
                val message = try {
                    JSONObject(text).optString("error")
                } catch (_: Exception) {
                    ""
                }.ifBlank { "HTTP $code" }
                throw ApiException(message)
            }
            return text
        } finally {
            conn.disconnect()
        }
    }

    private fun get(path: String): String = request("GET", path)
    private fun post(path: String, body: JSONObject? = null): String = request("POST", path, body ?: JSONObject())

    suspend fun snapshot(): Snapshot = withContext(Dispatchers.IO) {
        val root = JSONObject(get("/api/snapshot"))

        val bots = root.optJSONArray("bots")?.objects()?.map {
            Bot(it.optString("id"), it.optString("name"))
        } ?: emptyList()

        val conversations = root.optJSONArray("conversations")?.objects()?.map { o ->
            Conversation(
                id = o.optString("id"),
                title = (if (o.isNull("title")) null else o.optString("title"))?.takeIf { t -> t.isNotBlank() },
                botIds = o.optJSONArray("botIds")?.strings() ?: emptyList(),
                updatedAt = o.optLong("updatedAt", 0L),
            )
        } ?: emptyList()

        val tasks = root.optJSONArray("tasks")?.objects()?.map { o ->
            TaskItem(
                id = o.optString("id"),
                conversationId = o.optString("conversationId"),
                botId = o.optString("botId"),
                title = o.optString("title"),
                status = o.optString("status"),
                updatedAt = o.optLong("updatedAt", 0L),
                createdAt = o.optLong("createdAt", 0L),
            )
        } ?: emptyList()

        val interactions = root.optJSONArray("interactions")?.objects()?.mapNotNull { o ->
            val status = o.optString("status")
            if (status != "pending" && status != "answering") return@mapNotNull null
            val q = o.optJSONArray("questions")?.objects()?.firstOrNull()?.let { qo ->
                QuestionField(
                    id = qo.optString("id"),
                    question = qo.optString("question"),
                    options = qo.optJSONArray("options")?.objects()?.map {
                        QuestionOption(it.optString("label"), it.optString("value"))
                    } ?: emptyList(),
                    allowOther = qo.optBoolean("allowOther", false),
                )
            }
            Interaction(
                id = o.optString("id"),
                kind = o.optString("kind"),
                status = status,
                title = o.optString("title"),
                taskId = o.optString("taskId"),
                conversationId = o.optString("conversationId"),
                expiresAt = o.optLong("expiresAt", 0L),
                decisions = o.optJSONArray("decisions")?.strings() ?: emptyList(),
                command = o.optJSONObject("approval")?.optString("command")?.takeIf { it.isNotBlank() },
                description = o.optJSONObject("pluginApproval")?.optString("description")?.takeIf { it.isNotBlank() },
                question = q,
            )
        } ?: emptyList()

        val lastMessages = mutableMapOf<String, LastMessage>()
        root.optJSONObject("lastMessages")?.let { obj ->
            for (key in obj.keys()) {
                val m = obj.optJSONObject(key) ?: continue
                lastMessages[key] = LastMessage(
                    role = m.optString("role"),
                    text = m.optString("text"),
                    createdAt = m.optLong("createdAt", 0L),
                )
            }
        }

        val unread = root.optJSONArray("readState")?.objects()
            ?.filter { it.optBoolean("unread", false) }
            ?.map { it.optString("conversationId") }
            ?.toSet()
            ?: emptySet()

        Snapshot(bots, conversations, tasks, interactions, lastMessages, unread)
    }

    suspend fun messages(conversationId: String): List<ChatMessage> = withContext(Dispatchers.IO) {
        val root = JSONObject(get("/api/conversations/${encode(conversationId)}/messages"))
        val arr = root.optJSONArray("messages") ?: return@withContext emptyList()
        arr.objects().mapNotNull { m ->
            val blocks = m.optJSONArray("blocks") ?: return@mapNotNull null
            val texts = blocks.objects()
                .filter { it.optString("kind") == "text" }
                .map { it.optString("text") }
                .filter { it.isNotBlank() }
            if (texts.isEmpty()) return@mapNotNull null
            ChatMessage(
                id = m.optString("id"),
                role = m.optString("role"),
                text = texts.joinToString("\n"),
                createdAt = m.optLong("createdAt", 0L),
            )
        }
    }

    suspend fun submit(conversationId: String, botId: String, text: String) = withContext(Dispatchers.IO) {
        post(
            "/api/submissions",
            JSONObject()
                .put("submissionId", UUID.randomUUID().toString())
                .put("conversationId", conversationId)
                .put("botId", botId)
                .put("message", text),
        )
        Unit
    }

    suspend fun resolveDecision(taskId: String, interactionId: String, decision: String) =
        withContext(Dispatchers.IO) {
            post(
                "/api/tasks/${encode(taskId)}/interactions/${encode(interactionId)}/resolve",
                JSONObject()
                    .put("resolutionId", UUID.randomUUID().toString())
                    .put("decision", decision),
            )
            Unit
        }

    suspend fun resolveAnswer(
        taskId: String,
        interactionId: String,
        questionId: String,
        values: List<String>,
    ) = withContext(Dispatchers.IO) {
        val answers = JSONObject().put(questionId, JSONArray(values))
        post(
            "/api/tasks/${encode(taskId)}/interactions/${encode(interactionId)}/resolve",
            JSONObject()
                .put("resolutionId", UUID.randomUUID().toString())
                .put("answers", answers),
        )
        Unit
    }

    suspend fun cancel(taskId: String) = withContext(Dispatchers.IO) {
        post("/api/tasks/${encode(taskId)}/cancel", JSONObject())
        Unit
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
