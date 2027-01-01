package dev.livingbot.companion.state

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.livingbot.companion.data.Snapshot
import dev.livingbot.companion.net.WorkbenchApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

sealed interface Boot {
    data object Loading : Boot
    data object NeedConnect : Boot
    data object Ready : Boot
}

class Store(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("livingbot", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    var boot by mutableStateOf<Boot>(Boot.Loading)
        private set
    var snapshot by mutableStateOf<Snapshot?>(null)
        private set
    var connectError by mutableStateOf<String?>(null)
        private set
    var connectionLost by mutableStateOf(false)
        private set
    var savedUrl by mutableStateOf(prefs.getString("url", "") ?: "")
        private set

    var api: WorkbenchApi? = null
        private set

    private var pollJob: Job? = null
    private var attemptJob: Job? = null

    init {
        val url = prefs.getString("url", null)
        val token = prefs.getString("token", null)
        if (!url.isNullOrBlank() && !token.isNullOrBlank()) {
            attemptJob = scope.launch { attempt(url, token, save = false) }
        } else {
            boot = Boot.NeedConnect
        }
    }

    fun connect(origin: String, token: String) {
        val cleanUrl = origin.trim().trimEnd('/')
        val cleanToken = token.trim()
        if (cleanUrl.isBlank() || cleanToken.isBlank()) {
            connectError = "请把地址和令牌都填上"
            return
        }
        // 新连接优先：取消上一次还没连完的尝试，避免旧地址的结果晚到后覆盖新连接
        attemptJob?.cancel()
        attemptJob = scope.launch { attempt(cleanUrl, cleanToken, save = true) }
    }

    private suspend fun attempt(url: String, token: String, save: Boolean) {
        boot = Boot.Loading
        connectError = null
        connectionLost = false
        try {
            val candidate = WorkbenchApi(url, token)
            val fresh = candidate.snapshot()
            api = candidate
            snapshot = fresh
            if (save) {
                prefs.edit().putString("url", url).putString("token", token).apply()
                savedUrl = url
            }
            boot = Boot.Ready
            startPolling()
        } catch (e: Exception) {
            connectError = e.message ?: "连接失败"
            boot = if (api != null) Boot.Ready else Boot.NeedConnect
        }
    }

    private fun startPolling() {
        pollJob?.cancel()
        pollJob = scope.launch {
            while (isActive) {
                delay(2000)
                try {
                    val fresh = api?.snapshot() ?: break
                    snapshot = fresh
                    connectionLost = false
                } catch (_: Exception) {
                    connectionLost = true
                }
            }
        }
    }

    fun refreshNow() {
        scope.launch { refreshOnce() }
    }

    private suspend fun refreshOnce() {
        try {
            val fresh = api?.snapshot() ?: return
            snapshot = fresh
            connectionLost = false
        } catch (_: Exception) {
            connectionLost = true
        }
    }

    suspend fun submit(conversationId: String, botId: String?, text: String): Boolean = try {
        val current = api ?: return false
        current.submit(conversationId, botId ?: "", text)
        refreshOnce()
        true
    } catch (e: Exception) {
        connectionLost = true
        false
    }

    suspend fun resolveDecision(taskId: String, interactionId: String, decision: String): Boolean = try {
        api?.resolveDecision(taskId, interactionId, decision)
        refreshOnce()
        true
    } catch (_: Exception) {
        false
    }

    suspend fun resolveAnswer(
        taskId: String,
        interactionId: String,
        questionId: String,
        values: List<String>,
    ): Boolean = try {
        api?.resolveAnswer(taskId, interactionId, questionId, values)
        refreshOnce()
        true
    } catch (_: Exception) {
        false
    }

    suspend fun cancelTask(taskId: String): Boolean = try {
        api?.cancel(taskId)
        refreshOnce()
        true
    } catch (_: Exception) {
        false
    }

    fun disconnect() {
        pollJob?.cancel()
        pollJob = null
        prefs.edit().remove("url").remove("token").apply()
        api = null
        snapshot = null
        savedUrl = ""
        connectError = null
        boot = Boot.NeedConnect
    }
}
