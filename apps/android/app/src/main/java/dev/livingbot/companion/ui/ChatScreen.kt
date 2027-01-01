package dev.livingbot.companion.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.livingbot.companion.data.ChatMessage
import dev.livingbot.companion.state.Store
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private data class PendingSend(val id: String, val text: String, val failed: Boolean = false)

@Composable
fun ChatScreen(store: Store, conversationId: String, onBack: () -> Unit) {
    val snapshot = store.snapshot
    val conv = snapshot?.conversations?.firstOrNull { it.id == conversationId }
    val bot = conv?.botIds?.firstOrNull()?.let { id -> snapshot.bots.firstOrNull { it.id == id } }
    val title = conv?.title ?: bot?.name ?: "会话"

    var messages by remember(conversationId) { mutableStateOf<List<ChatMessage>>(emptyList()) }
    var pending by remember(conversationId) { mutableStateOf<List<PendingSend>>(emptyList()) }
    var input by remember(conversationId) { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()

    LaunchedEffect(conversationId) {
        while (isActive) {
            try {
                val fresh = store.api?.messages(conversationId)
                if (fresh != null) messages = fresh
            } catch (_: Exception) {
            }
            delay(1500)
        }
    }

    val runningTask = snapshot?.tasks?.firstOrNull {
        it.conversationId == conversationId && it.status in setOf("running", "queued", "waiting")
    }
    val pendingInteraction = snapshot?.interactions?.firstOrNull {
        it.conversationId == conversationId && (it.status == "pending" || it.status == "answering")
    }

    val shown = remember(messages) { messages.takeLast(200) }

    fun send(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        val entry = PendingSend(id = System.nanoTime().toString(), text = trimmed)
        pending = pending + entry
        scope.launch {
            val ok = store.submit(conversationId, bot?.id, trimmed)
            if (ok) {
                pending = pending.filterNot { it.id == entry.id }
                try {
                    val fresh = store.api?.messages(conversationId)
                    if (fresh != null) messages = fresh
                } catch (_: Exception) {
                }
            } else {
                pending = pending.map { if (it.id == entry.id) it.copy(failed = true) else it }
            }
        }
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(Color.White),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 6.dp, end = 12.dp, top = 4.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BackButton(onClick = onBack)
            Spacer(Modifier.width(4.dp))
            BotAvatar(name = title, size = 34, corner = 11, textSize = 15)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    text = title,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = Ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                when {
                    runningTask != null -> Row(verticalAlignment = Alignment.CenterVertically) {
                        StatusDot(Green, breathing = true)
                        Spacer(Modifier.width(5.dp))
                        Text(
                            text = "正在 · " + singleLinePreview(runningTask.title.ifBlank { "处理中" }, 22),
                            fontSize = 12.sp,
                            color = Ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    pendingInteraction != null -> Row(verticalAlignment = Alignment.CenterVertically) {
                        StatusDot(AmberDot)
                        Spacer(Modifier.width(5.dp))
                        Text("等你决定", fontSize = 12.sp, color = Ink2)
                    }
                    else -> Text("", fontSize = 12.sp)
                }
            }
        }

        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (shown.isEmpty() && pending.isEmpty()) {
                Text(
                    text = "还没有消息，说点什么吧",
                    color = Ink3,
                    fontSize = 14.sp,
                    modifier = Modifier.align(Alignment.Center),
                )
            }
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(
                    start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp,
                ),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(shown, key = { it.id }) { msg ->
                    Bubble(text = msg.text.replace("**", "").trim(), mine = msg.role == "user")
                }
                items(pending, key = { it.id }) { item ->
                    Column(horizontalAlignment = Alignment.End, modifier = Modifier.fillMaxWidth()) {
                        Bubble(text = item.text, mine = true)
                        if (item.failed) {
                            Text(
                                text = "未发出 · 点一下重试",
                                color = Red,
                                fontSize = 12.sp,
                                modifier = Modifier
                                    .padding(top = 4.dp, end = 4.dp)
                                    .clickable {
                                        pending = pending.filterNot { it.id == item.id }
                                        send(item.text)
                                    },
                            )
                        }
                    }
                }
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding()
                .padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .border(1.dp, Line, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                PlusIcon()
            }
            Spacer(Modifier.width(10.dp))
            Box(
                modifier = Modifier
                    .weight(1f)
                    .height(40.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(SurfaceGrey)
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (input.isEmpty()) {
                    Text("给 ${title.take(8)} 发消息", color = Ink3, fontSize = 15.sp, maxLines = 1)
                }
                BasicTextField(
                    value = input,
                    onValueChange = { input = it },
                    textStyle = TextStyle(color = Ink, fontSize = 15.sp),
                    cursorBrush = SolidColor(Ink),
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Spacer(Modifier.width(10.dp))
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(if (input.isBlank()) Ink.copy(alpha = 0.35f) else Ink)
                    .clickable(enabled = input.isNotBlank()) {
                        val text = input
                        input = ""
                        send(text)
                    },
                contentAlignment = Alignment.Center,
            ) {
                SendUpIcon()
            }
        }
    }

    LaunchedEffect(shown.size, pending.size) {
        val total = shown.size + pending.size
        if (total > 0) {
            try {
                listState.scrollToItem(total - 1)
            } catch (_: Exception) {
            }
        }
    }
}

@Composable
private fun Bubble(text: String, mine: Boolean) {
    val shape = if (mine) {
        RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomEnd = 6.dp, bottomStart = 20.dp)
    } else {
        RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomEnd = 20.dp, bottomStart = 6.dp)
    }
    Box(
        modifier = Modifier.fillMaxWidth(),
        contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart,
    ) {
        Text(
            text = text,
            color = if (mine) Color.White else Ink,
            fontSize = 15.sp,
            lineHeight = 22.sp,
            modifier = Modifier
                .widthIn(max = 290.dp)
                .clip(shape)
                .background(if (mine) Ink else SurfaceGrey)
                .padding(horizontal = 14.dp, vertical = 10.dp),
        )
    }
}
